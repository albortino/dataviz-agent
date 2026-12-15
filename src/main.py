from fastapi import FastAPI, HTTPException, Header
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from typing import Optional, List, Any
import pandas as pd
import os
import json
import time
import requests
import re

try:
    from src.agent import ReActAgent
    from src.agent_skills import list_skills
    from src.sandbox import execute_python_code
except ImportError:
    from agent import ReActAgent
    try:
        from agent_skills import list_skills
    except ImportError:
        def list_skills():
            return []
    try:
        from sandbox import execute_python_code
    except ImportError:
        execute_python_code = None

app = FastAPI()

ALLOWED_ORIGINS_ENV = os.getenv(
    "ALLOWED_ORIGINS",
    "https://dataviz.mooo.com,http://localhost:8000,http://127.0.0.1:8000,http://localhost:8100,http://127.0.0.1:8100"
)
ALLOWED_ORIGINS = [o.strip() for o in ALLOWED_ORIGINS_ENV.split(",") if o.strip()]

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)

DEFAULT_BASE_URL = os.getenv("LLM_BASE_URL", "https://api.openai.com/v1")
DEFAULT_MODEL_NAME = os.getenv("LLM_MODEL", "")
DEFAULT_API_KEY = os.getenv("LLM_API_KEY") or ""
DEFAULT_API_VERSION = os.getenv("AZURE_OPENAI_API_VERSION", os.getenv("LLM_API_VERSION", "2024-10-21"))

class ChatRequest(BaseModel):
    message: Optional[str] = None
    data: Optional[List[Any]] = None
    api_key: Optional[str] = None
    base_url: Optional[str] = None
    model: Optional[str] = None
    api_version: Optional[str] = None
    active_skills: Optional[List[str]] = None
    row_count: Optional[int] = None
    dataset_profile: Optional[str] = None
    messages: Optional[List[dict]] = None
    tool_results: Optional[List[dict]] = None

class ValidateKeyRequest(BaseModel):
    api_key: Optional[str] = None
    base_url: Optional[str] = None
    model: Optional[str] = None
    api_version: Optional[str] = None

class CompleteRequest(BaseModel):
    prompt: str
    data: Optional[List[Any]] = None
    api_key: Optional[str] = None
    base_url: Optional[str] = None
    model: Optional[str] = None
    api_version: Optional[str] = None

class ExecuteCodeRequest(BaseModel):
    code: str
    data: Optional[List[Any]] = None

class LlmStepRequest(BaseModel):
    messages: List[dict]
    tools: Optional[List[dict]] = None
    tool_choice: Optional[Any] = None
    temperature: Optional[float] = 0.1
    max_tokens: Optional[int] = 4096
    api_key: Optional[str] = None
    base_url: Optional[str] = None
    model: Optional[str] = None
    api_version: Optional[str] = None

