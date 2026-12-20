/**
 * DuckDB-Wasm & Apache Arrow Engine Module
 * High-performance, in-memory zero-copy columnar query engine.
 * Provides microsecond analytical queries, aggregations, and statistics
 * entirely in a background WebAssembly Web Worker.
 */

import { isInternalColumn } from './studio-utils.js';

/** Wrap an identifier in ANSI double quotes, escaping embedded double quotes. */
export function quoteIdent(ident) {
    return `"${String(ident).replace(/"/g, '""')}"`;
}

/** Leave plain SQL identifiers unquoted for clean queries and test parity; quote anything else. */
export function formatTableIdent(ident) {
    const str = String(ident || 'dataset');
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(str) ? str : quoteIdent(str);
}

/**
 * Build a typed SELECT projection list for staging raw all-VARCHAR CSV rows into DuckDB.
 * Supports '.' / ',' / 'auto' decimal parsing while returning NULL for non-numeric strings.
 */
export function buildTypedSelectSQL(columns = [], types = {}, decimalSeparator = 'auto') {
    if (!Array.isArray(columns) || columns.length === 0) return '*';

    return columns.map((col) => {
        const ident = quoteIdent(col);
        const type = types[col] || 'String';

        if (type === 'Number') {
            const stripped = `TRIM(REGEXP_REPLACE(REGEXP_REPLACE(TRIM(CAST(${ident} AS VARCHAR)), '^([+-]?)\\s*[$€£¥₹]', '\\1'), '[$€£¥₹%]+$', ''))`;
            const noSpace = `CASE WHEN REGEXP_MATCHES(${stripped}, '^[+-]?\\d{1,3}([ \\u00A0\\u202F]\\d{3})+([.,]\\d+)?$') THEN REGEXP_REPLACE(${stripped}, '[ \\u00A0\\u202F]', '', 'g') ELSE ${stripped} END`;

            if (decimalSeparator === '.') {
                return `TRY_CAST(CASE WHEN REGEXP_MATCHES(${noSpace}, '^[+-]?(\\d+(\\.\\d+)?|\\.\\d+|\\d{1,3}(,\\d{3})+(\\.\\d+)?)([eE][+-]?\\d+)?$') THEN REPLACE(${noSpace}, ',', '') ELSE NULL END AS DOUBLE) AS ${ident}`;
            }
            if (decimalSeparator === ',') {
                return `TRY_CAST(CASE WHEN REGEXP_MATCHES(${noSpace}, '^[+-]?(\\d+(,\\d+)?|,\\d+|\\d{1,3}(\\.\\d{3})+(,\\d+)?)([eE][+-]?\\d+)?$') THEN REPLACE(REPLACE(${noSpace}, '.', ''), ',', '.') ELSE NULL END AS DOUBLE) AS ${ident}`;
            }
            return `TRY_CAST(CASE WHEN REGEXP_MATCHES(${noSpace}, '^[+-]?\\d{1,3}(\\.\\d{3})+,\\d+([eE][+-]?\\d+)?$') THEN REPLACE(REPLACE(${noSpace}, '.', ''), ',', '.') WHEN REGEXP_MATCHES(${noSpace}, '^[+-]?\\d{1,3}(,\\d{3})+\\.\\d+([eE][+-]?\\d+)?$') THEN REPLACE(${noSpace}, ',', '') WHEN REGEXP_MATCHES(${noSpace}, '^[+-]?\\d{1,3}(,\\d{3}){2,}$') THEN REPLACE(${noSpace}, ',', '') WHEN REGEXP_MATCHES(${noSpace}, '^[+-]?[1-9]\\d{0,2},\\d{3}$') THEN REPLACE(${noSpace}, ',', '') WHEN REGEXP_MATCHES(${noSpace}, '^[+-]?\\d*,\\d+([eE][+-]?\\d+)?$') THEN REPLACE(${noSpace}, ',', '.') WHEN REGEXP_MATCHES(${noSpace}, '^[+-]?\\d{1,3}(\\.\\d{3}){2,}$') THEN REPLACE(${noSpace}, '.', '') WHEN REGEXP_MATCHES(${noSpace}, '^[+-]?(\\d+(\\.\\d+)?|\\.\\d+)([eE][+-]?\\d+)?$') THEN ${noSpace} ELSE NULL END AS DOUBLE) AS ${ident}`;
        }

        if (type === 'Boolean') {
            return `TRY_CAST(${ident} AS BOOLEAN) AS ${ident}`;
        }
        if (type === 'Date') {
            return `COALESCE(strftime(TRY_CAST(${ident} AS DATE), '%Y-%m-%d'), ${ident}) AS ${ident}`;
        }
        if (type === 'DateTime') {
            return `COALESCE(CAST(TRY_CAST(${ident} AS TIMESTAMP) AS VARCHAR), ${ident}) AS ${ident}`;
        }
        if (type === 'Time') {
            return `TRIM(CAST(${ident} AS VARCHAR)) AS ${ident}`;
        }
        return `CAST(${ident} AS VARCHAR) AS ${ident}`;
    }).join(', ');
}

