/**
 * Browser-Direct ReAct Agent Module
 * Executes LLM queries directly from the browser (bypassing backend server).
 * Enables VPN-restricted private Azure OpenAI, OpenAI-compatible, and Anthropic endpoints to communicate with DuckDB-Wasm.
 */

import { quoteIdent, formatTableIdent } from './duckdb-engine.js';
import { LlmAuthError, extractCodeFence } from './studio-utils.js';

/**
 * Checks if a given URL points to Azure OpenAI
 */
export function isAzureEndpoint(url) {
    if (!url) return false;
    return url.includes('openai.azure.com') || url.includes('azure.com');
}

/**
 * Checks if a given URL points to Anthropic Messages API
 */
export function isAnthropicEndpoint(url) {
    if (!url) return false;
    return String(url).toLowerCase().includes('anthropic.com');
}

/**
 * Normalizes Azure OpenAI endpoint URL to root resource domain
 */
export function cleanAzureEndpoint(url) {
    let clean = (url || '').trim();
    if (!clean.startsWith('http://') && !clean.startsWith('https://')) {
        clean = `https://${clean}`;
    }
    return clean.replace(/\/+$/, '').replace(/\/openai(\/.*)?$/, '');
}

/**
 * Resolves standard OpenAI / DeepSeek / OpenAI-compatible completion endpoint
 */
export function resolveOpenAIEndpoint(url) {
    let clean = (url || '').trim();
    if (!clean.startsWith('http://') && !clean.startsWith('https://')) {
        clean = `https://${clean}`;
    }
    clean = clean.replace(/\/+$/, '');
    if (clean.endsWith('/chat/completions')) return clean;
    if (clean.endsWith('/v1')) return `${clean}/chat/completions`;
    if (clean.includes('api.deepseek.com') || clean.includes('/v1beta/openai')) return `${clean}/chat/completions`;
    return `${clean}/v1/chat/completions`;
}

/**
 * Resolves Anthropic /v1/messages endpoint
 */
export function resolveAnthropicEndpoint(url) {
    let clean = (url || '').trim() || 'https://api.anthropic.com';
    if (!clean.startsWith('http://') && !clean.startsWith('https://')) {
        clean = `https://${clean}`;
    }
    clean = clean.replace(/\/+$/, '');
    if (clean.endsWith('/messages')) return clean;
    if (clean.endsWith('/v1')) return `${clean}/messages`;
    return `${clean}/v1/messages`;
}

function buildProviderRequestConfig({ apiKey, baseUrl, model, apiVersion }) {
    const key = (apiKey || '').trim();
    const url = (baseUrl || '').trim();
    const mdl = (model || '').trim() || 'gpt-4o';

    if (isAzureEndpoint(url)) {
        const endpoint = cleanAzureEndpoint(url);
        const ver = (apiVersion || '').trim() || '2024-10-21';
        return {
            provider: 'azure',
            model: mdl,
            url: `${endpoint}/openai/deployments/${encodeURIComponent(mdl)}/chat/completions?api-version=${encodeURIComponent(ver)}`,
            headers: {
                'Content-Type': 'application/json',
                'api-key': key
            }
        };
    }

    if (isAnthropicEndpoint(url)) {
        const headers = {
            'Content-Type': 'application/json',
            'anthropic-version': '2023-06-01',
            'anthropic-dangerous-direct-browser-access': 'true'
        };
        if (key) headers['x-api-key'] = key;
        return {
            provider: 'anthropic',
            model: mdl,
            url: resolveAnthropicEndpoint(url),
            headers
        };
    }

    const headers = { 'Content-Type': 'application/json' };
    if (key) headers['Authorization'] = `Bearer ${key}`;
    return {
        provider: 'openai',
        model: mdl,
        url: resolveOpenAIEndpoint(url),
        headers
    };
}

/**
 * Validates direct LLM credentials from the browser.
 * Useful for VPN endpoints that the backend cannot reach.
 */
export async function validateBrowserDirectConnection({ apiKey, baseUrl, model, apiVersion, timeout = 6000 }) {
    const key = (apiKey || '').trim();
    const url = (baseUrl || '').trim();
    const mdl = (model || '').trim() || 'gpt-4o';
    const isLocal = url.includes('localhost') || url.includes('127.0.0.1');

    if (!key && !isLocal) {
        return {
            valid: false,
            error: 'No API Key configured. Please enter your API key in Settings.',
            model: mdl
        };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);

    try {
        const cfg = buildProviderRequestConfig({ apiKey: key, baseUrl: url, model: mdl, apiVersion });
        const payload = cfg.provider === 'azure'
            ? { messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 }
            : { model: cfg.model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 };

        const resp = await fetch(cfg.url, {
            method: 'POST',
            headers: cfg.headers,
            body: JSON.stringify(payload),
            signal: controller.signal
        });
        clearTimeout(timer);

        if (resp.status >= 200 && resp.status < 300) {
            return { valid: true, model: mdl, provider_url: url };
        } else if (resp.status === 401) {
            return { valid: false, error: 'Unauthorized (401). Invalid API Key.', model: mdl };
        } else if (resp.status === 403) {
            return { valid: false, error: 'Forbidden (403). Check access permissions or VNet.', model: mdl };
        } else if (resp.status === 404) {
            return { valid: false, error: `Deployment '${mdl}' not found (404).`, model: mdl };
        } else {
            if (resp.status === 400) {
                const errData = await resp.json().catch(() => ({}));
                const errText = String(errData?.error?.message || errData?.detail || '').toLowerCase();
                if (errText.includes('max_tokens') || errText.includes('max_completion_tokens')) {
                    return { valid: true, model: mdl, provider_url: url };
                }
                return { valid: false, error: errData?.error?.message || errData?.detail || 'Bad request (400).', model: mdl };
            }
            return { valid: false, error: `Provider error (${resp.status})`, model: mdl };
        }
    } catch (e) {
        clearTimeout(timer);
        if (e.name === 'AbortError') {
            return { valid: false, error: `Timeout after ${Math.round(timeout / 1000)}s`, model: mdl, timeout: true };
        }
        return {
            valid: false,
            error: e.message || 'Direct connection failed.',
            model: mdl
        };
    }
}

