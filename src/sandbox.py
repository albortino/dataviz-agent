"""Isolated subprocess Python sandbox for untrusted chart and ML code execution."""

import ast
import base64
import io
import json
import math
import os
import signal
import subprocess
import sys
import tempfile
import threading
import time
import types
import warnings

import numpy as np
import pandas as pd

_SANDBOX_MAX_CONCURRENCY = max(1, int(os.getenv("SANDBOX_MAX_CONCURRENCY", str(max(3, min(8, os.cpu_count() or 4))))))
_SANDBOX_SEMAPHORE = threading.Semaphore(_SANDBOX_MAX_CONCURRENCY)
_MAX_OUTPUT_CHARS = 20000
_SHARED_MPL_CACHE = os.path.join(tempfile.gettempdir(), "dataviz_mpl_cache")
os.makedirs(_SHARED_MPL_CACHE, exist_ok=True)

FORBIDDEN_CALLS = frozenset({
    'exec', 'eval', 'compile', '__import__', 'open',
    'getattr', 'setattr', 'delattr', 'hasattr', 'globals', 'locals',
    'vars', 'dir', 'help', 'breakpoint', 'exit', 'quit', 'input',
    'memoryview', 'system', 'popen', 'spawn', 'query'
})

FORBIDDEN_ATTRS = frozenset({
    '__subclasses__', '__globals__', '__builtins__', '__code__',
    '__import__', '__bases__', '__base__', '__mro__', '__class__',
    '__dict__', '__loader__', '__spec__', '__package__',
    '__reduce__', '__reduce_ex__', '__getattribute__',
    'gi_frame', 'gi_code', 'cr_frame', 'cr_code', 'ag_frame', 'ag_code',
    'f_back', 'f_globals', 'f_locals', 'f_builtins', 'f_code',
    'tb_frame', 'func_globals', 'func_code',
    'format', 'format_map', 'eval', 'query',
    'os', 'sys', 'subprocess', 'shutil', 'pathlib', 'urllib', 'importlib',
    'read_pickle'
})

ALLOWED_ROOT_MODULES = frozenset({
    'pandas', 'numpy', 'matplotlib', 'seaborn',
    'math', 'datetime', 'scipy', 'collections',
    'itertools', 'functools', 're', 'json',
    'vizkit', 'helpers', 'VK_palette', 'sklearn', 'statsmodels'
})


def _check_module_allowed(mod_name: str) -> bool:
    """Return True if a dotted module path is explicitly allowlisted for agent execution."""
    if not mod_name:
        return False
    if mod_name == 'src.vizkit' or mod_name.startswith('src.vizkit.'):
        return True
    root = mod_name.split('.')[0]
    if root in ALLOWED_ROOT_MODULES:
        return True
    return False


def _safe_import(name, globals=None, locals=None, fromlist=(), level=0):
    """Runtime __import__ guard matching the static AST allowlist."""
    if level != 0:
        raise ImportError("Relative imports are not permitted.")
    if name == 'src':
        if not fromlist or any(item != 'vizkit' for item in fromlist):
            raise ImportError(f"Importing module '{name}' is not permitted. Only safe data science and visualization libraries are allowed.")
    elif not _check_module_allowed(name):
        raise ImportError(f"Importing module '{name}' is not permitted. Only safe data science and visualization libraries are allowed.")
    if name == 'helpers' or name.startswith(('VK_', 'vk_')):
        return sys.modules.get('helpers') or __import__(name, globals, locals, fromlist, level)
    return __import__(name, globals, locals, fromlist, level)


SAFE_BUILTIN_NAMES = [
    'abs', 'all', 'any', 'bin', 'bool', 'bytes', 'callable',
    'chr', 'complex', 'dict', 'divmod', 'enumerate', 'filter',
    'float', 'format', 'frozenset', 'hash', 'hex', 'int',
    'isinstance', 'issubclass', 'iter', 'len', 'list', 'map',
    'max', 'min', 'next', 'oct', 'ord', 'pow', 'print',
    'range', 'repr', 'reversed', 'round', 'set', 'slice',
    'sorted', 'str', 'sum', 'tuple', 'type', 'zip',
    'True', 'False', 'None',
    'ArithmeticError', 'AssertionError', 'AttributeError', 'IndexError',
    'KeyError', 'NameError', 'StopIteration', 'TypeError', 'ValueError',
    'ZeroDivisionError', 'Exception'
]