export function tableToObjects(table, limit = null) {
    if (!table) return [];
    const numRows = table.numRows || 0;
    const count = (limit !== null && limit !== undefined) ? Math.min(numRows, Math.max(0, limit)) : numRows;
    if (count === 0) return [];

    const fields = table.schema.fields;
    const fieldNames = fields.map(f => f.name);
    const cols = fieldNames.map(name => ({
        name,
        vector: table.getChild(name)
    }));

    const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
    const minSafe = BigInt(Number.MIN_SAFE_INTEGER);
    const objects = new Array(count);
    for (let i = 0; i < count; i++) {
        const row = {};
        for (let j = 0; j < cols.length; j++) {
            const v = cols[j].vector ? cols[j].vector.get(i) : null;
            if (typeof v === 'bigint') {
                row[cols[j].name] = (v > maxSafe || v < minSafe) ? v.toString() : Number(v);
            } else {
                row[cols[j].name] = v;
            }
        }
        objects[i] = row;
    }
    return objects;
}

/**
 * Defensive division sanitization: wraps / <term> with / NULLIF(<term>, 0).
 * Respects ''-escaped strings, ""-escaped identifiers, SQL comments, and func(...) divisors.
 */
export function sanitizeSqlDivision(expr) {
    if (!expr || typeof expr !== 'string') return expr;
    let result = '';
    let i = 0;
    while (i < expr.length) {
        const ch = expr[i];
        // Single-quoted string literal (handle '' escapes)
        if (ch === "'") {
            let k = i + 1;
            while (k < expr.length) {
                if (expr[k] === "'") {
                    if (expr[k + 1] === "'") { k += 2; continue; }
                    k++;
                    break;
                }
                k++;
            }
            result += expr.slice(i, k);
            i = k;
            continue;
        }
        // Double-quoted identifier (handle "" escapes)
        if (ch === '"') {
            let k = i + 1;
            while (k < expr.length) {
                if (expr[k] === '"') {
                    if (expr[k + 1] === '"') { k += 2; continue; }
                    k++;
                    break;
                }
                k++;
            }
            result += expr.slice(i, k);
            i = k;
            continue;
        }
        // Single-line SQL comment
        if (ch === '-' && expr[i + 1] === '-') {
            const nl = expr.indexOf('\n', i + 2);
            const end = nl === -1 ? expr.length : nl + 1;
            result += expr.slice(i, end);
            i = end;
            continue;
        }
        // Block SQL comment
        if (ch === '/' && expr[i + 1] === '*') {
            const endIdx = expr.indexOf('*/', i + 2);
            const end = endIdx === -1 ? expr.length : endIdx + 2;
            result += expr.slice(i, end);
            i = end;
            continue;
        }
        if (ch === '/') {
            let j = i + 1;
            while (j < expr.length && /\s/.test(expr[j])) j++;
            if (expr.slice(j, j + 6).toUpperCase() === 'NULLIF' && !/[a-zA-Z0-9_]/.test(expr[j + 6] || '')) {
                result += '/';
                i++;
                continue;
            }
            // Helper to consume a balanced (...) starting at pos
            const consumeParens = (pos) => {
                let depth = 0;
                for (let k = pos; k < expr.length; k++) {
                    if (expr[k] === '(') depth++;
                    else if (expr[k] === ')') {
                        depth--;
                        if (depth === 0) return k + 1;
                    }
                }
                return -1;
            };
            // Parenthesized expression divisor
            if (expr[j] === '(') {
                const end = consumeParens(j);
                if (end !== -1) {
                    const term = expr.slice(j, end);
                    result += `/ NULLIF(${term}, 0)`;
                    i = end;
                    continue;
                }
            }
            // Quoted identifier divisor (may contain spaces or slashes)
            if (expr[j] === '"') {
                let k = j + 1;
                while (k < expr.length) {
                    if (expr[k] === '"') {
                        if (expr[k + 1] === '"') { k += 2; continue; }
                        k++;
                        break;
                    }
                    k++;
                }
                const term = expr.slice(j, k);
                result += `/ NULLIF(${term}, 0)`;
                i = k;
                continue;
            }
            // Identifier, numeric literal, or function call divisor
            const rest = expr.slice(j);
            const m = rest.match(/^[a-zA-Z_0-9.]+/);
            if (m) {
                let end = j + m[0].length;
                if (expr[end] === '(') {
                    const fnEnd = consumeParens(end);
                    if (fnEnd !== -1) end = fnEnd;
                }
                const term = expr.slice(j, end);
                result += `/ NULLIF(${term}, 0)`;
                i = end;
                continue;
            }
        }
        result += ch;
        i++;
    }
    return result;
}