/**
 * OpenAI Tool definitions for in-browser execution with DuckDB-Wasm
 */
export const BROWSER_TOOLS = [
    {
        type: 'function',
        function: {
            name: 'execute_sql',
            description: "Executes a SQL query on the full dataset table 'dataset' in DuckDB. Supports standard SQL: SELECT, WHERE, GROUP BY, ORDER BY, LIMIT, and aggregates (SUM, AVG, MIN, MAX, COUNT, MEDIAN). Always use this for aggregations, metrics, and exact calculations.",
            parameters: {
                type: 'object',
                properties: {
                    query: { type: 'string', description: "SQL query to execute against table 'dataset'." }
                },
                required: ['query']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'propose_column',
            description: "Propose adding a calculated or derived column to the active dataset using a safe SQL expression. Automatically validates arithmetic expressions and presents an interactive preview confirmation card for the user. Use this whenever the user asks to add, calculate, or derive a new column or metric.",
            parameters: {
                type: 'object',
                properties: {
                    column_name: { type: 'string', description: "The proposed target column name (e.g. 'profit_margin', 'tenure_years')." },
                    sql_expression: { type: 'string', description: "DuckDB SQL expression to calculate the column values (e.g. '((revenue - cost) / NULLIF(revenue, 0)) * 100')." },
                    description: { type: 'string', description: "Brief explanation of what the column calculates." }
                },
                required: ['column_name', 'sql_expression']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'list_columns',
            description: 'Lists all column names in the dataset.',
            parameters: { type: 'object', properties: {} }
        }
    },
    {
        type: 'function',
        function: {
            name: 'get_info',
            description: 'Returns dataset row count, columns, and data types.',
            parameters: { type: 'object', properties: {} }
        }
    },
    {
        type: 'function',
        function: {
            name: 'summarize_dataset',
            description: 'Returns comprehensive dataset summary including shape, dtypes, null counts, numeric statistics, and head sample preview.',
            parameters: { type: 'object', properties: {} }
        }
    },
    {
        type: 'function',
        function: {
            name: 'audit_dataset',
            description: 'Health check of the dataset: missingness, skew, cardinality, and ID-like columns.',
            parameters: { type: 'object', properties: {} }
        }
    },
    {
        type: 'function',
        function: {
            name: 'get_statistics',
            description: 'Returns summary descriptive statistics for one, multiple, or all numeric columns.',
            parameters: {
                type: 'object',
                properties: {
                    column: { type: 'string', description: 'Single column name.' },
                    columns: { type: 'array', items: { type: 'string' }, description: 'List of column names.' }
                }
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'calculate_correlation',
            description: 'Calculates Pearson correlation between two numeric columns.',
            parameters: {
                type: 'object',
                properties: {
                    col_a: { type: 'string', description: 'First numeric column.' },
                    col_b: { type: 'string', description: 'Second numeric column.' }
                },
                required: ['col_a', 'col_b']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'calculate_sum',
            description: 'Calculates the sum of a numeric column.',
            parameters: {
                type: 'object',
                properties: {
                    column: { type: 'string', description: 'Column name.' }
                }
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'calculate_mean',
            description: 'Calculates the average/mean of a numeric column.',
            parameters: {
                type: 'object',
                properties: {
                    column: { type: 'string', description: 'Column name.' }
                }
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'get_unique_values',
            description: 'Gets unique distinct values for a categorical column.',
            parameters: {
                type: 'object',
                properties: {
                    column: { type: 'string', description: 'Column name.' }
                }
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'get_group_summary',
            description: 'Groups dataset by one column and aggregates another column (mean, sum, count, min, max).',
            parameters: {
                type: 'object',
                properties: {
                    group_col: { type: 'string', description: 'Column to group by.' },
                    agg_col: { type: 'string', description: 'Column to aggregate.' },
                    agg_func: { type: 'string', enum: ['mean', 'sum', 'count', 'min', 'max'], description: 'Aggregation function.' }
                },
                required: ['group_col', 'agg_col']
            }
        }
    }
];

export const CANVAS_EXPLORE_TOOLS = [
    {
        type: 'function',
        function: {
            name: 'create_canvas_text_card',
            description: 'Creates a simplified regular text note card on the Canvas prefixed with AGENT. Use for assumptions, key takeaways, hypotheses, or questions.',
            parameters: {
                type: 'object',
                properties: {
                    content: {
                        type: 'string',
                        description: 'Concise markdown note content. Will automatically start with "AGENT:" if not already prefixed.'
                    }
                },
                required: ['content']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'create_canvas_vega_card',
            description: 'Creates a standard Vega-Lite chart card on the Canvas with an AGENT-prefixed title.',
            parameters: {
                type: 'object',
                properties: {
                    title: {
                        type: 'string',
                        description: 'Concise chart title. Will automatically start with "AGENT:" if not already prefixed.'
                    },
                    vega_spec: {
                        type: 'object',
                        description: 'Valid Vega-Lite v5 specification object with mark and encoding using exact schema column names. Omit data.values to bind the active dataset or include small aggregated data.values from SQL.'
                    }
                },
                required: ['title', 'vega_spec']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'update_canvas_text_card',
            description: 'Updates an existing AGENT-prefixed text note on the Canvas as beliefs evolve. Never overwrites manual user edits (appends safely if the user edited the card).',
            parameters: {
                type: 'object',
                properties: {
                    card_id: {
                        type: 'string',
                        description: 'The id of an existing AGENT text card from Canvas Working Memory.'
                    },
                    content: {
                        type: 'string',
                        description: 'Updated or appended markdown content.'
                    },
                    mode: {
                        type: 'string',
                        enum: ['replace', 'append'],
                        description: 'Use "replace" for unedited AGENT cards, or "append" to add a new note section below existing text.'
                    }
                },
                required: ['card_id', 'content']
            }
        }
    }
];

export function getActiveBrowserTools(activeSkills = ['dataviz', 'data-audit']) {
    const hasAudit = activeSkills.includes('data-audit');
    const hasExplore = activeSkills.includes('auto-explore') || activeSkills.includes('guided-explore');
    const base = hasAudit
        ? BROWSER_TOOLS
        : BROWSER_TOOLS.filter(t => t.function.name !== 'audit_dataset');
    return hasExplore ? [...base, ...CANVAS_EXPLORE_TOOLS] : base;
}

const ALLOWED_AGG_FUNCS = new Set(['AVG', 'SUM', 'COUNT', 'MIN', 'MAX', 'MEDIAN']);

/**
 * Dispatches tool execution to the browser's DuckDB-Wasm engine
 */
export async function executeBrowserTool(callName, callArgs, duckdbEngine) {
    if (!duckdbEngine || !duckdbEngine.isReady()) {
        return 'Error: DuckDB engine is not initialized or ready.';
    }
    const args = callArgs || {};

    switch (callName) {
        case 'execute_sql': {
            const query = String(args.query || args.sql || '').trim();
            // Strip leading SQL comments before enforcing read-only statement allowlist.
            const stripped = query
                .replace(/\/\*[\s\S]*?\*\//g, ' ')
                .replace(/--[^\n]*/g, ' ')
                .trim();
            const firstWord = (stripped.split(/\s+/)[0] || '').toUpperCase();
            const allowedRead = new Set(['SELECT', 'WITH', 'DESCRIBE', 'SHOW', 'PRAGMA', 'EXPLAIN']);
            if (!allowedRead.has(firstWord)) {
                return `Error: execute_sql only permits read-only queries (${Array.from(allowedRead).join(', ')}).`;
            }
            const withoutStrings = stripped.replace(/'(?:''|[^'])*'/g, '');
            const trimmedSemi = withoutStrings.replace(/;\s*$/, '');
            if (trimmedSemi.includes(';')) {
                return 'Error: Multiple SQL statements are not permitted in execute_sql.';
            }
            return await duckdbEngine.executeSQL(query);
        }
        case 'propose_column': {
            const colName = args.column_name || args.column || args.name || '';
            const expr = args.sql_expression || args.expression || args.expr || args.sql || '';
            if (!colName || !expr) {
                return JSON.stringify({ valid: false, error: 'Both column_name and sql_expression are required.' });
            }
            if (duckdbEngine && typeof duckdbEngine.dryRunExpression === 'function') {
                const dryRun = await duckdbEngine.dryRunExpression(colName, expr);
                return JSON.stringify(dryRun);
            }
            return JSON.stringify({ valid: false, error: 'DuckDB engine not ready.' });
        }
        case 'audit_dataset': {
            return await duckdbEngine.auditDataset();
        }
        case 'summarize_dataset': {
            return await duckdbEngine.summarizeDataset();
        }
        case 'get_statistics': {
            const cols = args.columns || (args.column ? [args.column] : null);
            const stats = await duckdbEngine.getStatistics(cols);
            return JSON.stringify(stats, null, 2);
        }
        case 'calculate_correlation': {
            const corr = await duckdbEngine.calculateCorrelation(args.col_a, args.col_b);
            return JSON.stringify(corr, null, 2);
        }
        case 'get_unique_values': {
            const col = args.column || (args.columns && args.columns[0]);
            if (!col) return 'Error: column not specified';
            const qCol = quoteIdent(col);
            const tbl = formatTableIdent(duckdbEngine.tableName || 'dataset');
            const limit = Math.max(1, Math.min(500, Number(args.limit) || 100));
            const rows = await duckdbEngine.queryRows(`SELECT ${qCol} AS val, COUNT(*) AS cnt FROM ${tbl} WHERE ${qCol} IS NOT NULL GROUP BY 1 ORDER BY cnt DESC LIMIT ${limit};`);
            const countRows = await duckdbEngine.queryRows(`SELECT COUNT(DISTINCT ${qCol}) AS total_distinct FROM ${tbl} WHERE ${qCol} IS NOT NULL;`);
            const totalDistinct = Number(countRows[0]?.total_distinct || rows.length);
            const vals = rows.map(r => r.val ?? r[col]);
            if (totalDistinct > vals.length) {
                return JSON.stringify(vals, null, 2) + `\n[Showing top ${vals.length} of ${totalDistinct} distinct values by frequency]`;
            }
            return JSON.stringify(vals, null, 2);
        }
        case 'calculate_sum': {
            const col = args.column || (args.columns && args.columns[0]);
            if (!col) return 'Error: column not specified';
            const rows = await duckdbEngine.queryRows(`SELECT SUM(${quoteIdent(col)}) AS total FROM ${formatTableIdent(duckdbEngine.tableName || 'dataset')};`);
            return JSON.stringify(rows[0] || {}, null, 2);
        }
        case 'calculate_mean': {
            const col = args.column || (args.columns && args.columns[0]);
            if (!col) return 'Error: column not specified';
            const rows = await duckdbEngine.queryRows(`SELECT AVG(${quoteIdent(col)}) AS mean FROM ${formatTableIdent(duckdbEngine.tableName || 'dataset')};`);
            return JSON.stringify(rows[0] || {}, null, 2);
        }
        case 'get_group_summary': {
            const grp = args.group_col || args.group;
            const aggCol = args.agg_col || args.column;
            if (!grp || !aggCol) return 'Error: group_col and agg_col must be specified';
            const rawFunc = String(args.agg_func || 'mean').trim().toUpperCase();
            const func = rawFunc === 'MEAN' ? 'AVG' : rawFunc;
            if (!ALLOWED_AGG_FUNCS.has(func)) {
                return `Error: unsupported agg_func '${args.agg_func}'. Allowed: ${Array.from(ALLOWED_AGG_FUNCS).join(', ')}`;
            }
            const qGrp = quoteIdent(grp);
            const tbl = formatTableIdent(duckdbEngine.tableName || 'dataset');
            const limit = Math.max(1, Math.min(500, Number(args.limit) || 50));
            const rows = await duckdbEngine.queryRows(`SELECT ${qGrp}, ${func}(${quoteIdent(aggCol)}) AS metric FROM ${tbl} GROUP BY ${qGrp} ORDER BY metric DESC NULLS LAST LIMIT ${limit};`);
            const countRows = await duckdbEngine.queryRows(`SELECT COUNT(DISTINCT ${qGrp}) AS total_groups FROM ${tbl};`);
            const totalGroups = Number(countRows[0]?.total_groups || rows.length);
            const text = JSON.stringify(rows, null, 2);
            return totalGroups > rows.length
                ? `${text}\n[Showing top ${rows.length} of ${totalGroups} groups]`
                : text;
        }
        case 'list_columns': {
            const schema = await duckdbEngine.getSchema();
            return JSON.stringify(schema.map(c => c.name));
        }
        case 'get_info': {
            const cnt = await duckdbEngine.getRowCount();
            const schema = await duckdbEngine.getSchema();
            return `Table: dataset (${cnt} rows, ${schema.length} columns)\n` + schema.map(c => `${c.name}: ${c.type}`).join('\n');
        }
        default:
            return `Error: Tool '${callName}' is not recognized in browser-direct mode.`;
    }
}

const REQUEST_TIMEOUT_MS = 45000;
const DUPLICATE_CALL_HINT = 'Already executed with identical arguments; synthesize findings or query a different slice.';

function stableStringify(val) {
    if (val === null || typeof val !== 'object') return JSON.stringify(val);
    if (Array.isArray(val)) return `[${val.map(stableStringify).join(',')}]`;
    const keys = Object.keys(val).sort();
    return `{${keys.map(k => `${JSON.stringify(k)}:${stableStringify(val[k])}`).join(',')}}`;
}

function createRequestAbortSignal(externalSignal, timeoutMs = REQUEST_TIMEOUT_MS) {
    const timeoutController = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        timeoutController.abort(new Error(`Request timeout after ${timeoutMs}ms`));
    }, timeoutMs);

    let signal = timeoutController.signal;
    let removeListeners = null;

    if (externalSignal) {
        if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function') {
            signal = AbortSignal.any([externalSignal, timeoutController.signal]);
        } else {
            const combined = new AbortController();
            const onExternal = () => combined.abort(externalSignal.reason);
            const onTimeout = () => combined.abort(timeoutController.signal.reason);
            if (externalSignal.aborted) {
                combined.abort(externalSignal.reason);
            } else {
                externalSignal.addEventListener('abort', onExternal, { once: true });
                timeoutController.signal.addEventListener('abort', onTimeout, { once: true });
                removeListeners = () => {
                    externalSignal.removeEventListener('abort', onExternal);
                    timeoutController.signal.removeEventListener('abort', onTimeout);
                };
            }
            signal = combined.signal;
        }
    }

    return {
        signal,
        didTimeout: () => timedOut,
        cleanup: () => {
            clearTimeout(timer);
            removeListeners?.();
        }
    };
}

function toAnthropicTools(openAiTools = []) {
    return openAiTools.map(t => ({
        name: t.function?.name,
        description: t.function?.description || '',
        input_schema: t.function?.parameters || { type: 'object', properties: {} }
    }));
}

function toAnthropicToolChoice(toolChoice) {
    if (toolChoice && typeof toolChoice === 'object' && toolChoice.function?.name) {
        return { type: 'tool', name: toolChoice.function.name };
    }
    return { type: 'auto' };
}

function toAnthropicMessages(openAiMessages = []) {
    const systemParts = [];
    const converted = [];
    let pendingToolResults = [];

    const pushMerged = (role, blocks) => {
        const clean = blocks.filter(Boolean);
        if (clean.length === 0) return;
        const last = converted[converted.length - 1];
        if (last && last.role === role) {
            const prev = Array.isArray(last.content)
                ? last.content
                : (last.content ? [{ type: 'text', text: String(last.content) }] : []);
            last.content = [...prev, ...clean];
        } else if (clean.length === 1 && clean[0].type === 'text') {
            converted.push({ role, content: clean[0].text });
        } else {
            converted.push({ role, content: clean });
        }
    };

    const flushToolResults = () => {
        if (pendingToolResults.length > 0) {
            pushMerged('user', pendingToolResults);
            pendingToolResults = [];
        }
    };

    for (const msg of openAiMessages) {
        if (!msg) continue;
        if (msg.role === 'system') {
            if (msg.content) systemParts.push(String(msg.content));
            continue;
        }
        if (msg.role === 'tool') {
            pendingToolResults.push({
                type: 'tool_result',
                tool_use_id: msg.tool_call_id,
                content: String(msg.content ?? '')
            });
            continue;
        }
        flushToolResults();

        if (msg.role === 'assistant' && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
            const blocks = [];
            if (msg.content) {
                blocks.push({ type: 'text', text: String(msg.content) });
            }
            for (const tc of msg.tool_calls) {
                let parsedInput = {};
                const rawArgs = tc.function?.arguments;
                if (rawArgs && typeof rawArgs === 'object') {
                    parsedInput = rawArgs;
                } else if (typeof rawArgs === 'string' && rawArgs.trim()) {
                    try { parsedInput = JSON.parse(rawArgs); } catch { parsedInput = {}; }
                }
                blocks.push({
                    type: 'tool_use',
                    id: tc.id,
                    name: tc.function?.name,
                    input: parsedInput
                });
            }
            pushMerged('assistant', blocks);
        } else {
            const text = String(msg.content ?? '').trim();
            if (text) {
                pushMerged(msg.role === 'assistant' ? 'assistant' : 'user', [{ type: 'text', text }]);
            }
        }
    }
    flushToolResults();
    while (converted.length > 0 && converted[0].role === 'assistant') {
        converted.shift();
    }

    return {
        system: systemParts.join('\n\n'),
        messages: converted
    };
}

function parseAnthropicResponse(data) {
    const blocks = Array.isArray(data?.content) ? data.content : [];
    const textParts = [];
    const toolCalls = [];

    for (const block of blocks) {
        if (!block) continue;
        if (block.type === 'text' && block.text) {
            textParts.push(block.text);
        } else if (block.type === 'tool_use') {
            toolCalls.push({
                id: block.id,
                type: 'function',
                function: {
                    name: block.name,
                    arguments: JSON.stringify(block.input ?? {})
                }
            });
        }
    }

    return {
        content: textParts.join(''),
        tool_calls: toolCalls
    };
}

async function fetchLlmJson({ url, headers, body, providerBaseUrl, abortSignal, timeoutMs = REQUEST_TIMEOUT_MS }) {
    const reqAbort = createRequestAbortSignal(abortSignal, timeoutMs);
    let response;
    try {
        response = await fetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            signal: reqAbort.signal
        });
    } catch (fetchErr) {
        reqAbort.cleanup();
        if (abortSignal?.aborted || (fetchErr?.name === 'AbortError' && !reqAbort.didTimeout())) {
            return { aborted: true, data: null };
        }
        if (reqAbort.didTimeout() || fetchErr?.name === 'AbortError') {
            throw new Error(`LLM request timed out after ${Math.round(timeoutMs / 1000)}s.`);
        }
        if (fetchErr?.name === 'TypeError') {
            reqAbort.cleanup();
            const origin = typeof window !== 'undefined' && window.location ? window.location.origin : 'unknown';
            throw new Error(
                `Direct browser connection failed (Network or CORS error). ` +
                `Ensure your machine is connected to the VPN and that CORS is enabled on ${providerBaseUrl} for origin "${origin}".`
            );
        }
        reqAbort.cleanup();
        throw fetchErr;
    }

    try {
        if (!response.ok) {
            const errData = await response.json().catch(() => ({}));
            const errDetail = errData.error?.message || errData.detail || `Provider error (${response.status}): ${response.statusText}`;
            if (response.status === 401 || response.status === 403) {
                throw new LlmAuthError(errDetail);
            }
            throw new Error(`LLM Error: ${errDetail}`);
        }

        const data = await response.json().catch(() => {
            throw new Error('LLM provider returned invalid JSON response.');
        });
        return { aborted: false, data };
    } finally {
        reqAbort.cleanup();
    }
}

/**
 * Executes a single tool-free completion directly from the browser (OpenAI, Azure, Anthropic).
 */
export async function generateBrowserCompletion({
    systemPrompt,
    sampleData = [],
    codeRegex,
    timeoutMs = REQUEST_TIMEOUT_MS,
    apiKey,
    baseUrl,
    model,
    apiVersion
}) {
    const key = (apiKey || '').trim();
    const url = (baseUrl || '').trim();
    const isLocal = url.includes('localhost') || url.includes('127.0.0.1');
    if (!key && !isLocal) {
        throw new LlmAuthError('No API Key configured. Please enter your API key in Settings.');
    }

    const cfg = buildProviderRequestConfig({ apiKey: key, baseUrl: url, model, apiVersion });
    const sampleRows = Array.isArray(sampleData) ? sampleData.slice(0, 100) : [];
    const sampleBlock = sampleRows.length > 0
        ? `\n\nSample rows (${sampleRows.length}${Array.isArray(sampleData) && sampleData.length > sampleRows.length ? ` of ${sampleData.length}` : ''}):\n${JSON.stringify(sampleRows)}`
        : '';
    const userPrompt = `${systemPrompt || ''}${sampleBlock}`;
    const systemInstruction = 'You are a concise data visualization code generator. Follow all formatting instructions strictly.';

    const requestBody = cfg.provider === 'anthropic'
        ? {
            model: cfg.model,
            max_tokens: 8192,
            temperature: 0.1,
            system: systemInstruction,
            messages: [{ role: 'user', content: userPrompt }]
        }
        : {
            ...(cfg.provider === 'azure' ? {} : { model: cfg.model }),
            messages: [
                { role: 'system', content: systemInstruction },
                { role: 'user', content: userPrompt }
            ],
            temperature: 0.1
        };

    const res = await fetchLlmJson({
        url: cfg.url,
        headers: cfg.headers,
        body: requestBody,
        providerBaseUrl: url,
        timeoutMs
    });

    const answer = cfg.provider === 'anthropic'
        ? parseAnthropicResponse(res.data).content
        : (res.data?.choices?.[0]?.message?.content || '');

    if (!answer || !String(answer).trim()) {
        throw new Error('LLM returned an empty or invalid response.');
    }

    if (codeRegex) {
        const extracted = extractCodeFence(answer, [], codeRegex);
        if (extracted) return extracted;
    }

    return String(answer).trim();
}

/**
 * Runs a multi-step ReAct agent loop entirely in the browser
 */
export async function runBrowserDirectAgent({
    userQuery,
    messages: inputMessages,
    apiKey,
    baseUrl,
    model,
    apiVersion,
    directBrowser = true,
    activeSkills = ['dataviz', 'data-audit'],
    duckdbEngine,
    canvasTools = null,
    canvasMemory = '',
    maxSteps: requestedMaxSteps = 10,
    onProgress,
    abortSignal
}) {
    if (!duckdbEngine || !duckdbEngine.isReady()) {
        throw new Error('DuckDB-Wasm engine is not ready. Please wait a moment or reload your data.');
    }

    const logs = [];
    const proposals = [];
    const canvasActions = [];
    if (abortSignal?.aborted) {
        return { status: 'aborted', answer: '', logs, images: [], code_blocks: [], df_head: [], proposals, canvasActions, aborted: true };
    }

    const url = (baseUrl || '').trim();
    const useServerProxy = (directBrowser === false);
    const cfg = useServerProxy ? null : buildProviderRequestConfig({ apiKey, baseUrl: url, model, apiVersion });
    const isAutoExplore = activeSkills.includes('auto-explore');
    const isGuidedExplore = activeSkills.includes('guided-explore');

    // Retrieve dataset schema and profile
    const schemaList = await duckdbEngine.getSchema();
    const schemaStr = schemaList.map(c => `${c.name}: ${c.type}`).join('\n');
    const rowCount = await duckdbEngine.getRowCount();
    const datasetProfile = await duckdbEngine.summarizeDataset();

    const memoryBlock = canvasMemory
        ? `\nCANVAS WORKING MEMORY (AGENT CARDS ONLY):\n${canvasMemory}\n- Cards marked [USER EDITED] reflect manual corrections or additions from the user. Treat them as authoritative input and never erase them (update_canvas_text_card appends safely when a card was user-edited).\n`
        : '';

    let modeInstructions = '- Present direct, concise answers without redundant filler text.';
    if (isAutoExplore) {
        modeInstructions = '- AUTO-EXPLORE MODE: Run targeted SQL/statistical checks to uncover 2-4 distinct key patterns, segments, distributions, or relationships. Write concise takeaways using `create_canvas_text_card` (starting with `AGENT:`) and create at least 2 distinct Vega-Lite charts using `create_canvas_vega_card` (titles starting with `AGENT:`, `mark` and `encoding` using exact Schema column names; omit `data.values` to bind the active dataset or include small aggregated `data.values` from SQL).';
    } else if (isGuidedExplore) {
        modeInstructions = `- GUIDED EXPLORE MODE (Hypothesis-driven, concise, decisive):
  1. BREVITY: Keep every chat message short (2-4 lines max, or brief bullets). Never repeat the schema or write long explanations.
  2. CHECK & CONFIRM ONCE: When the user states a question, hypothesis, or "explore freely", run quick SQL checks on the data, state your brief understanding and what you plan to plot in 2-3 lines, and ask if you understood everything correctly (plus at most 1-2 real ambiguities if needed). Do NOT loop endlessly on questions.
  3. DECISIVE PLOTTING: Once the user confirms, clarifies, or gives enough direction (or says "continue"/"yes"), explicitly state that you have enough and are plotting now (e.g. "Got it — I have enough now, plotting this on the Canvas."), immediately run any remaining SQL checks and call \`create_canvas_vega_card\` + \`create_canvas_text_card\` / \`update_canvas_text_card\` in this turn, then give a 2-3 line summary + optional next angle.
  4. CANVAS MEMORY: Read Canvas Working Memory (AGENT cards) and treat [USER EDITED] cards as authoritative input.`;
    }

    const systemPrompt = `You are a concise, highly efficient data analyst AI running in direct browser execution mode.
Dataset size: ${rowCount.toLocaleString()} total rows.
Schema:
${schemaStr}

FULL DATASET PROFILE & PRE-COMPUTED METRICS:
${datasetProfile}
${memoryBlock}
ABOUT THIS WORKBENCH & VISUALIZATION ENVIRONMENT:
- The user is working in a 4-view Data Workbench:
  1. Table: interactive ranked tabular explorer (sort, filter, group, derived columns).
  2. Explorer: drag-and-drop visual chart builder for dimensions and measures.
  3. Charts: declarative charting engines (Vega-Lite, Sankey, Mermaid, Particles).
  4. Canvas: spatial pinboard for regular text notes, charts, and shared AGENT working memory.
- Analytical queries run directly on the full dataset using DuckDB-Wasm (table 'dataset').
- When generating Vega-Lite charts, provide a complete specification without hardcoding all dataset rows in data.values; the workbench binds the active dataset automatically.
- For flow diagrams or process topologies, generate a Mermaid diagram in a \`\`\`mermaid ... \`\`\` code block.
- You are running in direct browser mode without Python backend access. Do not call execute_python_code or write Python scripts.
- DATASET MODIFICATIONS: If the user asks to derive a new column, invoke \`propose_column(column_name, sql_expression, description)\` to preview and confirm safely.
${modeInstructions}`;

    let messages = [];
    if (Array.isArray(inputMessages) && inputMessages.length > 0) {
        messages = [
            { role: 'system', content: systemPrompt },
            ...inputMessages.filter(m => m.role !== 'system')
        ];
        if (userQuery && (!messages.length || messages[messages.length - 1].content !== userQuery)) {
            messages.push({ role: 'user', content: userQuery });
        }
    } else {
        messages = [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userQuery || 'Please analyze the dataset.' }
        ];
    }

    const tools = getActiveBrowserTools(activeSkills);
    const maxSteps = Math.max(1, Math.min(30, Number(requestedMaxSteps) || 10));
    let vegaCardsCreated = 0;
    let autoChartNudgeSent = false;
    let lastToolCallKey = null;
    const toolCallCounts = new Map();

    const loadDfHead = async () => {
        try {
            return await duckdbEngine.queryRows(`SELECT * FROM ${formatTableIdent(duckdbEngine.tableName || 'dataset')} LIMIT 5;`);
        } catch {
            return [];
        }
    };

    for (let step = 0; step < maxSteps; step++) {
        if (abortSignal?.aborted) {
            return { status: 'aborted', answer: '', logs, images: [], code_blocks: [], df_head: [], proposals, canvasActions, aborted: true };
        }

        const isLastStep = (step === maxSteps - 1);
        onProgress?.({ step: step + 1, toolNames: '', phase: 'thinking' });

        let msg;
        if (useServerProxy) {
                const proxyBody = {
                messages,
                temperature: 0.1,
                max_tokens: 8192,
                api_key: apiKey || undefined,
                base_url: url || undefined,
                model: model || undefined,
                api_version: apiVersion || undefined
            };
            if (!isLastStep) {
                proxyBody.tools = tools;
                proxyBody.tool_choice = 'auto';
            }

            const res = await fetchLlmJson({
                url: '/llm/step',
                headers: { 'Content-Type': 'application/json' },
                body: proxyBody,
                providerBaseUrl: url || 'server',
                abortSignal,
                timeoutMs: REQUEST_TIMEOUT_MS
            });
            if (res.aborted) {
                return { status: 'aborted', answer: '', logs, images: [], code_blocks: [], df_head: [], proposals, canvasActions, aborted: true };
            }
            msg = res.data?.message;
        } else {
            let requestBody;
            if (cfg.provider === 'anthropic') {
                const anthropicPayload = toAnthropicMessages(messages);
                const hasToolHistory = anthropicPayload.messages.some(m =>
                    Array.isArray(m.content) && m.content.some(b => b.type === 'tool_use' || b.type === 'tool_result')
                );
                requestBody = {
                    model: cfg.model,
                    max_tokens: 8192,
                    temperature: 0.1,
                    ...(anthropicPayload.system ? { system: anthropicPayload.system } : {}),
                    messages: anthropicPayload.messages
                };
                if (!isLastStep) {
                    requestBody.tools = toAnthropicTools(tools);
                    requestBody.tool_choice = toAnthropicToolChoice('auto');
                } else if (hasToolHistory && tools.length > 0) {
                    // Anthropic rejects tool_use/tool_result history when tools array is omitted.
                    requestBody.tools = toAnthropicTools(tools);
                    requestBody.tool_choice = { type: 'none' };
                }
            } else {
                requestBody = {
                    ...(cfg.provider === 'azure' ? {} : { model: cfg.model }),
                    messages,
                    temperature: 0.1
                };
                if (!isLastStep) {
                    requestBody.tools = tools;
                    requestBody.tool_choice = 'auto';
                }
            }

            const res = await fetchLlmJson({
                url: cfg.url,
                headers: cfg.headers,
                body: requestBody,
                providerBaseUrl: url,
                abortSignal,
                timeoutMs: REQUEST_TIMEOUT_MS
            });
            if (res.aborted) {
                return { status: 'aborted', answer: '', logs, images: [], code_blocks: [], df_head: [], proposals, canvasActions, aborted: true };
            }

            msg = cfg.provider === 'anthropic'
                ? (Array.isArray(res.data?.content) ? parseAnthropicResponse(res.data) : null)
                : res.data?.choices?.[0]?.message;
        }
        if (!msg) {
            throw new Error('LLM returned an empty or invalid response.');
        }

        if (msg.tool_calls && msg.tool_calls.length > 0 && !isLastStep) {
            messages.push({
                role: 'assistant',
                content: msg.content || null,
                tool_calls: msg.tool_calls
            });

            const toolNames = msg.tool_calls.map(tc => tc.function.name).join(', ');
            if (onProgress) {
                onProgress({ step: step + 1, toolNames });
            }

            for (const tc of msg.tool_calls) {
                if (abortSignal?.aborted) {
                    return { status: 'aborted', answer: '', logs, images: [], code_blocks: [], df_head: [], proposals, canvasActions, aborted: true };
                }

                const funcName = tc.function.name;
                let funcArgs = {};
                let argParseError = null;
                try {
                    const parsed = typeof tc.function.arguments === 'string'
                        ? JSON.parse(tc.function.arguments)
                        : (tc.function.arguments || {});
                    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                        throw new Error('Tool arguments must be a JSON object.');
                    }
                    funcArgs = parsed;
                } catch (parseErr) {
                    argParseError = String(parseErr?.message || parseErr);
                }

                if (argParseError) {
                    const errStr = `Error: Invalid JSON arguments for '${funcName}' (${argParseError}). Please retry with valid JSON.`;
                    logs.push(`Step ${step + 1} [Invalid Args]: ${funcName}: ${errStr}`);
                    messages.push({ role: 'tool', tool_call_id: tc.id, content: errStr });
                    continue;
                }

                if (
                    funcName === 'create_canvas_text_card' ||
                    funcName === 'create_canvas_vega_card' ||
                    funcName === 'update_canvas_text_card'
                ) {
                    let toolResult;
                    try {
                        if (!canvasTools) {
                            toolResult = { ok: false, error: 'Canvas tools are unavailable in this context.' };
                        } else if (funcName === 'create_canvas_text_card') {
                            toolResult = await canvasTools.createTextCard(funcArgs);
                        } else if (funcName === 'create_canvas_vega_card') {
                            toolResult = await canvasTools.createVegaCard(funcArgs);
                        } else {
                            toolResult = await canvasTools.updateTextCard(funcArgs);
                        }
                    } catch (canvasErr) {
                        toolResult = { ok: false, error: String(canvasErr?.message || canvasErr) };
                    }

                    if (toolResult?.ok) {
                        if (funcName === 'create_canvas_vega_card') vegaCardsCreated += 1;
                        canvasActions.push({ tool: funcName, ...toolResult });
                        onProgress?.({ step: step + 1, toolNames: funcName, canvasAction: toolResult });
                    }
                    const outStr = JSON.stringify(toolResult);
                    logs.push(`Step ${step + 1} [Canvas]: ${funcName} -> ${outStr.slice(0, 1000)}`);
                    messages.push({
                        role: 'tool',
                        tool_call_id: tc.id,
                        content: outStr
                    });
                    continue;
                }

                const callKey = `${funcName}:${stableStringify(funcArgs)}`;
                const callCount = (toolCallCounts.get(callKey) || 0) + 1;
                toolCallCounts.set(callKey, callCount);
                const isDuplicate = (callKey === lastToolCallKey) || callCount > 2;
                lastToolCallKey = callKey;

                logs.push(`Step ${step + 1} [DuckDB-Wasm]: ${funcName}(${JSON.stringify(funcArgs)})`);
                let outputStr = '';
                if (isDuplicate) {
                    outputStr = DUPLICATE_CALL_HINT;
                } else {
                    try {
                        outputStr = await executeBrowserTool(funcName, funcArgs, duckdbEngine);
                    } catch (execErr) {
                        outputStr = `Tool Execution Error: ${execErr.message}`;
                    }
                }

                logs.push(`Observation: ${outputStr.slice(0, 400)}`);
                if (funcName === 'propose_column' && !isDuplicate) {
                    try {
                        const parsed = JSON.parse(outputStr);
                        if (parsed && parsed.valid) {
                            proposals.push(parsed);
                        }
                    } catch {}
                }
                messages.push({
                    role: 'tool',
                    tool_call_id: tc.id,
                    content: outputStr
                });
            }
        } else {
            if (isAutoExplore && vegaCardsCreated < 2 && !isLastStep && !autoChartNudgeSent) {
                autoChartNudgeSent = true;
                messages.push({ role: 'assistant', content: msg.content || '' });
                messages.push({
                    role: 'user',
                    content: `You created only ${vegaCardsCreated} Vega-Lite chart card(s) on Canvas so far. Call create_canvas_vega_card to add at least ${2 - vegaCardsCreated} more distinct Vega-Lite chart card(s) (using exact schema column names) and concise AGENT text notes before finishing.`
                });
                continue;
            }
            const rawAnswer = msg.content || 'Analysis complete.';
            logs.push(`Step ${step + 1} [Answer]: ${rawAnswer.slice(0, 200)}...`);
            const dfHead = await loadDfHead();

            return {
                status: 'completed',
                answer: rawAnswer,
                logs: logs,
                images: [],
                code_blocks: [],
                df_head: dfHead,
                proposals: proposals,
                canvasActions,
                aborted: false
            };
        }
    }

    throw new Error('Agent reached maximum step limit without synthesizing an answer.');
}