def _build_provider_request(
    api_key: str,
    base_url: str,
    model_name: str,
    api_version: Optional[str],
    messages: List[dict],
    max_tokens: Optional[int] = None,
    temperature: Optional[float] = None,
    system_prompt: Optional[str] = None,
):
    """Normalizes URL, headers, and payload across Azure OpenAI, Anthropic, and OpenAI-compatible providers."""
    clean_url = (base_url or "").rstrip("/")
    if clean_url and not clean_url.startswith("http://") and not clean_url.startswith("https://"):
        clean_url = f"https://{clean_url}"

    is_azure = "openai.azure.com" in clean_url or "azure.com" in clean_url
    if is_azure:
        clean_endpoint = re.sub(r"/openai(/.*)?$", "", clean_url)
        ver = api_version or DEFAULT_API_VERSION or "2024-10-21"
        target_url = f"{clean_endpoint}/openai/deployments/{model_name}/chat/completions?api-version={ver}"
        headers = {"api-key": api_key, "Content-Type": "application/json"}
        payload = {"messages": messages}
        if max_tokens is not None:
            payload["max_tokens"] = max_tokens
        if temperature is not None:
            payload["temperature"] = temperature
        return "azure", target_url, headers, payload

    if "anthropic.com" in clean_url:
        target_url = (
            clean_url
            if clean_url.endswith("/messages")
            else (f"{clean_url}/messages" if clean_url.endswith("/v1") else f"{clean_url}/v1/messages")
        )
        headers = {
            "x-api-key": api_key,
            "anthropic-version": "2023-06-01",
            "Content-Type": "application/json"
        }
        non_system = [m for m in messages if m.get("role") != "system"]
        sys_parts = [system_prompt] if system_prompt else [m.get("content", "") for m in messages if m.get("role") == "system" and m.get("content")]
        payload = {
            "model": model_name,
            "messages": non_system,
            "max_tokens": max_tokens or 4096
        }
        if sys_parts:
            payload["system"] = "\n\n".join(sys_parts)
        if temperature is not None:
            payload["temperature"] = temperature
        return "anthropic", target_url, headers, payload

    endpoint = clean_url.rstrip("/")
    target_url = f"{endpoint}/chat/completions" if not endpoint.endswith("/chat/completions") else endpoint
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    payload = {"model": model_name, "messages": messages}
    if max_tokens is not None:
        payload["max_tokens"] = max_tokens
    if temperature is not None:
        payload["temperature"] = temperature
    return "openai", target_url, headers, payload

def check_credentials_validity(api_key: str, base_url: str, model_name: str, api_version: str = None) -> dict:
    api_key = (api_key or "").strip()
    base_url = (base_url or "").rstrip("/")
    if base_url and not base_url.startswith("http://") and not base_url.startswith("https://"):
        base_url = f"https://{base_url}"
    is_local = "localhost" in base_url or "127.0.0.1" in base_url
    if not api_key and not is_local:
        return {
            "valid": False,
            "error": "No API Key configured. Please enter your API key in Settings.",
            "model": model_name
        }

    try:
        _, test_url, headers, payload = _build_provider_request(
            api_key=api_key,
            base_url=base_url,
            model_name=model_name,
            api_version=api_version,
            messages=[{"role": "user", "content": "ping"}],
            max_tokens=1,
        )
        resp = requests.post(test_url, headers=headers, json=payload, timeout=6.0)

        if 200 <= resp.status_code < 300 or resp.status_code == 400:
            return {"valid": True, "model": model_name, "provider_url": base_url}
        elif resp.status_code == 401:
            return {
                "valid": False,
                "error": "Invalid API Key (401 Unauthorized).",
                "model": model_name
            }
        elif resp.status_code == 403:
            return {
                "valid": False,
                "error": "Access forbidden (403). Check permissions or VNet.",
                "model": model_name
            }
        elif resp.status_code == 404:
            return {
                "valid": False,
                "error": f"Deployment '{model_name}' not found (404).",
                "model": model_name
            }
        else:
            err_text = resp.text[:120] if resp.text else f"Status code {resp.status_code}"
            return {
                "valid": False,
                "error": f"API Provider Error ({resp.status_code}): {err_text}",
                "model": model_name
            }
    except requests.exceptions.Timeout:
        return {
            "valid": False,
            "error": "Timeout after 6s",
            "model": model_name
        }
    except requests.exceptions.ConnectionError:
        return {
            "valid": False,
            "error": f"Cannot reach provider at {base_url}. Please ensure URL is correct.",
            "model": model_name
        }
    except Exception as e:
        return {"valid": False, "error": f"Validation failed: {str(e)}", "model": model_name}


@app.get("/health")
def health():
    has_server_config = bool(os.getenv("LLM_API_KEY") and (os.getenv("LLM_BASE_URL") or os.getenv("LLM_MODEL")))
    is_local = "localhost" in DEFAULT_BASE_URL or "127.0.0.1" in DEFAULT_BASE_URL
    return {
        "status": "healthy",
        "provider_url": DEFAULT_BASE_URL,
        "default_model": DEFAULT_MODEL_NAME,
        "has_server_key": bool(DEFAULT_API_KEY),
        "has_server_config": has_server_config,
        "server_settings_valid": bool(DEFAULT_API_KEY or is_local)
    }