_builtins_source = __builtins__ if isinstance(__builtins__, dict) else vars(__builtins__)
SAFE_BUILTINS = {k: _builtins_source[k] for k in SAFE_BUILTIN_NAMES if k in _builtins_source}
SAFE_BUILTINS['__import__'] = _safe_import


class TimeoutTransformer(ast.NodeTransformer):
    """Injects cooperative timeout checks into loops and function definitions."""

    def _create_check_call(self):
        return ast.Expr(
            value=ast.Call(
                func=ast.Name(id='__check_timeout__', ctx=ast.Load()),
                args=[],
                keywords=[]
            )
        )

    def visit_While(self, node):
        self.generic_visit(node)
        node.body.insert(0, self._create_check_call())
        return node

    def visit_For(self, node):
        self.generic_visit(node)
        node.body.insert(0, self._create_check_call())
        return node

    def visit_FunctionDef(self, node):
        self.generic_visit(node)
        node.body.insert(0, self._create_check_call())
        return node


def _validate_and_compile(code: str, timeout_seconds: float = 10.0):
    """Parse, AST-validate, inject timeout checks into, and compile untrusted code."""
    try:
        tree = ast.parse(code)
    except SyntaxError as e:
        raise ValueError(f"Syntax error in code: {e}")

    allowed_list = ', '.join(sorted(ALLOWED_ROOT_MODULES))
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if not _check_module_allowed(alias.name):
                    raise ValueError(
                        f"Importing module '{alias.name}' is not allowed. Only safe data science and vizkit/helpers libraries ({allowed_list}) are permitted."
                    )
        elif isinstance(node, ast.ImportFrom):
            if node.level != 0:
                raise ValueError("Relative imports are not permitted.")
            if node.module == 'src':
                for alias in node.names:
                    if alias.name == '*':
                        raise ValueError("Wildcard imports ('from ... import *') are not permitted.")
                    if alias.name != 'vizkit':
                        raise ValueError(
                            f"Importing module 'src.{alias.name}' is not allowed. Only safe data science and vizkit/helpers libraries ({allowed_list}) are permitted."
                        )
            else:
                if not node.module or not _check_module_allowed(node.module):
                    raise ValueError(
                        f"Importing from module '{node.module}' is not allowed. Only safe data science and vizkit/helpers libraries ({allowed_list}) are permitted."
                    )
                for alias in node.names:
                    if alias.name == '*':
                        raise ValueError("Wildcard imports ('from ... import *') are not permitted.")

        if isinstance(node, ast.Call):
            name = getattr(node.func, 'id', getattr(node.func, 'attr', ''))
            if name in FORBIDDEN_CALLS:
                raise ValueError(f"Forbidden call: '{name}()' is not permitted.")

        if isinstance(node, ast.Attribute):
            attr_name = node.attr
            if attr_name in FORBIDDEN_ATTRS or (attr_name.startswith('__') and attr_name.endswith('__')):
                raise ValueError(f"Access to private/dunder attribute '{attr_name}' is not permitted.")

    TimeoutTransformer().visit(tree)
    ast.fix_missing_locations(tree)
    return compile(tree, '<agent-code>', 'exec')


def _build_worker_env(tmp_dir: str) -> dict:
    """Return a minimal environment dictionary stripped of all host secrets such as LLM_API_KEY."""
    return {
        "MPLBACKEND": "Agg",
        "MPLCONFIGDIR": _SHARED_MPL_CACHE,
        "TMPDIR": tmp_dir,
        "OPENBLAS_NUM_THREADS": "1",
        "OMP_NUM_THREADS": "1",
        "PATH": "/usr/bin:/bin",
    }


