/**
 * Browser-Direct ReAct Agent Module
 * Executes LLM queries directly from the browser (bypassing backend server).
 * Enables VPN-restricted private Azure OpenAI, OpenAI-compatible, and Anthropic endpoints to communicate with DuckDB-Wasm.
 */

import { quoteIdent } from './duckdb-engine.js';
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
                return { valid: true, model: mdl, provider_url: url };
            }
            return { valid: false, error: `Provider error (${resp.status})`, model: mdl };
        }
    } catch (e) {
        clearTimeout(timer);
        if (e.name === 'AbortError') {
            return { valid: false, error: 'Timeout after 6s', model: mdl, timeout: true };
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

export const PUBLISH_CANVAS_STORY_TOOL = {
    type: 'function',
    function: {
        name: 'publish_canvas_story',
        description: 'Publishes a visual data exploration story onto free space on the Canvas storyboard. Must include multiple Vega-Lite charts (at least 2 across sections) paired with concise analytical narratives.',
        parameters: {
            type: 'object',
            properties: {
                headline: { type: 'string', description: 'Concise overall takeaway headline for the storyboard.' },
                summary_markdown: { type: 'string', description: 'Executive summary markdown with key metrics and takeaways.' },
                sections: {
                    type: 'array',
                    description: '2-4 ordered visual finding sections. Each analytical section should include a Vega-Lite chart (vega_spec) plus narrative.',
                    items: {
                        type: 'object',
                        properties: {
                            title: { type: 'string', description: 'Section heading or insight title.' },
                            narrative: { type: 'string', description: 'Concise markdown narrative explaining the finding with concrete numbers.' },
                            vega_spec: {
                                type: 'object',
                                description: 'Vega-Lite v5 specification object with mark and encoding using exact schema column names (e.g. {"mark":"bar","encoding":{"x":{"field":"category","type":"nominal"},"y":{"aggregate":"sum","field":"revenue","type":"quantitative"}}}). Omit data.values to bind the full active dataset, or include small aggregated data.values from SQL.'
                            },
                            vega_specs: {
                                type: 'array',
                                description: 'Optional list of additional Vega-Lite specs when a section benefits from multiple charts.',
                                items: { type: 'object' }
                            },
                            view_link: {
                                type: 'object',
                                description: 'Optional deep link to open a configured Table or Explorer view.',
                                properties: {
                                    targetView: { type: 'string', enum: ['table', 'explorer'] },
                                    label: { type: 'string' },
                                    description: { type: 'string' },
                                    chips: { type: 'array', items: { type: 'string' } },
                                    intent: { type: 'object' }
                                },
                                required: ['targetView', 'label', 'intent']
                            }
                        },
                        required: ['title', 'narrative', 'vega_spec']
                    }
                }
            },
            required: ['headline', 'summary_markdown', 'sections']
        }
    }
};

export function getActiveBrowserTools(activeSkills = ['dataviz', 'data-audit']) {
    const hasAudit = activeSkills.includes('data-audit');
    const hasAutoExplore = activeSkills.includes('auto-explore');
    const base = hasAudit
        ? BROWSER_TOOLS
        : BROWSER_TOOLS.filter(t => t.function.name !== 'audit_dataset');
    return hasAutoExplore ? [...base, PUBLISH_CANVAS_STORY_TOOL] : base;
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
            const query = args.query || args.sql || '';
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
            const rows = await duckdbEngine.queryRows(`SELECT DISTINCT ${qCol} FROM dataset WHERE ${qCol} IS NOT NULL LIMIT 50;`);
            return JSON.stringify(rows.map(r => r[col]), null, 2);
        }
        case 'calculate_sum': {
            const col = args.column || (args.columns && args.columns[0]);
            if (!col) return 'Error: column not specified';
            const rows = await duckdbEngine.queryRows(`SELECT SUM(${quoteIdent(col)}) AS total FROM dataset;`);
            return JSON.stringify(rows[0] || {}, null, 2);
        }
        case 'calculate_mean': {
            const col = args.column || (args.columns && args.columns[0]);
            if (!col) return 'Error: column not specified';
            const rows = await duckdbEngine.queryRows(`SELECT AVG(${quoteIdent(col)}) AS mean FROM dataset;`);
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
            const rows = await duckdbEngine.queryRows(`SELECT ${qGrp}, ${func}(${quoteIdent(aggCol)}) AS metric FROM dataset GROUP BY ${qGrp} ORDER BY metric DESC LIMIT 25;`);
            return JSON.stringify(rows, null, 2);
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

    const flushToolResults = () => {
        if (pendingToolResults.length > 0) {
            converted.push({ role: 'user', content: pendingToolResults });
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
            converted.push({ role: 'assistant', content: blocks });
        } else {
            converted.push({
                role: msg.role === 'assistant' ? 'assistant' : 'user',
                content: String(msg.content ?? '')
            });
        }
    }
    flushToolResults();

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
            const origin = typeof window !== 'undefined' && window.location ? window.location.origin : 'unknown';
            throw new Error(
                `Direct browser connection failed (Network or CORS error). ` +
                `Ensure your machine is connected to the VPN and that CORS is enabled on ${providerBaseUrl} for origin "${origin}".`
            );
        }
        throw fetchErr;
    }
    reqAbort.cleanup();

    if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        const errDetail = errData.error?.message || errData.detail || `Provider error (${response.status}): ${response.statusText}`;
        if (response.status === 401 || response.status === 403) {
            throw new LlmAuthError(errDetail);
        }
        throw new Error(`LLM Error: ${errDetail}`);
    }

    return { aborted: false, data: await response.json() };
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
    const sampleRows = Array.isArray(sampleData) ? sampleData.slice(0, 20) : [];
    const sampleBlock = sampleRows.length > 0
        ? `\n\nSample rows (${sampleRows.length}):\n${JSON.stringify(sampleRows)}`
        : '';
    const userPrompt = `${systemPrompt || ''}${sampleBlock}`;
    const systemInstruction = 'You are a concise data visualization code generator. Follow all formatting instructions strictly.';

    const requestBody = cfg.provider === 'anthropic'
        ? {
            model: cfg.model,
            max_tokens: 4096,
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
    onProgress,
    abortSignal
}) {
    if (!duckdbEngine || !duckdbEngine.isReady()) {
        throw new Error('DuckDB-Wasm engine is not ready. Please wait a moment or reload your data.');
    }

    const logs = [];
    const proposals = [];
    if (abortSignal?.aborted) {
        return { status: 'aborted', answer: '', logs, images: [], code_blocks: [], df_head: [], proposals, storyPayload: null, aborted: true };
    }

    const url = (baseUrl || '').trim();
    const useServerProxy = (directBrowser === false);
    const cfg = useServerProxy ? null : buildProviderRequestConfig({ apiKey, baseUrl: url, model, apiVersion });
    const isAutoExplore = activeSkills.includes('auto-explore');

    // Retrieve dataset schema and profile
    const schemaList = await duckdbEngine.getSchema();
    const schemaStr = schemaList.map(c => `${c.name}: ${c.type}`).join('\n');
    const rowCount = await duckdbEngine.getRowCount();
    const datasetProfile = await duckdbEngine.summarizeDataset();

    const systemPrompt = `You are a concise, highly efficient data analyst AI running in direct browser execution mode.
Dataset size: ${rowCount.toLocaleString()} total rows.
Schema:
${schemaStr}

FULL DATASET PROFILE & PRE-COMPUTED METRICS:
${datasetProfile}

ABOUT THIS WORKBENCH & VISUALIZATION ENVIRONMENT:
- The user is working in a 4-view Data Workbench:
  1. Table: interactive ranked tabular explorer (sort, filter, group, derived columns).
  2. Explorer: drag-and-drop visual chart builder for dimensions and measures.
  3. Charts: declarative charting engines (Vega-Lite, Sankey, Mermaid, Particles).
  4. Canvas: spatial storyboard pinboard for markdown notes, charts, and deep links back to Table/Explorer.
- Analytical queries run directly on the full dataset using DuckDB-Wasm (table 'dataset').
- When generating Vega-Lite charts, provide a complete specification without hardcoding all dataset rows in data.values; the workbench binds the active dataset automatically.
- For flow diagrams or process topologies, generate a Mermaid diagram in a \`\`\`mermaid ... \`\`\` code block.
- You are running in direct browser mode without Python backend access. Do not call execute_python_code or write Python scripts.
- DATASET MODIFICATIONS: If the user asks to derive a new column, invoke \`propose_column(column_name, sql_expression, description)\` to preview and confirm safely.
${isAutoExplore ? '- AUTO-EXPLORE / DRAFT STORY MODE: Run targeted SQL/statistical checks to uncover 2-4 distinct key patterns, segments, distributions, or relationships, then conclude by calling `publish_canvas_story`. Your story MUST include at least 2 distinct Vega-Lite charts (`vega_spec` with `mark`, `encoding`, and exact column names from the Schema above; omit `data.values` to bind the active dataset or include small aggregated `data.values` from your SQL results) paired with concise grounded narratives and optional `view_link` deep links.' : '- Present direct, concise answers without redundant filler text.'}`;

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
    const maxSteps = 10;
    let storyPayload = null;
    let publishChartNudgeSent = false;
    let lastToolCallKey = null;
    const toolCallCounts = new Map();

    const loadDfHead = async () => {
        try {
            return await duckdbEngine.queryRows('SELECT * FROM dataset LIMIT 5;');
        } catch {
            return [];
        }
    };

    for (let step = 0; step < maxSteps; step++) {
        if (abortSignal?.aborted) {
            return { status: 'aborted', answer: '', logs, images: [], code_blocks: [], df_head: [], proposals, storyPayload: null, aborted: true };
        }

        const isLastStep = (step === maxSteps - 1);
        const forcePublish = isLastStep && isAutoExplore && !storyPayload;

        let msg;
        if (useServerProxy) {
            const proxyBody = {
                messages,
                temperature: 0.1,
                max_tokens: 4096,
                api_key: apiKey || undefined,
                base_url: url || undefined,
                model: model || undefined,
                api_version: apiVersion || undefined
            };
            if (forcePublish) {
                proxyBody.tools = [PUBLISH_CANVAS_STORY_TOOL];
                proxyBody.tool_choice = { type: 'function', function: { name: 'publish_canvas_story' } };
            } else if (!isLastStep) {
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
                return { status: 'aborted', answer: '', logs, images: [], code_blocks: [], df_head: [], proposals, storyPayload: null, aborted: true };
            }
            msg = res.data?.message;
        } else {
            let requestBody;
            if (cfg.provider === 'anthropic') {
                const anthropicPayload = toAnthropicMessages(messages);
                requestBody = {
                    model: cfg.model,
                    max_tokens: 4096,
                    temperature: 0.1,
                    ...(anthropicPayload.system ? { system: anthropicPayload.system } : {}),
                    messages: anthropicPayload.messages
                };
                if (forcePublish) {
                    requestBody.tools = toAnthropicTools([PUBLISH_CANVAS_STORY_TOOL]);
                    requestBody.tool_choice = toAnthropicToolChoice({ type: 'function', function: { name: 'publish_canvas_story' } });
                } else if (!isLastStep) {
                    requestBody.tools = toAnthropicTools(tools);
                    requestBody.tool_choice = toAnthropicToolChoice('auto');
                }
            } else {
                requestBody = {
                    ...(cfg.provider === 'azure' ? {} : { model: cfg.model }),
                    messages,
                    temperature: 0.1
                };
                if (forcePublish) {
                    requestBody.tools = [PUBLISH_CANVAS_STORY_TOOL];
                    requestBody.tool_choice = { type: 'function', function: { name: 'publish_canvas_story' } };
                } else if (!isLastStep) {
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
                return { status: 'aborted', answer: '', logs, images: [], code_blocks: [], df_head: [], proposals, storyPayload: null, aborted: true };
            }

            msg = cfg.provider === 'anthropic'
                ? (Array.isArray(res.data?.content) ? parseAnthropicResponse(res.data) : null)
                : res.data?.choices?.[0]?.message;
        }
        if (!msg) {
            throw new Error('LLM returned an empty or invalid response.');
        }

        if (msg.tool_calls && msg.tool_calls.length > 0 && (!isLastStep || forcePublish)) {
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
                    return { status: 'aborted', answer: '', logs, images: [], code_blocks: [], df_head: [], proposals, storyPayload: null, aborted: true };
                }

                const funcName = tc.function.name;
                let funcArgs = {};
                try {
                    funcArgs = JSON.parse(tc.function.arguments);
                } catch {
                    funcArgs = {};
                }

                if (funcName === 'publish_canvas_story') {
                    const hasValidSections = Array.isArray(funcArgs?.sections);
                    if (!hasValidSections && !isLastStep) {
                        const errMsg = 'Validation Error: publish_canvas_story requires a sections array.';
                        logs.push(`Step ${step + 1} [Canvas]: ${errMsg}`);
                        messages.push({ role: 'tool', tool_call_id: tc.id, content: errMsg });
                        continue;
                    }
                    const normalizedSections = (hasValidSections ? funcArgs.sections : []).map((sec) => {
                        if (!sec || typeof sec !== 'object') return sec;
                        const copy = { ...sec };
                        if (typeof copy.vega_spec === 'string') {
                            try { copy.vega_spec = JSON.parse(copy.vega_spec); } catch { /* keep raw */ }
                        }
                        if (Array.isArray(copy.vega_specs)) {
                            copy.vega_specs = copy.vega_specs.map((s) => {
                                if (typeof s === 'string') {
                                    try { return JSON.parse(s); } catch { return null; }
                                }
                                return s;
                            }).filter(Boolean);
                        }
                        return copy;
                    });
                    const countValidSpec = (s) => Boolean(s && typeof s === 'object' && (s.mark || s.layer || s.facet || s.hconcat || s.vconcat || s.concat));
                    const totalCharts = normalizedSections.reduce((acc, sec) => {
                        if (!sec || typeof sec !== 'object') return acc;
                        const single = countValidSpec(sec.vega_spec) ? 1 : 0;
                        const multi = Array.isArray(sec.vega_specs) ? sec.vega_specs.filter(countValidSpec).length : 0;
                        return acc + single + multi;
                    }, 0);
                    if (totalCharts < 2 && !isLastStep && !publishChartNudgeSent) {
                        publishChartNudgeSent = true;
                        const errMsg = `Validation Error: publish_canvas_story included only ${totalCharts} valid chart(s). Include at least 2 distinct Vega-Lite charts (vega_spec objects with mark and encoding using exact schema column names) across your sections, then call publish_canvas_story again.`;
                        logs.push(`Step ${step + 1} [Canvas]: ${errMsg}`);
                        messages.push({ role: 'tool', tool_call_id: tc.id, content: errMsg });
                        continue;
                    }
                    storyPayload = {
                        headline: String(funcArgs?.headline || 'Dataset Exploration Story'),
                        summary_markdown: String(funcArgs?.summary_markdown || ''),
                        sections: normalizedSections
                    };
                    logs.push(`Step ${step + 1} [Canvas]: publish_canvas_story(${storyPayload.sections.length} sections, ${totalCharts} charts)`);
                    if (onProgress) {
                        onProgress({ step: step + 1, toolNames: 'publish_canvas_story', storyPayload });
                    }
                    const dfHead = await loadDfHead();
                    return {
                        status: 'completed',
                        answer: msg.content || storyPayload.summary_markdown || storyPayload.headline,
                        logs,
                        images: [],
                        code_blocks: [],
                        df_head: dfHead,
                        proposals,
                        storyPayload,
                        aborted: false
                    };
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
                storyPayload,
                aborted: false
            };
        }
    }

    throw new Error('Agent reached maximum step limit without synthesizing an answer.');
}