@app.post("/validate_key")
def validate_key(request: ValidateKeyRequest):
    """Validates the LLM API key with zero token usage via provider model endpoint."""
    user_key = (request.api_key or "").strip()
    user_base_url = (request.base_url or "").strip()
    user_model = (request.model or "").strip()
    user_api_version = (request.api_version or "").strip()

    # Fallback to server defaults if client key is empty and server key exists
    api_key = user_key or DEFAULT_API_KEY
    base_url = user_base_url or DEFAULT_BASE_URL
    model_name = user_model or DEFAULT_MODEL_NAME
    api_version = user_api_version or DEFAULT_API_VERSION

    res = check_credentials_validity(api_key, base_url, model_name, api_version)
    res["uses_server_key"] = bool(not user_key and DEFAULT_API_KEY)
    return res

PROVIDER_PRESETS = [
    {
        "id": "openai",
        "name": "OpenAI",
        "model": "",
        "base_url": "https://api.openai.com/v1",
        "catalog_id": "openai",
        "placeholder": "e.g. gpt-4o, o3-mini",
        "default": True
    },
    {
        "id": "anthropic",
        "name": "Anthropic",
        "model": "",
        "base_url": "https://api.anthropic.com/v1",
        "catalog_id": "anthropic",
        "placeholder": "e.g. claude-sonnet-4-5"
    },
    {
        "id": "google",
        "name": "Google Gemini",
        "model": "",
        "base_url": "https://generativelanguage.googleapis.com/v1beta/openai/",
        "catalog_id": "google",
        "placeholder": "e.g. gemini-2.5-flash"
    },
    {
        "id": "deepseek",
        "name": "DeepSeek",
        "model": "",
        "base_url": "https://api.deepseek.com",
        "catalog_id": "deepseek",
        "placeholder": "e.g. deepseek-chat, deepseek-reasoner"
    },
    {
        "id": "openrouter",
        "name": "OpenRouter",
        "model": "",
        "base_url": "https://openrouter.ai/api/v1",
        "catalog_id": "openrouter",
        "placeholder": "e.g. openrouter/auto"
    },
    {
        "id": "azure-openai",
        "name": "Azure OpenAI",
        "model": "",
        "base_url": "https://<your-resource>.openai.azure.com",
        "api_version": "2024-10-21",
        "catalog_id": "azure",
        "placeholder": "Your Azure deployment name"
    },
    {
        "id": "groq",
        "name": "Groq",
        "model": "",
        "base_url": "https://api.groq.com/openai/v1",
        "catalog_id": "groq",
        "placeholder": "e.g. llama-3.3-70b-versatile"
    },
    {
        "id": "mistral",
        "name": "Mistral AI",
        "model": "",
        "base_url": "https://api.mistral.ai/v1",
        "catalog_id": "mistral",
        "placeholder": "e.g. mistral-large-latest"
    },
    {
        "id": "xai",
        "name": "xAI (Grok)",
        "model": "",
        "base_url": "https://api.x.ai/v1",
        "catalog_id": "xai",
        "placeholder": "e.g. grok-3"
    },
    {
        "id": "together",
        "name": "Together AI",
        "model": "",
        "base_url": "https://api.together.xyz/v1",
        "catalog_id": "togetherai",
        "placeholder": "e.g. meta-llama/Llama-3.3-70B-Instruct-Turbo"
    },
    {
        "id": "ollama-local",
        "name": "Ollama (Self-Hosted)",
        "model": "",
        "base_url": "http://localhost:11434/v1",
        "catalog_id": "",
        "placeholder": "e.g. llama3.2, qwen2.5",
        "notice": "Self-hosted only: Ollama does not run on this server. Requires your own Ollama instance (use Direct Browser mode if local)."
    }
]