def _json_safe_cell(val):
    if val is None:
        return None
    try:
        if pd.isna(val):
            return None
    except Exception:
        pass
    if isinstance(val, np.generic):
        try:
            val = val.item()
        except Exception:
            return str(val)
    if isinstance(val, float) and (math.isnan(val) or math.isinf(val)):
        return None
    if isinstance(val, (str, int, float, bool)):
        return val
    if hasattr(val, 'isoformat'):
        try:
            return val.isoformat()
        except Exception:
            pass
    return str(val)


def _serialize_df(df: pd.DataFrame) -> dict:
    """Serialize DataFrame losslessly for subprocess IPC, falling back safely for duplicate columns."""
    if df is None or (len(df) == 0 and len(df.columns) == 0):
        return {"format": "empty"}
    if not df.columns.has_duplicates and df.index.is_unique:
        try:
            return {"format": "table", "table_json": df.to_json(orient="table", date_format="iso")}
        except Exception:
            pass
    rows = [[_json_safe_cell(v) for v in row] for row in df.itertuples(index=False, name=None)]
    return {
        "format": "columns_rows",
        "columns": [str(c) for c in df.columns],
        "rows": rows,
    }


def _deserialize_df(spec: dict) -> pd.DataFrame:
    fmt = (spec or {}).get("format", "empty")
    if fmt == "table":
        return pd.read_json(io.StringIO(spec["table_json"]), orient="table")
    if fmt == "columns_rows":
        return pd.DataFrame(spec.get("rows", []), columns=spec.get("columns", []))
    return pd.DataFrame()


def execute_python_code(
    df: pd.DataFrame,
    code: str,
    sql_query: str = None,
    timeout_sec: float = 15.0,
    acquire_timeout_sec: float = 15.0,
) -> dict:
    """Execute sandboxed Python code in an isolated -I subprocess with scrubbed env and resource limits."""
    try:
        _validate_and_compile(code, timeout_seconds=timeout_sec)
    except ValueError as e:
        return {"output": f"Execution error: {str(e)}", "images": []}

    payload = {
        "code": code,
        "timeout_sec": float(timeout_sec),
        "df": _serialize_df(df),
    }
    payload_bytes = json.dumps(payload).encode("utf-8")

    acquired = _SANDBOX_SEMAPHORE.acquire(timeout=acquire_timeout_sec)
    if not acquired:
        return {
            "output": "Execution error: Sandbox worker pool is busy; please retry shortly.",
            "images": [],
            "busy": True,
        }
    try:
        with tempfile.TemporaryDirectory(prefix="dataviz_sandbox_") as tmp_dir:
            result_path = os.path.join(tmp_dir, "result.json")
            proc = subprocess.Popen(
                [sys.executable, "-I", os.path.abspath(__file__), result_path],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                cwd=tmp_dir,
                env=_build_worker_env(tmp_dir),
                start_new_session=True,
            )
            try:
                _, stderr_bytes = proc.communicate(input=payload_bytes, timeout=timeout_sec)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
                except Exception:
                    proc.kill()
                try:
                    proc.communicate(timeout=2)
                except Exception:
                    pass
                secs = int(timeout_sec) if float(timeout_sec).is_integer() else timeout_sec
                return {"output": f"Execution error: Code execution exceeded time limit ({secs} seconds).", "images": []}

            if os.path.exists(result_path):
                try:
                    with open(result_path, "r", encoding="utf-8") as f:
                        res = json.load(f)
                    if isinstance(res, dict) and "output" in res and "images" in res:
                        return {
                            "output": str(res["output"])[:_MAX_OUTPUT_CHARS],
                            "images": list(res["images"]),
                        }
                except Exception as exc:
                    return {
                        "output": f"Execution error: Failed to parse sandbox result.json ({exc}).",
                        "images": [],
                    }

            stderr_text = (stderr_bytes or b"").decode("utf-8", errors="replace").strip()
            detail = f" ({stderr_text[-800:]})" if stderr_text else ""
            return {"output": f"Execution error: Sandbox worker exited with code {proc.returncode}{detail}", "images": []}
    finally:
        _SANDBOX_SEMAPHORE.release()


