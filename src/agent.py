import os
import re
import json
import math
import pandas as pd
import numpy as np
from openai import OpenAI, AzureOpenAI
try:
    from src.tools import get_dataframe_schema, OPENAI_TOOLS, CLIENT_DELEGATED_TOOLS
    from src.sandbox import execute_python_code, _json_safe_cell
except ImportError:
    from tools import get_dataframe_schema, OPENAI_TOOLS, CLIENT_DELEGATED_TOOLS
    from sandbox import execute_python_code, _json_safe_cell
try:
    from src.agent_skills import normalize_active_skills
except ImportError:
    try:
        from agent_skills import normalize_active_skills
    except ImportError:
        def normalize_active_skills(active_skills):
            return sorted(active_skills) if active_skills else ["dataviz", "data-audit"]


DUPLICATE_CALL_HINT = "Already executed with identical arguments; synthesize findings or query a different slice."


def _canonical_tool_key(func_name: str, func_args: dict) -> str:
    normalized = func_args if isinstance(func_args, dict) else {}
    return f"{func_name}:{json.dumps(normalized, sort_keys=True, default=str)}"


def _sanitize_answer(text: str) -> str:
    """Removes raw LLM tool markup/tokens that might leak into text responses."""
    if not text:
        return "Analysis complete."
    cleaned = re.sub(r'<\|tool_call_start\|>[\s\S]*?(<\|tool_call_end\|>|$)', '', text)
    cleaned = re.sub(r'<tool_call>[\s\S]*?(</tool_call>|$)', '', cleaned)
    cleaned = re.sub(r'<function=[\w_]+>[\s\S]*?(</function>|$)', '', cleaned)
    cleaned = re.sub(r'<parameter=[\w_]+>[\s\S]*?(</parameter>|$)', '', cleaned)
    cleaned = cleaned.strip()
    return cleaned if cleaned else "Analysis and visualization complete."


def _sanitize_records(records):
    """Convert NaN/Inf, pd.NA/NaT, numpy scalars, and dates to JSON-safe Python types."""
    sanitized = []
    for r in records:
        sanitized.append({k: _json_safe_cell(v) for k, v in r.items()})
    return sanitized