_MODEL_CATALOG_CACHE = {"data": None, "fetched_at": 0.0}
_MODEL_CATALOG_TTL_SECONDS = 6 * 3600


def _get_public_model_catalog() -> dict:
    """Fetches and caches the public models.dev catalog with graceful offline fallback."""
    now = time.time()
    if _MODEL_CATALOG_CACHE["data"] is not None and (now - _MODEL_CATALOG_CACHE["fetched_at"]) < _MODEL_CATALOG_TTL_SECONDS:
        return _MODEL_CATALOG_CACHE["data"]
    try:
        resp = requests.get("https://models.dev/api.json", timeout=5)
        if resp.ok:
            data = resp.json()
            if isinstance(data, dict):
                _MODEL_CATALOG_CACHE["data"] = data
                _MODEL_CATALOG_CACHE["fetched_at"] = now
                return data
    except Exception:
        pass
    return _MODEL_CATALOG_CACHE["data"] or {}


@app.get("/models/catalog")
def models_catalog(provider: str = ""):
    """Returns up-to-date model IDs for a provider from the public models.dev catalog."""
    preset = next((p for p in PROVIDER_PRESETS if p["id"] == provider), None)
    catalog_id = preset.get("catalog_id", "") if preset else provider
    if not catalog_id:
        return {"provider": provider, "models": []}

    catalog = _get_public_model_catalog()
    provider_entry = catalog.get(catalog_id)
    if not isinstance(provider_entry, dict):
        return {"provider": provider, "models": []}

    raw_models = provider_entry.get("models") or {}
    items = []
    for model_id, info in raw_models.items():
        if not isinstance(info, dict):
            continue
        items.append({
            "id": model_id,
            "name": info.get("name") or model_id,
            "release_date": info.get("release_date") or ""
        })
    items.sort(key=lambda m: (m["release_date"], m["id"]), reverse=True)
    return {
        "provider": provider,
        "models": [{"id": m["id"], "name": m["name"]} for m in items]
    }

@app.get("/models")
def models():
    """Returns provider info, recommended presets, and server-configured default status."""
    has_server_config = bool(
        os.getenv("LLM_API_KEY") and (os.getenv("LLM_BASE_URL") or os.getenv("LLM_MODEL"))
    )
    is_local = "localhost" in DEFAULT_BASE_URL or "127.0.0.1" in DEFAULT_BASE_URL

    presets = []
    for p in PROVIDER_PRESETS:
        item = dict(p)
        if has_server_config:
            item["default"] = False
        presets.append(item)

    return {
        "default_model": DEFAULT_MODEL_NAME,
        "default_base_url": DEFAULT_BASE_URL,
        "has_server_key": bool(DEFAULT_API_KEY),
        "has_server_config": has_server_config,
        "default_preset": "custom" if has_server_config else "deepseek-flash",
        "server_settings_valid": bool(DEFAULT_API_KEY or is_local),
        "presets": presets
    }

@app.post("/chat")
def chat(request: ChatRequest):
    if not request.data and not request.messages:
        raise HTTPException(400, "No data or messages provided")
    
    api_key = (request.api_key or "").strip() or DEFAULT_API_KEY
    base_url = (request.base_url or "").strip() or DEFAULT_BASE_URL
    model_name = (request.model or "").strip() or DEFAULT_MODEL_NAME
    api_version = (request.api_version or "").strip() or DEFAULT_API_VERSION

    if not api_key and "localhost" not in base_url and "127.0.0.1" not in base_url:
        raise HTTPException(
            status_code=400,
            detail="No API Key provided. Please configure your API key in Settings or server environment variables."
        )

    try:
        df = pd.DataFrame(request.data) if request.data else pd.DataFrame()
        agent = ReActAgent(
            df=df,
            api_key=api_key,
            base_url=base_url,
            model_name=model_name,
            api_version=api_version,
            active_skills=request.active_skills,
            row_count=request.row_count,
            dataset_profile=request.dataset_profile,
        )
        result = agent.process_query(
            user_query=request.message,
            messages=request.messages,
            tool_results=request.tool_results
        )
        return result
    except Exception as e:
        raise HTTPException(500, f"Agent error: {str(e)}")