export class DuckDBEngine {
    constructor() {
        this.duckdb = null;
        this.db = null;
        this.conn = null;
        this.initPromise = null;
        this.hasTable = false;
        this.tableName = 'dataset';
        this.isInitializing = false;
        this.lastFileName = null;
    }

    /**
     * Lazily initialize DuckDB-Wasm worker and database connection
     */
    async init() {
        if (this.conn) return this.conn;
        if (this.initPromise) return this.initPromise;

        this.initPromise = (async () => {
            this.isInitializing = true;
            let worker = null;
            let workerUrl = null;
            try {
                // Dynamically import DuckDB-Wasm bundle from jsDelivr ESM
                const duckdbModule = await import('https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.29.0/+esm');
                this.duckdb = duckdbModule;

                const JSDELIVR_BUNDLES = duckdbModule.getJsDelivrBundles();
                const bundle = await duckdbModule.selectBundle(JSDELIVR_BUNDLES);

                const workerBlob = new Blob([`importScripts("${bundle.mainWorker}");`], { type: 'text/javascript' });
                workerUrl = URL.createObjectURL(workerBlob);
                worker = new Worker(workerUrl);

                const logger = new duckdbModule.ConsoleLogger(duckdbModule.LogLevel.WARNING);
                this.db = new duckdbModule.AsyncDuckDB(logger, worker);
                await this.db.instantiate(bundle.mainModule, bundle.pthreadWorker);

                this.conn = await this.db.connect();
                console.info('[DuckDB-Wasm] Initialized in WebAssembly Web Worker.');
                return this.conn;
            } catch (err) {
                console.warn('[DuckDB-Wasm] Initialization failed, falling back to client-side JS:', err);
                try { worker?.terminate(); } catch { }
                this.db = null;
                this.conn = null;
                this.initPromise = null;
                throw err;
            } finally {
                if (workerUrl) {
                    try { URL.revokeObjectURL(workerUrl); } catch { }
                }
                this.isInitializing = false;
            }
        })();

        return this.initPromise;
    }

    isReady() {
        return !!this.conn && this.hasTable;
    }

