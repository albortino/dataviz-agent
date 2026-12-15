"""Minimal schema, SQL safety, and OpenAI client-tool registry."""

import re
import pandas as pd


def get_dataframe_schema(df: pd.DataFrame) -> str:
    """Extracts schema for the LLM."""
    schema = {
        "columns": list(df.columns),
        "dtypes": {k: str(v) for k, v in df.dtypes.items()},
        "shape": df.shape,
        "sample": df.head(3).to_dict(orient='records')
    }
    return str(schema)


def sanitize_sql_division(expr: str) -> str:
    """Wraps / <term> with / NULLIF(<term>, 0) in SQL expressions, avoiding strings and existing NULLIF."""
    if not expr or not isinstance(expr, str):
        return expr
    result = []
    i = 0
    n = len(expr)
    while i < n:
        if expr[i] == "'":
            next_q = expr.find("'", i + 1)
            if next_q == -1:
                result.append(expr[i:])
                break
            result.append(expr[i:next_q + 1])
            i = next_q + 1
            continue
        if expr[i] == '/':
            j = i + 1
            while j < n and expr[j].isspace():
                j += 1
            if j + 6 <= n and expr[j:j + 6].upper() == 'NULLIF':
                result.append('/')
                i += 1
                continue
            if j < n and expr[j] == '(':
                depth = 0
                k = j
                while k < n:
                    if expr[k] == '(':
                        depth += 1
                    elif expr[k] == ')':
                        depth -= 1
                        if depth == 0:
                            break
                    k += 1
                if depth == 0 and k < n:
                    term = expr[j:k + 1]
                    result.append(f"/ NULLIF({term}, 0)")
                    i = k + 1
                    continue
            m = re.match(r'^[a-zA-Z_0-9."]+', expr[j:])
            if m:
                term = m.group(0)
                result.append(f"/ NULLIF({term}, 0)")
                i = j + len(term)
                continue
        result.append(expr[i])
        i += 1
    return "".join(result)


CLIENT_DELEGATED_TOOLS = frozenset({
    "execute_sql",
    "propose_column",
    "generate_python_chart",
    "execute_python_code",
    "audit_dataset",
    "summarize_dataset",
    "get_info",
    "list_columns",
    "calculate_mean",
    "calculate_sum",
    "get_statistics",
    "get_unique_values",
    "calculate_correlation",
    "get_group_summary",
})