@app.post("/complete")
def complete(request: CompleteRequest):
    """Single-shot tool-free completion endpoint for Vega/Mermaid AI generators."""
    if not request.prompt or not request.prompt.strip():
        raise HTTPException(400, "No prompt provided")

    api_key = (request.api_key or "").strip() or DEFAULT_API_KEY
    base_url = (request.base_url or "").strip() or DEFAULT_BASE_URL
    model_name = (request.model or "").strip() or DEFAULT_MODEL_NAME
    api_version = (request.api_version or "").strip() or DEFAULT_API_VERSION

    if not api_key and "localhost" not in base_url and "127.0.0.1" not in base_url:
        raise HTTPException(
            status_code=401,
            detail="No API Key provided. Please configure your API key in Settings or server environment variables."
        )

    sample_rows = request.data[:20] if isinstance(request.data, list) else []
    user_prompt = request.prompt
    if sample_rows:
        user_prompt = f"{request.prompt}\n\nSample rows ({len(sample_rows)}):\n{json.dumps(sample_rows, default=str)}"

    system_instruction = "You are a concise data visualization code generator. Follow all formatting instructions strictly."
    provider, target_url, headers, payload = _build_provider_request(
        api_key=api_key,
        base_url=base_url,
        model_name=model_name,
        api_version=api_version,
        messages=[
            {"role": "system", "content": system_instruction},
            {"role": "user", "content": user_prompt},
        ],
        max_tokens=4096,
        temperature=0.1,
        system_prompt=system_instruction,
    )

    try:
        resp = requests.post(target_url, headers=headers, json=payload, timeout=45.0)
    except requests.exceptions.Timeout:
        raise HTTPException(504, "LLM request timed out after 45s.")
    except requests.exceptions.RequestException as e:
        raise HTTPException(502, f"Upstream provider request failed: {str(e)}")

    if resp.status_code in (401, 403):
        try:
            err_json = resp.json()
            err_detail = err_json.get("error", {}).get("message") or err_json.get("detail") or resp.reason
        except Exception:
            err_detail = resp.text[:200] or f"Authentication failed ({resp.status_code})"
        raise HTTPException(status_code=resp.status_code, detail=err_detail)

    if not (200 <= resp.status_code < 300):
        err_text = resp.text[:200] if resp.text else f"Status code {resp.status_code}"
        raise HTTPException(502, f"Provider error ({resp.status_code}): {err_text}")

    try:
        data = resp.json()
    except Exception:
        raise HTTPException(502, "Provider returned invalid JSON.")

    if provider == "anthropic":
        blocks = data.get("content") if isinstance(data, dict) else None
        answer = "".join(
            block.get("text", "")
            for block in (blocks or [])
            if isinstance(block, dict) and block.get("type") == "text"
        )
    else:
        choices = data.get("choices") if isinstance(data, dict) else None
        message = choices[0].get("message") if (isinstance(choices, list) and choices) else None
        answer = (message or {}).get("content", "")

    if not answer or not str(answer).strip():
        raise HTTPException(502, "Provider returned an empty completion.")

    return {"answer": str(answer)}