    /**
     * Ingest CSV file or text directly into DuckDB's in-memory columnar table
     */
    async loadCSV(file, options = {}) {
        await this.init();
        if (!this.conn || !this.db) throw new Error('DuckDB not initialized');

        // Drop previous table & file if any
        if (this.lastFileName) {
            try { await this.db.dropFile(this.lastFileName); } catch (e) { }
        }

        const fileName = 'uploaded_' + Date.now() + '.csv';
        this.lastFileName = fileName;

        let buffer;
        if (file instanceof File || file instanceof Blob) {
            const arrayBuffer = await file.arrayBuffer();
            buffer = new Uint8Array(arrayBuffer);
        } else if (typeof file === 'string') {
            const encoder = new TextEncoder();
            buffer = encoder.encode(file);
        } else {
            throw new Error('Unsupported file format for DuckDB load');
        }

        await this.db.registerFileBuffer(fileName, buffer);

        let readOptions = `header=true, all_varchar=true`;
        if (options.delimiter) {
            readOptions += `, delim='${options.delimiter.replace(/'/g, "''")}'`;
        }

        const rawTable = '__raw_csv';
        const tableIdent = formatTableIdent(this.tableName);
        try {
            await this.conn.query(`CREATE OR REPLACE TABLE ${rawTable} AS SELECT * FROM read_csv_auto('${fileName}', ${readOptions});`);
            const infoTable = await this.conn.query(`PRAGMA table_info('${rawTable}');`);
            const allCols = tableToObjects(infoTable).map(r => r.name).filter(Boolean);
            const colSet = new Set(allCols);
            const hasExplicitSelection = Array.isArray(options.selectedColumns) && options.selectedColumns.length > 0;
            const targetCols = hasExplicitSelection
                ? options.selectedColumns.filter(c => colSet.has(c))
                : allCols;
            if (hasExplicitSelection && targetCols.length === 0) {
                throw new Error('None of the selected columns exist in the CSV file.');
            }

            let resolvedTypes = (options.types && Object.keys(options.types).length > 0) ? options.types : null;
            if (!resolvedTypes && typeof options.inferTypes === 'function' && targetCols.length > 0) {
                const sampleTable = await this.conn.query(`SELECT * FROM ${rawTable} LIMIT 500;`);
                const sampleRows = tableToObjects(sampleTable);
                resolvedTypes = options.inferTypes(sampleRows, targetCols) || {};
            }

            const selectSQL = buildTypedSelectSQL(targetCols, resolvedTypes || {}, options.decimalSeparator || 'auto');
            await this.conn.query(`CREATE OR REPLACE TABLE ${tableIdent} AS SELECT ${selectSQL} FROM ${rawTable};`);
        } finally {
            try { await this.conn.query(`DROP TABLE IF EXISTS ${rawTable};`); } catch { }
        }
        this.hasTable = true;

        const countTable = await this.conn.query(`SELECT COUNT(*) as count FROM ${tableIdent};`);
        const rowCount = Number(countTable.getChild('count')?.get(0) || 0);
        console.info(`[DuckDB-Wasm] Ingested ${rowCount} rows into table '${this.tableName}'.`);
        return rowCount;
    }

    /**
     * Ingest raw array of JS records (e.g. demo data)
     */
    async loadJSON(records) {
        await this.init();
        if (!this.conn || !this.db) throw new Error('DuckDB not initialized');

        if (this.lastFileName) {
            try { await this.db.dropFile(this.lastFileName); } catch { }
            this.lastFileName = null;
        }
        const jsonName = 'records_' + Date.now() + '.json';
        const encoder = new TextEncoder();
        const buffer = encoder.encode(JSON.stringify(records));

        await this.db.registerFileBuffer(jsonName, buffer);
        try {
            await this.conn.query(`CREATE OR REPLACE TABLE ${formatTableIdent(this.tableName)} AS SELECT * FROM read_json_auto('${jsonName}');`);
        } finally {
            try { await this.db.dropFile(jsonName); } catch { }
        }

        this.hasTable = true;
        return records.length;
    }

    /**
     * Run arbitrary SQL query, returning Arrow Table
     */
    async query(sql) {
        if (!this.conn) await this.init();
        return await this.conn.query(sql);
    }

    /**
     * Run arbitrary SQL query, returning plain JavaScript object array
     */
    async queryRows(sql, limit = null) {
        const table = await this.query(sql);
        return tableToObjects(table, limit);
    }

    /**
     * Get dataset schema (column names and types) for the active table
     */
    async getSchema() {
        if (!this.isReady()) return [];
        const table = await this.conn.query(`PRAGMA table_info('${this.tableName}');`);
        return tableToObjects(table).map(col => ({
            name: col.name,
            type: col.type
        }));
    }

    /**
     * Get row count for the active table
     */
    async getRowCount() {
        if (!this.isReady()) return 0;
        const res = await this.conn.query(`SELECT COUNT(*) as cnt FROM ${formatTableIdent(this.tableName)};`);
        return Number(res.getChild('cnt')?.get(0) || 0);
    }

    /**
     * Resolves collision-free column name by appending _1, _2 suffix if collision exists
     */
    async resolveColumnName(baseName) {
        if (!this.isReady()) return baseName;
        const schema = await this.getSchema();
        const existingNames = new Set(schema.map(c => c.name.toLowerCase()));
        if (!existingNames.has(baseName.toLowerCase())) {
            return baseName;
        }
        let i = 1;
        while (existingNames.has(`${baseName}_${i}`.toLowerCase())) {
            i++;
        }
        return `${baseName}_${i}`;
    }