class ReActAgent:
    def __init__(
        self,
        df: pd.DataFrame = None,
        api_key: str = None,
        base_url: str = None,
        model_name: str = None,
        api_version: str = None,
        active_skills: list = None,
        row_count: int = None,
        dataset_profile: str = None,
        delegate_client_tools: bool = True,
        client=None,
        timeout: float = 45.0,
        max_steps: int = 10,
    ):
        self.df = df if df is not None else pd.DataFrame()
        self.schema = get_dataframe_schema(self.df)
        self.row_count = row_count if row_count is not None else len(self.df)
        self.dataset_profile = dataset_profile or ""
        self.delegate_client_tools = delegate_client_tools
        self.max_steps = max(1, int(max_steps))
        self.active_skills = normalize_active_skills(active_skills)
        self.dataviz_on = "dataviz" in self.active_skills
        self.audit_on = "data-audit" in self.active_skills
        self.narrative_on = "executive-narrative" in self.active_skills
        self.forecast_on = "predictive-forecast" in self.active_skills
        
        self.api_key = api_key or os.getenv("LLM_API_KEY") or ""
        self.base_url = (base_url or os.getenv("LLM_BASE_URL") or "https://api.deepseek.com").strip()
        self.model_name = (model_name or os.getenv("LLM_MODEL") or "deepseek-chat").strip()
        self.api_version = (api_version or os.getenv("LLM_API_VERSION") or "2024-10-21").strip()

        if self.base_url and not self.base_url.startswith("http://") and not self.base_url.startswith("https://"):
            self.base_url = f"https://{self.base_url}"

        is_azure = "openai.azure.com" in self.base_url or "azure.com" in self.base_url

        if client is not None:
            self.client = client
        elif is_azure:
            clean_endpoint = re.sub(r"/openai(/.*)?$", "", self.base_url.rstrip("/"))
            self.client = AzureOpenAI(
                azure_endpoint=clean_endpoint,
                api_key=self.api_key or "no-key",
                api_version=self.api_version,
                timeout=timeout
            )
        else:
            extra_headers = {"x-api-key": self.api_key} if ("anthropic" in self.base_url and self.api_key) else None
            self.client = OpenAI(
                api_key=self.api_key or "no-key",
                base_url=self.base_url,
                default_headers=extra_headers,
                timeout=timeout
            )

    def _build_response(
        self,
        answer: str,
        logs: list = None,
        images: list = None,
        code_blocks: list = None,
        status: str = "completed",
        error: str = None,
        usage: dict = None,
    ) -> dict:
        """Helper to construct standardized agent response dictionary."""
        res = {
            "status": status,
            "answer": answer,
            "logs": logs or [],
            "images": images or [],
            "code_blocks": code_blocks or [],
            "df_head": _sanitize_records(self.df.head(5).to_dict(orient='records')) if hasattr(self.df, 'head') else []
        }
        if error is not None:
            res["error"] = error
        if usage is not None:
            res["usage"] = usage
        return res

    def _execute_tool(self, tool_name: str, tool_args: dict):
        """Executes server-side Python tools directly and rejects un-delegated or unknown tools."""
        if tool_name == "audit_dataset" and not self.audit_on:
            return "Error: Tool 'audit_dataset' is disabled (data-audit skill off).", []
        if tool_name == "execute_python_code":
            args = tool_args if isinstance(tool_args, dict) else {}
            code = args.get("code") or args.get("python_code") or args.get("script") or ""
            sql_query = args.get("sql_query") or args.get("query") or args.get("sql")
            try:
                result = execute_python_code(self.df, code, sql_query=sql_query)
                raw_out = str(result.get("output", ""))
                max_chars = 16000
                if len(raw_out) > max_chars:
                    # Preserve trailing LINT warnings so chart self-correction keeps working.
                    lint_lines = [ln for ln in raw_out.splitlines() if "LINT [" in ln or "LINT:" in ln]
                    head = raw_out[:max_chars]
                    suffix = "\n...[output truncated]"
                    if lint_lines:
                        missing = [ln for ln in lint_lines if ln not in head]
                        if missing:
                            suffix += "\n" + "\n".join(missing)
                    raw_out = head + suffix
                return raw_out, result.get("images", [])
            except Exception as e:
                return f"Tool execution error: {str(e)}", []
        if tool_name in CLIENT_DELEGATED_TOOLS:
            return f"Client delegation required: '{tool_name}' must be executed client-side via DuckDB-Wasm.", []
        return f"Error: Tool '{tool_name}' not recognized.", []

    def _build_system_prompt(self) -> str:
        """Assemble the system prompt, filtering skill blocks by toggle state."""
        row_info = f"Dataset size: {self.row_count:,} total rows.\n" if self.row_count else ""
        profile_info = f"FULL DATASET PROFILE & PRE-COMPUTED METRICS (100% DATA):\n{self.dataset_profile}\n\n" if self.dataset_profile else ""
        base = (
            f"You are a concise, highly efficient data analyst AI.\n"
            f"{row_info}"
            f"Schema:\n{self.schema}\n\n"
            f"{profile_info}"
            "ABOUT THIS WORKBENCH & UI CONTEXT:\n"
            "- The user is interacting with an interactive Data Visualization Workbench organized into 4 primary views:\n"
            "  * Table: LineUp interactive attributes, multi-attribute ranking, sorting, and column distributions.\n"
            "  * Explorer: Graphic-Walker drag-and-drop visual exploration.\n"
            "  * Charts: Vega-Lite declarative statistical visualizations, Sankey flow diagrams, Mermaid diagrams (sankey-beta, radar, treemap, flowchart, pie, XY), and Particles/SandDance 3D/2D unit visualizations.\n"
            "  * Canvas: Spatial storytelling board for notes, pinned charts, AI outputs, and View Links.\n"
            "- Next to this chat panel, the user has a 'Live Data State' preview showing the first few rows of the active DataFrame. When you filter or modify data, that preview updates dynamically.\n\n"
            "CRITICAL EXECUTION RULES:\n"
            "1. DUCKDB-WASM ENGINE FOR ACCURATE ANALYTICS: For ANY aggregations, sums, averages, counts, unique values, filtering, group-by metrics, or correlations across the complete dataset, ALWAYS call `execute_sql` with DuckDB SQL targeting table `dataset`. The client executes this query directly on the 100% full dataset in DuckDB-Wasm with zero sampling and exact mathematical precision.\n"
            "2. THINK FIRST: Plan your steps before calling any tool. Do not guess or test randomly.\n"
            "3. NO REDUNDANT EXPLORATION: The columns, data types, and sample data are already given above. Do NOT call `list_columns` or `get_info` unless the user explicitly asked for them.\n"
            "4. BE DECISIVE (TARGET 1-2 STEPS MAX):\n"
            "   - For metrics or aggregations across the dataset, call `execute_sql`.\n"
            "   - For charts or visualizations, call `generate_python_chart(sql_query, python_code)` prioritizing `seaborn` (`sns`) alongside `matplotlib.pyplot` (`plt`) and `VK_*` helpers.\n"
            "   - For machine learning (e.g. KNeighborsClassifier, RandomForest, LogisticRegression), statistical modeling (statsmodels), or general Python computations, call `execute_python_code(code, sql_query=...)`. Supply `sql_query` to project needed columns into `df`.\n"
            "   - Once a plot is generated successfully, do not re-run or repeat plotting code unless there was an explicit Execution error or a LINT warning to fix.\n"
            "5. KEEP IT SHORT & CONCISE: Present direct answers without unnecessary filler text.\n"
            "6. DATASET MUTATIONS & CALCULATED COLUMNS: When the user asks to add, calculate, or derive a new column or metric, invoke `propose_column(column_name, sql_expression, description)`. This runs a safe dry-run preview and presents an interactive confirmation card for the user to commit the column to the active dataset.\n\n"
        )
        if self.audit_on:
            base += (
                "ROUTING (two-track):\n"
                "- fast-path: explicit chart request ('bar chart of X by Y'). Go straight to one `generate_python_chart` call.\n"
                "- eda-path: vague request ('analyze revenue', 'what drives churn', 'summarize dataset'). First call `summarize_dataset` or `audit_dataset`, then state 2-3 hypotheses as VisualizationPlan JSON "
                '{"metric, dimension, filter, agg, rollup, intent, mode} intent in [ranking, trend, distribution, group_compare, relation, part_whole, correlation, change_2pt], '
                "mode in [exploration, editorial, narrative]. Execute one plan at a time.\n\n"
            )
        else:
            base += (
                "ROUTING: the data-audit skill is OFF. Use `summarize_dataset` for overviews or go straight to `generate_python_chart`.\n\n"
            )
        if self.dataviz_on:
            base += (
                "CHART RULES & STYLE MODES (one chart, one checkable statement):\n"
                "- Mandatory Seaborn: ALWAYS use Seaborn plotting methods (`sns.barplot(data=..., x=..., y=..., ax=ax)`, `sns.lineplot`, `sns.scatterplot`, `sns.histplot`, `sns.boxplot`, `sns.heatmap`) targeting `ax`. Do NOT call raw `ax.bar`, `ax.barh`, or `ax.plot` directly.\n"
                "- Select and apply one of 3 Style Modes for every chart:\n"
                "  1. `editorial` (Journalistic clarity & minimal data-ink): Restrained palette (`color=VK_PRIMARY`), horizontal grid only, left-aligned bold takeaway title with numbers, muted subtitle with units/aggregation/timeframe (e.g. 'USD thousands, monthly sum, 2024'), direct line/bar labels (`ax.bar_label` or `VK_direct_label_last`). Helper: `VK_apply_clean_layout(ax, title, subtitle, source)`.\n"
                "  2. `narrative` (Strategic decision-making & driver storytelling): MECE-sorted categories, comparison base in neutral gray (`VK_GRAY`), single focal driver in vivid accent (`VK_ACCENT`), full-sentence Action Title with numbers ('Segment A drove 68% of margin on 22% of customers'), in-plot callout explaining catalyst. Helper: `VK_apply_narrative_layout(ax, action_title, callout)`. Answer shape: Observation / Driver / Next step.\n"
                "  3. `exploration` (Diagnostic discovery): Faceted small multiples (`sns.FacetGrid`), distribution overlays (`sns.histplot`+KDE, `sns.ecdfplot`), descriptive exploratory titles with sample sizes.\n"
                "- Order in charts: Always sort categorical dimensions by metric value descending (or ascending) before plotting. Use horizontal bars (`y=cat, x=val`) when k>5 or labels are long.\n"
                "- Color restraint: Never assign arbitrary random colors to categories; use 1 uniform hue or highlight 1 driver in accent.\n"
                "- Layout & Title Integrity: NEVER call `ax.set_title()` or manual `ax.text()` loops when using layout helpers. Pass title, subtitle, or callout exclusively to `VK_apply_clean_layout(ax, title, subtitle)` or `VK_apply_narrative_layout(ax, action_title, callout)`. Always set clear axis labels (`ax.set_xlabel(...)`, `ax.set_ylabel(...)`) for continuous coordinates and scatterplots. Use `VK_label_bars(ax, fmt='%.1f')` or `VK_label_bars(ax, fmt='%d')` to label bars directly.\n"
                "- Palette & Highlighting: Never layer raw `ax.barh` on top of `sns.barplot`. For highlighted drivers, pass `palette=[VK_ACCENT if c == driver else VK_GRAY for c in df_sorted['cat']]` directly to `sns.barplot`.\n"
                "- Empirical Grounding: Verify that labels and takeaway titles strictly match the plotted data (e.g. if plotting rural districts, do not label them urban; check values before writing conclusions).\n"
                "- Pre-loaded helpers: VK_apply_clean_layout, VK_apply_narrative_layout, VK_direct_label_last, VK_label_bars, VK_palette, VK_ACCENT, VK_PRIMARY, VK_GRAY.\n"
                "- If the tool observation contains LINT warnings, fix them with one follow-up script.\n\n"
            )
        else:
            base += (
                "CHART INTEGRITY (always on): Use Seaborn (`sns.*`), bar axes start at 0, sort categorical bars by value, no single-series legends, "
                "always label scatter/continuous axes (xlabel/ylabel), and titles must state a takeaway with numbers. Fix LINT warnings on re-run.\n\n"
            )
        if self.narrative_on:
            base += (
                "EXECUTIVE NARRATIVE SKILL (Minto Pyramid Decision Memo):\n"
                "- Structure your textual response strictly as a C-suite Executive Decision Brief:\n"
                "  1. **Bottom-Line Up Front (BLUF)**: 1 definitive takeaway sentence stating the primary metric outcome, magnitude, and business impact with exact figures.\n"
                "  2. **Driver Decomposition**: MECE root-cause breakdown of why this occurred (Pareto 80/20 driver attribution, segment vs base variance).\n"
                "  3. **Strategic Action Matrix**: 2-3 prioritized next steps with owner/timeframe, expected upside, and trade-off or risk.\n"
                "- When generating charts, prioritize `narrative` mode using `VK_apply_narrative_layout(ax, action_title, callout)` highlighting the primary lever.\n\n"
            )
        if self.forecast_on:
            base += (
                "PREDICTIVE FORECAST & ANOMALIES SKILL (Forward Projections & Inflections):\n"
                "- Forward Extrapolation: For sequential/time-series metrics, compute trend projections (+N future periods) using rolling regression (`np.polyfit`) or exponential smoothing.\n"
                "- Confidence Horizons: Plot the historical series as solid line, forecast as dashed/dotted line (`linestyle='--'`), and render uncertainty bounds using `ax.fill_between(future_x, lower_bound, upper_bound, alpha=0.15, color=VK_PRIMARY)`.\n"
                "- Anomaly & Inflection Detection: Calculate outlier bounds (Z-score |z|>2.5 or IQR 1.5x) and inflection points (second derivative sign change). Annotate any detected anomaly or inflection with an in-plot highlight marker or callout.\n\n"
            )
        base += (
            "EXECUTION CAPABILITIES:\n"
            "- Python Matplotlib/Seaborn: Call `generate_python_chart(sql_query, python_code)` strictly when creating visual plots or charts. Figures generated via `plt` are captured, linted, and rendered directly in chat.\n"
            "- Python Data Science & ML: Call `execute_python_code(code, sql_query=...)` for machine learning (e.g. scikit-learn models like KNeighborsClassifier, clustering, regressions), statistical modeling (statsmodels), or general Python scripts. Provide `sql_query` to project data into `df`, or omit `sql_query` for pure scripts.\n"
            "- Mermaid diagrams: Query any needed data with `execute_sql`, then output the diagram directly inside a fenced ```mermaid ... ``` code block."
        )
        return base

    def _active_openai_tools(self) -> list:
        """Return tool schemas excluding disabled skills."""
        tools = list(OPENAI_TOOLS)
        if not self.audit_on:
            tools = [t for t in tools if not (isinstance(t, dict) and t.get("function", {}).get("name") == "audit_dataset")]
        return tools

    def process_query(self, user_query: str = None, messages: list = None, tool_results: list = None, max_steps: int = None):
        logs = []
        image_runs = []
        usage_totals = {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}
        has_usage = False

        def serialize_msg(m):
            if isinstance(m, dict):
                return m
            if hasattr(m, "model_dump"):
                return m.model_dump()
            if hasattr(m, "dict"):
                return m.dict()
            res = {"role": getattr(m, "role", "assistant"), "content": getattr(m, "content", None)}
            if getattr(m, "tool_calls", None):
                res["tool_calls"] = [
                    tc.model_dump() if hasattr(tc, "model_dump") else (tc.dict() if hasattr(tc, "dict") else tc)
                    for tc in m.tool_calls
                ]
            return res

        system_prompt = self._build_system_prompt()
        if messages is None:
            messages = [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_query or "Please analyze the dataset."}
            ]
        else:
            # Rehydrating conversation from client turn; enforce server system prompt at index 0.
            messages = [serialize_msg(m) for m in messages]
            if not messages or messages[0].get("role") != "system":
                messages.insert(0, {"role": "system", "content": system_prompt})
            else:
                messages[0] = {"role": "system", "content": system_prompt}
            if user_query and not tool_results and (not messages or messages[-1].get("content") != user_query):
                messages.append({"role": "user", "content": user_query})
            if tool_results:
                for tr in tool_results:
                    tr_id = tr.get("tool_call_id") or tr.get("id")
                    tr_content = tr.get("content", "")
                    messages.append({
                        "role": "tool",
                        "tool_call_id": tr_id,
                        "content": str(tr_content)
                    })
                    logs.append(f"Observation (DuckDB-Wasm): {str(tr_content)[:1000]}")

        effective_max_steps = max(1, int(max_steps if max_steps is not None else self.max_steps))
        tool_call_counts = {}
        last_tool_call_key = None
        for m in messages:
            if m.get("role") == "assistant" and isinstance(m.get("tool_calls"), list):
                for prev_tc in m["tool_calls"]:
                    fn_obj = prev_tc.get("function", {}) if isinstance(prev_tc, dict) else {}
                    prev_name = fn_obj.get("name", "")
                    raw_args = fn_obj.get("arguments", {})
                    if isinstance(raw_args, dict):
                        prev_args = raw_args
                    else:
                        try:
                            prev_args = json.loads(raw_args) if raw_args else {}
                        except Exception:
                            prev_args = {}
                    if prev_name:
                        prev_key = _canonical_tool_key(prev_name, prev_args)
                        tool_call_counts[prev_key] = tool_call_counts.get(prev_key, 0) + 1
                        last_tool_call_key = prev_key

        try:
            active_tools = self._active_openai_tools()
            for step in range(effective_max_steps):
                is_last_step = (step == effective_max_steps - 1)

                create_kwargs = {
                    "model": self.model_name,
                    "messages": messages,
                    "temperature": 0.1,
                }
                if not is_last_step and active_tools:
                    create_kwargs["tools"] = active_tools
                    create_kwargs["tool_choice"] = "auto"

                response = self.client.chat.completions.create(**create_kwargs)

                step_usage = getattr(response, "usage", None)
                if step_usage is not None:
                    has_usage = True
                    usage_totals["prompt_tokens"] += int(getattr(step_usage, "prompt_tokens", 0) or 0)
                    usage_totals["completion_tokens"] += int(getattr(step_usage, "completion_tokens", 0) or 0)
                    usage_totals["total_tokens"] += int(getattr(step_usage, "total_tokens", 0) or 0)

                choices = getattr(response, "choices", None) or []
                if not choices:
                    raise ValueError("LLM provider returned an empty choices list.")
                choice = choices[0]
                message = choice.message
                
                if getattr(message, 'tool_calls', None) and not is_last_step:
                    serialized_assistant = serialize_msg(message)
                    messages.append(serialized_assistant)
                    
                    client_calls = []
                    for tool_call in message.tool_calls:
                        func_name = tool_call.function.name
                        tc_id = tool_call.id
                        try:
                            raw_arguments = tool_call.function.arguments
                            func_args = json.loads(raw_arguments) if isinstance(raw_arguments, str) else (raw_arguments or {})
                            if not isinstance(func_args, dict):
                                raise ValueError("Tool arguments must be a JSON object.")
                        except (json.JSONDecodeError, ValueError, TypeError) as arg_err:
                            err_obs = f"Error: Invalid JSON arguments for '{func_name}' ({arg_err}). Please retry with valid JSON."
                            logs.append(f"Step {step+1} [Invalid Args]: {func_name}: {err_obs}")
                            messages.append({
                                "role": "tool",
                                "tool_call_id": tc_id,
                                "content": err_obs,
                            })
                            continue

                        call_key = _canonical_tool_key(func_name, func_args)
                        call_count = tool_call_counts.get(call_key, 0) + 1
                        tool_call_counts[call_key] = call_count
                        is_duplicate = (call_key == last_tool_call_key) or (call_count > 2)
                        last_tool_call_key = call_key

                        if is_duplicate:
                            logs.append(f"Step {step+1} [Deduplicated]: {func_name}({json.dumps(func_args)})")
                            messages.append({
                                "role": "tool",
                                "tool_call_id": tc_id,
                                "content": DUPLICATE_CALL_HINT
                            })
                            continue

                        if self.delegate_client_tools and func_name in CLIENT_DELEGATED_TOOLS:
                            logs.append(f"Step {step+1} [Delegating to DuckDB-Wasm]: {func_name}({json.dumps(func_args)})")
                            client_calls.append({
                                "id": tc_id,
                                "name": func_name,
                                "arguments": func_args
                            })
                            if func_name == "propose_column":
                                tool_call_counts.clear()
                                last_tool_call_key = None
                        else:
                            logs.append(f"Step {step+1} [Tool Call]: {func_name}({json.dumps(func_args)})")
                            observation, imgs = self._execute_tool(func_name, func_args)
                            if observation.startswith(("Error:", "Execution error:", "Tool execution error:")):
                                tool_call_counts.pop(call_key, None)
                                last_tool_call_key = None
                            has_lint = "LINT [" in observation or "LINT:" in observation
                            if imgs:
                                # If the previous chart had a lint warning and a new chart was generated to fix it,
                                # drop the previous flawed chart and replace it with the new one.
                                if image_runs and image_runs[-1].get("had_lint"):
                                    image_runs.pop()
                                executed_code = ""
                                if func_name == "execute_python_code" and isinstance(func_args, dict):
                                    executed_code = func_args.get("code") or func_args.get("script") or func_args.get("python_code") or ""
                                image_runs.append({"imgs": imgs, "had_lint": has_lint, "code": executed_code})
                            elif has_lint and image_runs:
                                image_runs[-1]["had_lint"] = True

                            logs.append(f"Observation: {observation}")

                            messages.append({
                                "role": "tool",
                                "tool_call_id": tc_id,
                                "content": observation
                            })

                    if client_calls:
                        collected_images = [img for run in image_runs for img in run.get("imgs", [])]
                        collected_code = [run.get("code", "") for run in image_runs for _ in run.get("imgs", [])]
                        resp = {
                            "status": "requires_action",
                            "tool_calls": client_calls,
                            "messages": [serialize_msg(m) for m in messages],
                            "logs": logs,
                            "images": collected_images,
                            "code_blocks": collected_code,
                            "df_head": _sanitize_records(self.df.head(5).to_dict(orient='records')) if hasattr(self.df, 'head') else []
                        }
                        if has_usage:
                            resp["usage"] = dict(usage_totals)
                        return resp

                    if step == effective_max_steps - 2:
                        messages.append({
                            "role": "system",
                            "content": "You have completed your analysis tool execution. Please now synthesize your findings and give your concise final answer to the user."
                        })
                else:
                    raw_answer = message.content or "Analysis complete."
                    answer = _sanitize_answer(raw_answer)
                    logs.append(f"Step {step+1} [Answer]: {answer}")
                    collected_images = [img for run in image_runs for img in run.get("imgs", [])]
                    collected_code = [run.get("code", "") for run in image_runs for _ in run.get("imgs", [])]
                    return self._build_response(
                        answer, logs, collected_images, collected_code,
                        usage=dict(usage_totals) if has_usage else None,
                    )

        except Exception as e:
            err_msg = (
                f"**AI Agent Error**: {str(e)}\n\n"
                f"Please verify that your API key, model name (`{self.model_name}`), and provider base URL (`{self.base_url}`) are valid in Settings."
            )
            logs.append(f"Agent Execution Error: {str(e)}")
            collected_images = [img for run in image_runs for img in run.get("imgs", [])]
            collected_code = [run.get("code", "") for run in image_runs for _ in run.get("imgs", [])]
            return self._build_response(
                err_msg, logs, collected_images, collected_code,
                status="error",
                error=str(e),
                usage=dict(usage_totals) if has_usage else None,
            )

        collected_images = [img for run in image_runs for img in run.get("imgs", [])]
        collected_code = [run.get("code", "") for run in image_runs for _ in run.get("imgs", [])]
        last_answer = "Generated the requested chart(s) based on your dataset." if collected_images else "Here is the summary based on the analysis completed."
        return self._build_response(
            _sanitize_answer(last_answer), logs, collected_images, collected_code,
            usage=dict(usage_totals) if has_usage else None,
        )