def _openai_messages_to_anthropic(messages: List[dict]) -> tuple[str, List[dict]]:
    """Convert OpenAI-style chat/tool messages into Anthropic (system, messages)."""
    system_parts = []
    out: List[dict] = []
    for msg in messages:
        role = msg.get("role")
        if role == "system":
            if msg.get("content"):
                system_parts.append(str(msg["content"]))
        elif role == "assistant":
            blocks = []
            if msg.get("content"):
                blocks.append({"type": "text", "text": str(msg["content"])})
            for tc in msg.get("tool_calls") or []:
                fn = tc.get("function") or {}
                raw_args = fn.get("arguments", "{}")
                try:
                    parsed = json.loads(raw_args) if isinstance(raw_args, str) else (raw_args or {})
                except Exception:
                    parsed = {}
                blocks.append({
                    "type": "tool_use",
                    "id": tc.get("id") or "toolu_1",
                    "name": fn.get("name") or "",
                    "input": parsed if isinstance(parsed, dict) else {},
                })
            if blocks:
                out.append({"role": "assistant", "content": blocks})
        elif role == "tool":
            block = {
                "type": "tool_result",
                "tool_use_id": msg.get("tool_call_id") or "",
                "content": str(msg.get("content") or ""),
            }
            if out and out[-1]["role"] == "user" and isinstance(out[-1]["content"], list):
                out[-1]["content"].append(block)
            else:
                out.append({"role": "user", "content": [block]})
        else:
            out.append({"role": "user", "content": str(msg.get("content") or "")})
    return "\n\n".join(system_parts), out


@app.post("/llm/step")
def llm_step(request: LlmStepRequest):
    """Single-turn LLM tool-calling proxy for browser-executed ReAct workflows (e.g. Draft Story)."""
    if not request.messages:
        raise HTTPException(400, "No messages provided")

    api_key = (request.api_key or "").strip() or DEFAULT_API_KEY
    base_url = (request.base_url or "").strip() or DEFAULT_BASE_URL
    model_name = (request.model or "").strip() or DEFAULT_MODEL_NAME
    api_version = (request.api_version or "").strip() or DEFAULT_API_VERSION

    if not api_key and "localhost" not in base_url and "127.0.0.1" not in base_url:
        raise HTTPException(
            status_code=401,
            detail="No API Key provided. Please configure your API key in Settings or server environment variables."
        )

    provider, target_url, headers, payload = _build_provider_request(
        api_key=api_key,
        base_url=base_url,
        model_name=model_name,
        api_version=api_version,
        messages=request.messages,
        max_tokens=request.max_tokens,
        temperature=request.temperature,
    )

    if provider == "anthropic":
        sys_text, anth_msgs = _openai_messages_to_anthropic(request.messages)
        payload["messages"] = anth_msgs
        if sys_text:
            payload["system"] = sys_text
        if request.tools:
            payload["tools"] = [
                {
                    "name": (t.get("function") or {}).get("name", ""),
                    "description": (t.get("function") or {}).get("description", ""),
                    "input_schema": (t.get("function") or {}).get("parameters", {"type": "object", "properties": {}}),
                }
                for t in request.tools
            ]
        if request.tool_choice == "auto":
            payload["tool_choice"] = {"type": "auto"}
        elif isinstance(request.tool_choice, dict) and request.tool_choice.get("type") == "function":
            payload["tool_choice"] = {"type": "tool", "name": (request.tool_choice.get("function") or {}).get("name", "")}
    else:
        if request.tools:
            payload["tools"] = request.tools
        if request.tool_choice is not None:
            payload["tool_choice"] = request.tool_choice

    try:
        resp = requests.post(target_url, headers=headers, json=payload, timeout=90.0)
    except requests.exceptions.Timeout:
        raise HTTPException(504, "LLM request timed out after 90s.")
    except requests.exceptions.RequestException as e:
        raise HTTPException(502, f"Upstream provider request failed: {str(e)}")

    if resp.status_code in (401, 403):
        try:
            err_json = resp.json()
            err_detail = err_json.get("error", {}).get("message") or err_json.get("detail") or resp.reason
        except Exception:
            err_detail = resp.text[:200] or f"Authentication failed ({resp.status_code})"
        raise HTTPException(status_code=resp.status_code, detail=err_detail)

    if not (200 <= resp.status_code < 300):
        err_text = resp.text[:200] if resp.text else f"Status code {resp.status_code}"
        raise HTTPException(502, f"Provider error ({resp.status_code}): {err_text}")

    try:
        data = resp.json()
    except Exception:
        raise HTTPException(502, "Provider returned invalid JSON.")

    if provider == "anthropic":
        blocks = data.get("content") if isinstance(data, dict) else []
        text_parts = []
        tool_calls = []
        for idx, block in enumerate(blocks or []):
            if not isinstance(block, dict):
                continue
            if block.get("type") == "text":
                text_parts.append(block.get("text", ""))
            elif block.get("type") == "tool_use":
                tool_calls.append({
                    "id": block.get("id") or f"toolu_{idx}",
                    "type": "function",
                    "function": {
                        "name": block.get("name", ""),
                        "arguments": json.dumps(block.get("input") or {}),
                    },
                })
        message = {"role": "assistant", "content": "\n".join(text_parts) or None}
        if tool_calls:
            message["tool_calls"] = tool_calls
        return {"message": message}

    choices = data.get("choices") if isinstance(data, dict) else None
    message = choices[0].get("message") if (isinstance(choices, list) and choices) else None
    if not message:
        raise HTTPException(502, "Provider returned an empty or invalid response.")
    return {"message": message}