    /**
     * Dry run SQL expression for column addition with division sanitization and TRY() projection
     */
    async dryRunExpression(columnName, sqlExpr) {
        if (!this.isReady()) {
            return {
                valid: false,
                previewRows: [],
                resolvedName: columnName,
                sanitizedExpr: sqlExpr,
                wasRenamed: false,
                inferredType: 'UNKNOWN',
                error: 'DuckDB engine is not initialized or ready.'
            };
        }
        const sanitizedExpr = sanitizeSqlDivision(sqlExpr);
        const resolvedName = await this.resolveColumnName(columnName);
        const wasRenamed = resolvedName.toLowerCase() !== columnName.toLowerCase();

        try {
            const testQuery = `SELECT *, TRY(${sanitizedExpr}) AS ${quoteIdent(resolvedName)} FROM ${formatTableIdent(this.tableName)} LIMIT 5;`;
            const table = await this.query(testQuery);
            const previewRows = tableToObjects(table);
            const field = table?.schema?.fields?.find(f => f.name === resolvedName);
            const inferredType = field ? String(field.type) : 'UNKNOWN';

            return {
                valid: true,
                previewRows,
                resolvedName,
                sanitizedExpr,
                wasRenamed,
                inferredType,
                error: null
            };
        } catch (err) {
            return {
                valid: false,
                previewRows: [],
                resolvedName,
                sanitizedExpr,
                wasRenamed,
                inferredType: 'UNKNOWN',
                error: err.message
            };
        }
    }

    /**
     * Adds persistent calculated column by rebuilding table
     */
    async addColumnExpression(columnName, sqlExpr) {
        if (!this.isReady()) throw new Error('DuckDB engine not initialized');
        const sanitizedExpr = sanitizeSqlDivision(sqlExpr);
        const tableIdent = formatTableIdent(this.tableName);
        const sql = `CREATE OR REPLACE TABLE ${tableIdent} AS SELECT *, TRY(${sanitizedExpr}) AS ${quoteIdent(columnName)} FROM ${tableIdent};`;
        await this.query(sql);
        this.hasTable = true;
    }

    /**
     * Fast Top-N aggregation for Sankey flow charts with residual rollup
     */
    async aggregateSankeyFlows(srcCol, tgtCol, valCol = null, aggFunc = 'sum', limit = 50) {
        if (!this.isReady()) return null;

        let sqlVal;
        if (!valCol) {
            sqlVal = 'COUNT(*)';
        } else {
            const safeVal = quoteIdent(valCol);
            switch (aggFunc) {
                case 'count':
                    sqlVal = 'COUNT(*)';
                    break;
                case 'mean':
                    sqlVal = `AVG(TRY_CAST(${safeVal} AS DOUBLE))`;
                    break;
                case 'min':
                    sqlVal = `MIN(TRY_CAST(${safeVal} AS DOUBLE))`;
                    break;
                case 'max':
                    sqlVal = `MAX(TRY_CAST(${safeVal} AS DOUBLE))`;
                    break;
                case 'none':
                    sqlVal = `FIRST(TRY_CAST(${safeVal} AS DOUBLE))`;
                    break;
                case 'sum':
                default:
                    sqlVal = `SUM(TRY_CAST(${safeVal} AS DOUBLE))`;
                    break;
            }
        }

        const safeSrc = quoteIdent(srcCol);
        const safeTgt = quoteIdent(tgtCol);

        const sql = `
            WITH ranked_flows AS (
                SELECT 
                    ${safeSrc}::VARCHAR AS source,
                    ${safeTgt}::VARCHAR AS target,
                    COALESCE(${sqlVal}, 0) AS value,
                    ROW_NUMBER() OVER (ORDER BY COALESCE(${sqlVal}, 0) DESC) as rnk
                FROM ${formatTableIdent(this.tableName)}
                WHERE ${safeSrc} IS NOT NULL AND ${safeTgt} IS NOT NULL
                GROUP BY 1, 2
                HAVING COALESCE(${sqlVal}, 0) > 0
            )
            SELECT source, target, value, rnk
            FROM ranked_flows;
        `;

        const table = await this.conn.query(sql);
        const rows = tableToObjects(table);

        const topFlows = [];
        let remainingSum = 0;
        let totalFlows = rows.length;

        rows.forEach(r => {
            const val = typeof r.value === 'number' ? r.value : parseFloat(r.value) || 0;
            if (val <= 0) return;
            if (r.rnk <= limit) {
                topFlows.push({
                    source: String(r.source),
                    target: String(r.target),
                    value: val
                });
            } else {
                remainingSum += val;
            }
        });

        return {
            topFlows,
            remainingSum,
            totalFlows
        };
    }