def _apply_worker_rlimits(timeout_sec: float):
    """Apply POSIX CPU, file size, and fd limits inside the worker process."""
    try:
        import resource
    except ImportError:
        return

    cpu_limit = max(int(math.ceil(timeout_sec)) + 2, 10)
    targets = [
        (resource.RLIMIT_CPU, cpu_limit, cpu_limit + 2),
        (resource.RLIMIT_FSIZE, 32 * 1024 * 1024, 32 * 1024 * 1024),
        (resource.RLIMIT_NOFILE, 1024, 1024),
    ]
    mem_mb_env = os.getenv("SANDBOX_MAX_MEMORY_MB", "").strip()
    if mem_mb_env or sys.platform.startswith("linux"):
        try:
            mem_mb = int(mem_mb_env) if mem_mb_env else 1024
            mem_bytes = max(256, mem_mb) * 1024 * 1024
            targets.append((resource.RLIMIT_AS, mem_bytes, mem_bytes))
        except ValueError:
            pass
    for limit_const, soft_val, hard_val in targets:
        try:
            cur_soft, cur_hard = resource.getrlimit(limit_const)
            new_hard = cur_hard if (cur_hard != resource.RLIM_INFINITY and hard_val > cur_hard) else hard_val
            new_soft = min(soft_val, new_hard) if new_hard != resource.RLIM_INFINITY else soft_val
            resource.setrlimit(limit_const, (new_soft, new_hard))
        except (ValueError, OSError):
            pass


def _bootstrap_worker_vizkit():
    """Import src.vizkit once relative to this file, then isolate sys.path and sys.modules."""
    src_dir = os.path.dirname(os.path.abspath(__file__))
    repo_root = os.path.dirname(src_dir)

    sys.path.insert(0, repo_root)
    import src.vizkit as _vk_mod
    import src.vizkit.theme as _vk_theme
    import src.vizkit.layouts as _vk_layouts
    import src.vizkit.linter as _vk_linter

    sys.path = [p for p in sys.path if os.path.abspath(p) not in (os.path.abspath(repo_root), os.path.abspath(src_dir))]

    for mod_name in ("main", "agent", "tools", "sandbox", "agent_skills",
                     "src.main", "src.agent", "src.tools", "src.sandbox", "src.agent_skills"):
        sys.modules.pop(mod_name, None)

    sterile_src = types.ModuleType("src")
    sterile_src.__path__ = []
    sterile_src.vizkit = _vk_mod
    sys.modules["src"] = sterile_src
    sys.modules["vizkit"] = _vk_mod
    sys.modules["vizkit.theme"] = _vk_theme
    sys.modules["vizkit.layouts"] = _vk_layouts
    sys.modules["vizkit.linter"] = _vk_linter

    helpers_mod = types.ModuleType("helpers")
    helpers_mod.__doc__ = "Visualization helper functions and visual tokens."
    helpers_mod.VK_apply_clean_layout = helpers_mod.apply_clean_layout = _vk_mod.apply_clean_layout
    helpers_mod.VK_apply_narrative_layout = helpers_mod.apply_narrative_layout = _vk_mod.apply_narrative_layout
    helpers_mod.VK_direct_label_last = helpers_mod.direct_label_last = _vk_mod.direct_label_last
    helpers_mod.VK_label_bars = helpers_mod.label_bars = _vk_mod.label_bars
    helpers_mod.VK_palette = helpers_mod.palette = _vk_mod.palette
    helpers_mod.VK_ACCENT = helpers_mod.HIGHLIGHT_COLOR = _vk_mod.HIGHLIGHT_COLOR
    helpers_mod.VK_PRIMARY = helpers_mod.SINGLE_SERIES_COLOR = _vk_mod.SINGLE_SERIES_COLOR
    helpers_mod.VK_GRAY = helpers_mod.BASE_GRAY = _vk_mod.BASE_GRAY
    helpers_mod.VK_TOKENS = helpers_mod.TOKENS = _vk_mod.TOKENS
    helpers_mod.VK_CATEGORICAL = helpers_mod.CATEGORICAL = _vk_mod.CATEGORICAL
    helpers_mod.inspect = _vk_mod.inspect
    sys.modules["helpers"] = helpers_mod
    return _vk_mod