@app.post("/execute_code")
def execute_code_endpoint(request: ExecuteCodeRequest):
    """Direct fast-path endpoint to execute Python code against active data or standalone."""
    if not request.code or not request.code.strip():
        raise HTTPException(400, "No code provided")
    if execute_python_code is None:
        raise HTTPException(500, "Code execution engine is unavailable.")
    try:
        df = pd.DataFrame(request.data) if request.data else pd.DataFrame()
        result = execute_python_code(df, request.code)
        return result
    except Exception as e:
        raise HTTPException(500, f"Execution failed: {str(e)}")

@app.get("/agent_skills")
def agent_skills():
    """Manifest of runtime agent skills for the frontend toggle UI."""
    return {"skills": list_skills()}

@app.get("/readme")
def get_readme():
    try:
        with open("README.md", "r", encoding="utf-8") as f:
            content = f.read()
        return {"content": content}
    except Exception as e:
        raise HTTPException(500, f"Error reading README.md: {str(e)}")

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATIC_DIR = os.path.join(BASE_DIR, "static")

@app.get("/imprint")
def get_imprint():
    imprint_path = os.path.join(BASE_DIR, "IMPRINT.md")
    if os.path.exists(imprint_path):
        try:
            with open(imprint_path, "r", encoding="utf-8") as f:
                content = f.read().strip()
            if content:
                return {"available": True, "content": content}
        except Exception:
            pass
    return {"available": False, "content": ""}

@app.get("/privacy")
def get_privacy():
    privacy_path = os.path.join(BASE_DIR, "PRIVACY.md")
    if os.path.exists(privacy_path):
        try:
            with open(privacy_path, "r", encoding="utf-8") as f:
                content = f.read().strip()
            if content:
                return {"available": True, "content": content}
        except Exception:
            pass
    return {"available": False, "content": ""}

# Mount the static site at the root
app.mount("/static", StaticFiles(directory=STATIC_DIR, html=True), name="static")

@app.get("/")
def root():
    from fastapi.responses import FileResponse
    return FileResponse(os.path.join(STATIC_DIR, "index.html"))

@app.get("/welcome")
def welcome():
    from fastapi.responses import FileResponse
    return FileResponse(os.path.join(STATIC_DIR, "index.html"))

@app.get("/favicon.ico", include_in_schema=False)
def favicon():
    from fastapi.responses import FileResponse
    return FileResponse(os.path.join(STATIC_DIR, "favicon.ico"))

@app.get("/{filename:path}.map", include_in_schema=False)
def sourcemap_fallback(filename: str):
    from fastapi.responses import Response
    return Response(content="{}", media_type="application/json")

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)