    /**
     * Compute statistics for a single column (returns stats object) or list/null (returns column map)
     */
    async getStatistics(colOrCols = null) {
        if (!this.isReady()) return null;

        const queryColStats = async (col) => {
            const safeCol = quoteIdent(col);
            const sql = `
                SELECT 
                    COUNT(*) as total_count,
                    COUNT(${safeCol}) as non_null_count,
                    COUNT(DISTINCT ${safeCol}) as unique_count,
                    TRY_CAST(AVG(TRY_CAST(${safeCol} AS DOUBLE)) AS DOUBLE) as mean_val,
                    TRY_CAST(STDDEV(TRY_CAST(${safeCol} AS DOUBLE)) AS DOUBLE) as std_val,
                    TRY_CAST(MIN(TRY_CAST(${safeCol} AS DOUBLE)) AS DOUBLE) as min_val,
                    TRY_CAST(MEDIAN(TRY_CAST(${safeCol} AS DOUBLE)) AS DOUBLE) as median_val,
                    TRY_CAST(MAX(TRY_CAST(${safeCol} AS DOUBLE)) AS DOUBLE) as max_val
                FROM ${formatTableIdent(this.tableName)};
            `;
            const table = await this.conn.query(sql);
            return tableToObjects(table)[0];
        };

        if (typeof colOrCols === 'string') {
            return await queryColStats(colOrCols);
        }

        const targetCols = (Array.isArray(colOrCols) && colOrCols.length > 0)
            ? colOrCols.filter(Boolean)
            : (await this.getSchema()).map(c => c.name).filter(c => !isInternalColumn(c));

        const results = {};
        for (const col of targetCols) {
            results[col] = await queryColStats(col);
        }
        return results;
    }

    /**
     * Compute Pearson correlation between two numeric columns
     */
    async calculateCorrelation(colA, colB) {
        if (!this.isReady()) return null;
        const safeA = quoteIdent(colA);
        const safeB = quoteIdent(colB);

        const sql = `
            SELECT CORR(TRY_CAST(${safeA} AS DOUBLE), TRY_CAST(${safeB} AS DOUBLE)) as corr
            FROM ${formatTableIdent(this.tableName)}
            WHERE ${safeA} IS NOT NULL AND ${safeB} IS NOT NULL;
        `;

        const table = await this.conn.query(sql);
        const res = tableToObjects(table)[0];
        return res ? res.corr : null;
    }

    /**
     * Execute SQL and return formatted JSON string for agent observations
     */
    async executeSQL(sql, limit = 100) {
        if (!this.isReady()) throw new Error("DuckDB dataset table not ready.");
        const table = await this.conn.query(sql.trim());
        const rows = tableToObjects(table, limit);
        const totalRows = table?.numRows ?? rows.length;
        if (totalRows === 0 || rows.length === 0) {
            return "Query executed successfully. 0 rows returned.";
        }
        const note = totalRows > limit ? `\n[Showing first ${limit} of ${totalRows} rows]` : '';
        return JSON.stringify(rows, null, 2) + note;
    }