OPENAI_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "execute_sql",
            "description": "Executes a SQL query on the full 100% dataset table 'dataset' in DuckDB. Supports all standard SQL: SELECT, WHERE, GROUP BY, ORDER BY, LIMIT, joins, and aggregates (SUM, AVG, MIN, MAX, COUNT, MEDIAN, STDDEV, QUANTILE_CONT). Always use this for aggregations, metrics, and exact calculations.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "SQL query to execute against table 'dataset'."
                    }
                },
                "required": ["query"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "propose_column",
            "description": "Propose adding a calculated or derived column to the active dataset using a safe SQL expression. Automatically validates arithmetic expressions and presents an interactive preview confirmation card for the user. Use this whenever the user asks to add, calculate, or derive a new column or metric.",
            "parameters": {
                "type": "object",
                "properties": {
                    "column_name": {
                        "type": "string",
                        "description": "The proposed target column name (e.g. 'profit_margin', 'tenure_years')."
                    },
                    "sql_expression": {
                        "type": "string",
                        "description": "DuckDB SQL expression to calculate the column values (e.g. '((revenue - cost) / NULLIF(revenue, 0)) * 100')."
                    },
                    "description": {
                        "type": "string",
                        "description": "Brief explanation of what the column calculates."
                    }
                },
                "required": ["column_name", "sql_expression"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "generate_python_chart",
            "description": "Generates a publication-quality Seaborn/Matplotlib chart with takeaway titles and clean styling by executing an analytical SQL query against DuckDB-Wasm first, then plotting the projected data in Python.",
            "parameters": {
                "type": "object",
                "properties": {
                    "sql_query": {
                        "type": "string",
                        "description": "DuckDB SQL query targeting table 'dataset' to aggregate or project the exact columns and rows required for plotting."
                    },
                    "python_code": {
                        "type": "string",
                        "description": "Python plotting code using seaborn (sns) and matplotlib.pyplot (plt) targeting ax, with pre-loaded VK_* layout helpers. Plotted data is available in DataFrame 'df'."
                    }
                },
                "required": ["sql_query", "python_code"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "list_columns",
            "description": "Lists all column names in the dataset.",
            "parameters": {
                "type": "object",
                "properties": {},
                "required": []
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "get_info",
            "description": "Returns dataset shape, columns, and data types.",
            "parameters": {
                "type": "object",
                "properties": {},
                "required": []
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "summarize_dataset",
            "description": "Returns a comprehensive dataset summary including shape, dtypes, null counts, statistical describe() for numbers, top categories, and head sample preview.",
            "parameters": {
                "type": "object",
                "properties": {},
                "required": []
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "audit_dataset",
            "description": "Pandas-only health check: missingness, skew, cardinality, id-like columns. Call first on vague EDA prompts.",
            "parameters": {
                "type": "object",
                "properties": {},
                "required": []
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "calculate_mean",
            "description": "Calculates the mean (average) of one or multiple numeric columns.",
            "parameters": {
                "type": "object",
                "properties": {
                    "column": {"type": "string", "description": "Single column name."},
                    "columns": {"type": "array", "items": {"type": "string"}, "description": "List of column names."}
                },
                "required": []
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "calculate_sum",
            "description": "Calculates the sum of one or multiple numeric columns.",
            "parameters": {
                "type": "object",
                "properties": {
                    "column": {"type": "string", "description": "Single column name."},
                    "columns": {"type": "array", "items": {"type": "string"}, "description": "List of column names."}
                },
                "required": []
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "get_unique_values",
            "description": "Gets unique values for one, multiple, or all categorical columns in a single call.",
            "parameters": {
                "type": "object",
                "properties": {
                    "column": {"type": "string", "description": "Single column name."},
                    "columns": {"type": "array", "items": {"type": "string"}, "description": "List of column names (e.g. ['department', 'region', 'project'])."}
                },
                "required": []
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "get_statistics",
            "description": "Returns summary descriptive statistics (count, mean, std, min, max, quantiles) for one, multiple, or all numeric columns in a single call.",
            "parameters": {
                "type": "object",
                "properties": {
                    "column": {"type": "string", "description": "Single column name."},
                    "columns": {"type": "array", "items": {"type": "string"}, "description": "List of column names (e.g. ['budget_k', 'headcount'])."}
                },
                "required": []
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "get_group_summary",
            "description": "Groups the dataset by one column and aggregates one or multiple columns using mean, sum, count, median, min, or max in a single call.",
            "parameters": {
                "type": "object",
                "properties": {
                    "group_col": {"type": "string", "description": "Column to group by."},
                    "agg_col": {"type": "string", "description": "Single column to aggregate."},
                    "agg_cols": {"type": "array", "items": {"type": "string"}, "description": "List of columns to aggregate (e.g. ['budget_k', 'headcount'])."},
                    "agg_func": {"type": "string", "enum": ["mean", "sum", "count", "median", "min", "max"], "description": "Aggregation function (default 'mean')."}
                },
                "required": ["group_col"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "calculate_correlation",
            "description": "Calculates Pearson correlation between two numeric columns.",
            "parameters": {
                "type": "object",
                "properties": {
                    "col_a": {"type": "string", "description": "First numeric column."},
                    "col_b": {"type": "string", "description": "Second numeric column."}
                },
                "required": ["col_a", "col_b"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "execute_python_code",
            "description": "Executes sandboxed Python code for machine learning (e.g. scikit-learn models like KNeighborsClassifier, RandomForest, LogisticRegression), statistical modeling (statsmodels), data science calculations, or general algorithms. If modeling or analyzing dataset columns, supply `sql_query` to project data into DataFrame 'df'. If running standalone scripts or calculations without dataset data, omit `sql_query`.",
            "parameters": {
                "type": "object",
                "properties": {
                    "code": {
                        "type": "string",
                        "description": "Python code to execute. Can import pandas, numpy, scipy, sklearn, statsmodels, math, datetime, collections, etc. DataFrame 'df' contains the projected dataset rows (if sql_query was specified). Print results via print() to output findings."
                    },
                    "sql_query": {
                        "type": "string",
                        "description": "Optional SQL query against DuckDB table 'dataset' to project rows into DataFrame 'df'. Required when modeling or analyzing data."
                    }
                },
                "required": ["code"]
            }
        }
    }
]