def _run_worker(result_path: str):
    payload = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    code = payload.get("code", "")
    timeout_sec = float(payload.get("timeout_sec", 10.0))
    _apply_worker_rlimits(timeout_sec)

    vk_mod = _bootstrap_worker_vizkit()

    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    try:
        import seaborn as sns
    except ImportError:
        sns = None

    df = _deserialize_df(payload.get("df"))
    stdout_buf = io.StringIO()
    old_stdout, old_stderr = sys.stdout, sys.stderr
    sys.stdout = sys.stderr = stdout_buf
    images = []
    plt.close('all')

    deadline = time.time() + timeout_sec

    def check_timeout():
        if time.time() > deadline:
            secs = int(timeout_sec) if timeout_sec.is_integer() else timeout_sec
            raise TimeoutError(f"Code execution exceeded time limit ({secs} seconds).")

    exec_globals = {
        '__builtins__': SAFE_BUILTINS,
        '__check_timeout__': check_timeout,
        'pd': pd,
        'np': np,
        'plt': plt,
        'sns': sns,
        'df': df,
        'VK_TOKENS': vk_mod.TOKENS,
        'VK_CATEGORICAL': vk_mod.CATEGORICAL,
        'VK_ACCENT': vk_mod.HIGHLIGHT_COLOR,
        'VK_PRIMARY': vk_mod.SINGLE_SERIES_COLOR,
        'VK_GRAY': vk_mod.BASE_GRAY,
        'VK_palette': vk_mod.palette,
        'VK_apply_clean_layout': vk_mod.apply_clean_layout,
        'VK_apply_narrative_layout': vk_mod.apply_narrative_layout,
        'VK_direct_label_last': vk_mod.direct_label_last,
        'VK_label_bars': vk_mod.label_bars,
    }

    try:
        compiled_code = _validate_and_compile(code, timeout_seconds=timeout_sec)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            exec(compiled_code, exec_globals)

        lint_notes = []
        for fig_num in plt.get_fignums():
            fig = plt.figure(fig_num)
            for ax in fig.axes:
                lint_notes.extend(vk_mod.inspect(ax))

        for fig_num in plt.get_fignums():
            fig = plt.figure(fig_num)
            img_buf = io.BytesIO()
            fig.savefig(img_buf, format='png', bbox_inches='tight', dpi=120)
            img_buf.seek(0)
            b64 = base64.b64encode(img_buf.read()).decode('utf-8')
            images.append(f"data:image/png;base64,{b64}")
        plt.close('all')

        captured = stdout_buf.getvalue()
        output_msg = captured.strip() if captured else ""
        if lint_notes:
            seen = list(dict.fromkeys(lint_notes))
            output_msg = (output_msg + "\n" if output_msg else "") + "\n".join(seen)
        if images:
            output_msg = (
                f"Generated {len(images)} plot(s) successfully.\nOutput:\n{output_msg}"
                if output_msg else f"Generated {len(images)} plot(s) successfully."
            )
        elif not output_msg:
            output_msg = "Code executed successfully with no output."
        result = {"output": output_msg, "images": images}
    except Exception as e:
        plt.close('all')
        captured = stdout_buf.getvalue()
        err_msg = f"Execution error: {str(e)}"
        if captured:
            err_msg = f"{captured.strip()}\n{err_msg}"
        result = {"output": err_msg, "images": []}
    finally:
        sys.stdout = old_stdout
        sys.stderr = old_stderr

    with open(result_path, "w", encoding="utf-8") as f:
        json.dump(result, f)


if __name__ == "__main__":
    _run_worker(sys.argv[1])