    /**
     * Comprehensive dataset health audit across 100% of rows
     */
    async auditDataset() {
        if (!this.isReady()) return "Error: Dataset not loaded in DuckDB.";
        try {
            const schema = await this.getSchema();
            const rowCount = await this.getRowCount();
            if (rowCount === 0) return "Dataset is empty.";

            const tableIdent = formatTableIdent(this.tableName);
            const lines = [`DataHealthReport: ${rowCount} rows x ${schema.length} cols [DuckDB-Wasm 100% Data]`];

            // 1. Missingness across all columns
            const missingExpressions = schema.map(col => {
                const safe = quoteIdent(col.name);
                return `SUM(CASE WHEN ${safe} IS NULL THEN 1 ELSE 0 END)::DOUBLE / COUNT(*)::DOUBLE as ${quoteIdent('miss_' + col.name)}`;
            }).join(', ');
            const missRes = (await this.queryRows(`SELECT ${missingExpressions} FROM ${tableIdent};`))[0] || {};

            schema.forEach(col => {
                const frac = missRes[`miss_${col.name}`] || 0;
                if (frac > 0) {
                    const flag = frac > 0.30 ? " FLAG >30% missing" : "";
                    lines.push(`- missing ${col.name}: ${(frac * 100).toFixed(1)}%${flag}`);
                }
            });

            // 2. Numeric and categorical column checks
            for (const col of schema) {
                const typeStr = (col.type || '').toUpperCase();
                const isNumeric = typeStr.includes('INT') || typeStr.includes('FLOAT') || typeStr.includes('DOUBLE') || typeStr.includes('DECIMAL') || typeStr.includes('REAL');
                const safe = quoteIdent(col.name);

                if (isNumeric) {
                    const numSql = `
                        SELECT 
                            COUNT(DISTINCT ${safe}) as nunique,
                            AVG(TRY_CAST(${safe} AS DOUBLE)) as mean_val,
                            MEDIAN(TRY_CAST(${safe} AS DOUBLE)) as median_val,
                            STDDEV(TRY_CAST(${safe} AS DOUBLE)) as std_val,
                            SUM(CASE WHEN ${safe} = 0 THEN 1 ELSE 0 END)::DOUBLE / COUNT(*)::DOUBLE as zero_share
                        FROM ${tableIdent}
                        WHERE ${safe} IS NOT NULL;
                    `;
                    const stat = (await this.queryRows(numSql))[0] || {};
                    const std = stat.std_val || 0;
                    const skew = std ? ((stat.mean_val - stat.median_val) / std) : 0;
                    const extra = [];
                    if (Math.abs(skew) > 1) extra.push(`skew=${skew.toFixed(2)}, prefer median/log`);
                    if (stat.zero_share > 0.2) extra.push(`${(stat.zero_share * 100).toFixed(0)}% zeros`);
                    if (stat.nunique <= 1) extra.push("constant");
                    if (extra.length > 0) {
                        lines.push(`- numeric ${col.name}: ${extra.join('; ')}`);
                    }
                } else {
                    const catSql = `SELECT COUNT(DISTINCT ${safe}) as nunique FROM ${tableIdent} WHERE ${safe} IS NOT NULL;`;
                    const nunique = Number((await this.queryRows(catSql))[0]?.nunique || 0);
                    if (nunique > 50) {
                        lines.push(`- high-cardinality ${col.name}: k=${nunique}, avoid raw grouping`);
                    } else if (nunique <= 1) {
                        lines.push(`- constant ${col.name}: single value`);
                    }
                }

                // ID-like column check
                const lower = col.name.toLowerCase();
                if (lower.includes('id') || lower.includes('code') || lower.includes('zip') || lower.includes('phone')) {
                    lines.push(`- id-like ${col.name}: do not average/sum`);
                }
            }

            return lines.join('\n');
        } catch (e) {
            return `Error auditing dataset: ${e.message}`;
        }
    }

    /**
     * Comprehensive dataset overview computed over 100% of rows
     */
    async summarizeDataset() {
        if (!this.isReady()) return "Dataset not loaded.";
        try {
            const schema = await this.getSchema();
            const rowCount = await this.getRowCount();
            if (schema.length === 0 || rowCount === 0) {
                return `=== DATASET OVERVIEW (${rowCount} rows × ${schema.length} columns) ===\nEmpty dataset.`;
            }
            const tableIdent = formatTableIdent(this.tableName);
            const lines = [`=== DATASET OVERVIEW (${rowCount} rows × ${schema.length} columns) [DuckDB-Wasm 100% Data] ===`];

            // Columns and missingness
            lines.push("\n[COLUMNS & DATA TYPES]");
            const missingExpressions = schema.map(col => {
                const safe = quoteIdent(col.name);
                return `COUNT(${safe}) as ${quoteIdent('non_null_' + col.name)}, SUM(CASE WHEN ${safe} IS NULL THEN 1 ELSE 0 END)::DOUBLE / NULLIF(COUNT(*), 0)::DOUBLE as ${quoteIdent('pct_null_' + col.name)}`;
            }).join(', ');

            const nullStats = (await this.queryRows(`SELECT ${missingExpressions} FROM ${tableIdent};`))[0] || {};
            schema.forEach(col => {
                const nonNull = nullStats[`non_null_${col.name}`] || 0;
                const pctNull = (nullStats[`pct_null_${col.name}`] || 0) * 100;
                const nullStr = pctNull > 0 ? ` (${pctNull.toFixed(1)}% missing)` : "";
                lines.push(`- ${col.name}: ${col.type} | ${nonNull}/${rowCount} non-null${nullStr}`);
            });

            // Numeric summary
            const numericCols = schema.filter(col => {
                const t = (col.type || '').toUpperCase();
                return t.includes('INT') || t.includes('FLOAT') || t.includes('DOUBLE') || t.includes('DECIMAL') || t.includes('REAL');
            });

            if (numericCols.length > 0) {
                lines.push("\n[NUMERIC SUMMARY (100% of rows)]");
                for (const col of numericCols) {
                    const safe = quoteIdent(col.name);
                    const statSql = `
                        SELECT 
                            COUNT(${safe}) as count,
                            ROUND(AVG(${safe})::DOUBLE, 2) as mean,
                            ROUND(STDDEV(${safe})::DOUBLE, 2) as std,
                            ROUND(MIN(${safe})::DOUBLE, 2) as min,
                            ROUND(QUANTILE_CONT(${safe}, 0.25)::DOUBLE, 2) as "25%",
                            ROUND(MEDIAN(${safe})::DOUBLE, 2) as "50%",
                            ROUND(QUANTILE_CONT(${safe}, 0.75)::DOUBLE, 2) as "75%",
                            ROUND(MAX(${safe})::DOUBLE, 2) as max
                        FROM ${tableIdent};
                    `;
                    const s = (await this.queryRows(statSql))[0];
                    if (s) {
                        lines.push(`${col.name}: count=${s.count}, mean=${s.mean}, std=${s.std}, min=${s.min}, 25%=${s['25%']}, 50%=${s['50%']}, 75%=${s['75%']}, max=${s.max}`);
                    }
                }
            }

            // Categorical summary
            const catCols = schema.filter(col => !numericCols.includes(col));
            if (catCols.length > 0) {
                lines.push("\n[CATEGORICAL SUMMARY]");
                const catCap = 30;
                for (const col of catCols.slice(0, catCap)) {
                    const safe = quoteIdent(col.name);
                    const topRows = await this.queryRows(`
                        SELECT ${safe} as val, COUNT(*) as cnt
                        FROM ${tableIdent}
                        WHERE ${safe} IS NOT NULL
                        GROUP BY 1
                        ORDER BY cnt DESC
                        LIMIT 3;
                    `);
                    const nunique = Number((await this.queryRows(`SELECT COUNT(DISTINCT ${safe}) as cnt FROM ${tableIdent};`))[0]?.cnt || 0);
                    const topStr = topRows.map(r => `${r.val}: ${r.cnt}`).join(', ');
                    lines.push(`- ${col.name} (k=${nunique} unique): top [${topStr}]`);
                }
                if (catCols.length > catCap) {
                    lines.push(`... and ${catCols.length - catCap} more categorical column(s) omitted.`);
                }
            }

            // Sample data preview
            const sampleRows = await this.queryRows(`SELECT * FROM ${tableIdent} LIMIT 5;`);
            lines.push("\n[SAMPLE DATA (first 5 rows)]");
            lines.push(JSON.stringify(sampleRows, null, 2));

            return lines.join('\n');
        } catch (e) {
            return `Error generating summary: ${e.message}`;
        }
    }

    /**
     * Clear tables and memory
     */
    async clear() {
        if (this.conn && this.hasTable) {
            try {
                await this.conn.query(`DROP TABLE IF EXISTS ${formatTableIdent(this.tableName)};`);
            } catch (e) { }
            this.hasTable = false;
        }
        if (this.db && this.lastFileName) {
            try {
                await this.db.dropFile(this.lastFileName);
            } catch (e) { }
            this.lastFileName = null;
        }
    }
}

// Global singleton instance
export const duckdbEngine = new DuckDBEngine();
