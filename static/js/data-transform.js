/**
 * Data Transformation & Analytical Utilities
 * Handles type detection, value parsing, aggregation, and full CSV processing.
 */

import { duckdbEngine, tableToObjects } from './duckdb-engine.js';
import { isInternalColumn } from './studio-utils.js';

const CURRENCY_OR_PCT_START = /^[$€£¥₹%]/;
const CURRENCY_OR_PCT_END = /[$€£¥₹%]$/;

/**
 * Strictly parse a numeric value. Rejects mixed alphanumeric strings (e.g. `product_1`),
 * multi-hyphen tokens, and IP/version strings (e.g. `192.168.1.1`, `v2.1`), while supporting
 * both `.` and `,` decimal separators and common currency/percent formatting.
 */
export const parseNumericValue = (value, decimalSeparator = 'auto') => {
    if (value === null || value === undefined || typeof value === 'boolean') return null;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;

    let s = String(value).trim();
    if (!s) return null;

    let sign = '';
    if (s[0] === '+' || s[0] === '-') {
        sign = s[0];
        s = s.slice(1).trimStart();
    }

    let strippedLeadingSymbol = false;
    if (CURRENCY_OR_PCT_START.test(s)) {
        strippedLeadingSymbol = true;
        s = s.slice(1).trimStart();
        if (!sign && (s[0] === '+' || s[0] === '-')) {
            sign = s[0];
            s = s.slice(1).trimStart();
        }
    }
    if (!strippedLeadingSymbol && CURRENCY_OR_PCT_END.test(s)) {
        s = s.slice(0, -1).trimEnd();
    }
    if (!s) return null;

    s = s.replace(/[\u00A0\u202F]/g, ' ');
    if (s.includes(' ')) {
        if (!/^\d{1,3}(?: \d{3})+(?:[.,]\d+)?(?:[eE][+-]?\d+)?$/.test(s)) return null;
        s = s.replace(/ /g, '');
    }

    let normalized = null;
    if (decimalSeparator === '.') {
        if (/^(?:\d+(?:\.\d+)?|\.\d+|\d{1,3}(?:,\d{3})+(?:\.\d+)?)(?:[eE][+-]?\d+)?$/.test(s)) {
            normalized = s.replace(/,/g, '');
        }
    } else if (decimalSeparator === ',') {
        if (/^(?:\d+(?:,\d+)?|,\d+|\d{1,3}(?:\.\d{3})+(?:,\d+)?)(?:[eE][+-]?\d+)?$/.test(s)) {
            normalized = s.replace(/\./g, '').replace(',', '.');
        }
    } else {
        const hasComma = s.includes(',');
        const hasDot = s.includes('.');
        if (hasComma && hasDot) {
            if (s.lastIndexOf(',') > s.lastIndexOf('.')) {
                if (/^\d{1,3}(?:\.\d{3})+,\d+(?:[eE][+-]?\d+)?$/.test(s)) {
                    normalized = s.replace(/\./g, '').replace(',', '.');
                }
            } else if (/^\d{1,3}(?:,\d{3})+\.\d+(?:[eE][+-]?\d+)?$/.test(s)) {
                normalized = s.replace(/,/g, '');
            }
        } else if (hasComma) {
            const commaCount = (s.match(/,/g) || []).length;
            if (commaCount > 1) {
                if (/^\d{1,3}(?:,\d{3})+$/.test(s)) normalized = s.replace(/,/g, '');
            } else if (/^[1-9]\d{0,2},\d{3}$/.test(s)) {
                normalized = s.replace(/,/g, '');
            } else if (/^\d*,\d+(?:[eE][+-]?\d+)?$/.test(s)) {
                normalized = s.replace(',', '.');
            }
        } else if (hasDot) {
            const dotCount = (s.match(/\./g) || []).length;
            if (dotCount > 1) {
                if (/^\d{1,3}(?:\.\d{3})+$/.test(s)) normalized = s.replace(/\./g, '');
            } else if (/^(?:\d+\.\d+|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) {
                normalized = s;
            }
        } else if (/^\d+(?:[eE][+-]?\d+)?$/.test(s)) {
            normalized = s;
        }
    }

    if (!normalized) return null;
    const num = Number((sign === '-' ? '-' : '') + normalized);
    return Number.isFinite(num) ? num : null;
};

export const detectType = (value, decimalSeparator = 'auto') => {
    if (value === null || value === undefined) return 'String';
    const cleanVal = String(value).trim();
    if (!cleanVal) return 'String';

    if (cleanVal.toLowerCase() === 'true' || cleanVal.toLowerCase() === 'false') return 'Boolean';

    // Time-only detection (e.g. 14:30, 14:30:00, 2:30 PM, 02:30:15 am)
    if (/^\d{1,2}:\d{2}(:\d{2})?(\.\d+)?(\s?[APap][Mm])?$/.test(cleanVal)) {
        return 'Time';
    }

    // Preserve leading-zero identifiers (ZIP codes, IDs) as String.
    if (/^[+-]?0\d+$/.test(cleanVal)) return 'String';

    // Date or DateTime detection (strict calendar-like formats so version strings stay String).
    const looksLikeDate = /^(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[/.\-]\d{1,2}[/.\-]\d{4})(?:[T\s]\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(cleanVal);
    if (looksLikeDate && !isNaN(Date.parse(cleanVal))) {
        return /:/.test(cleanVal) ? 'DateTime' : 'Date';
    }

    if (parseNumericValue(cleanVal, decimalSeparator) !== null) {
        return 'Number';
    }

    return 'String';
};

/**
 * Infer a single column's type across up to 50 non-empty sample values.
 * Any categorical/string value mixed with numbers keeps the column as 'String'.
 */
export const detectColumnType = (values = [], decimalSeparator = 'auto') => {
    const detected = [];
    for (const val of values) {
        if (val === null || val === undefined) continue;
        if (typeof val === 'string' && !val.trim()) continue;
        detected.push(detectType(val, decimalSeparator));
        if (detected.length >= 50) break;
    }
    if (detected.length === 0) return 'String';

    const unique = new Set(detected);
    if (unique.size === 1) return detected[0];
    if ([...unique].every(t => t === 'Date' || t === 'DateTime')) return 'DateTime';
    return 'String';
};

export const parseValue = (value, type, decimalSeparator = 'auto') => {
    if (value === null || value === undefined || value === '') return null;

    if (type === 'Number') {
        return parseNumericValue(value, decimalSeparator);
    }

    if (type === 'Date') {
        const raw = String(value).trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
        const parsed = new Date(value);
        if (isNaN(parsed.getTime())) return value;
        // Use UTC getters for ISO strings to prevent timezone off-by-one day shift.
        const useUtc = /^\d{4}-\d{2}-\d{2}(?:[T\s]|$)/.test(raw);
        const year = useUtc ? parsed.getUTCFullYear() : parsed.getFullYear();
        const month = String((useUtc ? parsed.getUTCMonth() : parsed.getMonth()) + 1).padStart(2, '0');
        const day = String(useUtc ? parsed.getUTCDate() : parsed.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
    }

    if (type === 'DateTime') {
        const parsed = new Date(value);
        return isNaN(parsed.getTime()) ? value : parsed.toISOString();
    }

    if (type === 'Time') {
        const clean = String(value).trim();
        return clean;
    }

    if (type === 'Boolean') return value.toString().toLowerCase() === 'true';
    return value;
};

export const aggregateValues = (values, func) => {
    if (!values || values.length === 0) return 0;
    if (func === 'count' || func === undefined || func === null) {
        return values.length;
    }

    const numVals = [];
    for (let i = 0; i < values.length; i++) {
        const raw = values[i];
        if (raw === null || raw === undefined || raw === '') continue;
        const n = typeof raw === 'number' ? raw : parseFloat(raw);
        if (Number.isFinite(n)) numVals.push(n);
    }
    if (numVals.length === 0) return 0;

    switch (func) {
        case 'none':
            return numVals[0];
        case 'sum': {
            let total = 0;
            for (let i = 0; i < numVals.length; i++) total += numVals[i];
            return total;
        }
        case 'mean': {
            let total = 0;
            for (let i = 0; i < numVals.length; i++) total += numVals[i];
            return total / numVals.length;
        }
        case 'min': {
            let minVal = numVals[0];
            for (let i = 1; i < numVals.length; i++) if (numVals[i] < minVal) minVal = numVals[i];
            return minVal;
        }
        case 'max': {
            let maxVal = numVals[0];
            for (let i = 1; i < numVals.length; i++) if (numVals[i] > maxVal) maxVal = numVals[i];
            return maxVal;
        }
        default:
            return values.length;
    }
};

export const processFullCSV = async (file, config = {}, onLoadingChange) => {
    if (typeof onLoadingChange === 'function') onLoadingChange(true);
    const decimalSeparator = config.decimalSeparator || 'auto';
    try {
        // 1. Primary Engine: DuckDB-Wasm in Web Worker
        try {
            await duckdbEngine.loadCSV(file, {
                delimiter: config.delimiter,
                decimalSeparator,
                types: config.types,
                selectedColumns: config.selectedColumns,
                inferTypes: (sampleRows, cols) => Object.fromEntries(
                    cols.map(c => [c, detectColumnType(sampleRows.map(r => r[c]), decimalSeparator)])
                )
            });

            const selectedCols = config.selectedColumns || (config.types ? Object.keys(config.types) : null);
            const safeSelect = (selectedCols && selectedCols.length > 0)
                ? selectedCols.map(c => `"${c.replace(/"/g, '""')}"`).join(', ')
                : '*';

            const table = await duckdbEngine.query(`SELECT ${safeSelect} FROM dataset;`);
            const processedData = tableToObjects(table);
            return { rows: processedData, alreadyInDuckDB: true };
        } catch (err) {
            console.warn('[DuckDB] Failed to load into DuckDB-Wasm, falling back to PapaParse:', err);
        }

        // 2. Fallback Engine: PapaParse
        return await new Promise((resolve, reject) => {
            if (!window.Papa) {
                reject(new Error("PapaParse library is not loaded"));
                return;
            }
            window.Papa.parse(file, {
                header: true,
                skipEmptyLines: true,
                delimiter: config.delimiter,
                complete: (results) => {
                    const rawData = results.data || [];
                    const fields = results.meta?.fields || (rawData[0] ? Object.keys(rawData[0]) : []);
                    const selectedCols = config.selectedColumns
                        || (config.types ? Object.keys(config.types) : fields);
                    const sampleSlice = rawData.slice(0, 500);
                    const inferredTypes = config.types || Object.fromEntries(
                        selectedCols.map(c => [c, detectColumnType(sampleSlice.map(r => r[c]), decimalSeparator)])
                    );
                    const len = rawData.length;
                    const processedData = new Array(len);
                    for (let i = 0; i < len; i++) {
                        const row = rawData[i];
                        const newRow = {};
                        for (let j = 0; j < selectedCols.length; j++) {
                            const col = selectedCols[j];
                            const type = inferredTypes[col] || 'String';
                            newRow[col] = parseValue(row[col], type, decimalSeparator);
                        }
                        processedData[i] = newRow;
                    }
                    results.data = null;
                    resolve({ rows: processedData, alreadyInDuckDB: false });
                },
                error: (error) => reject(error),
            });
        });
    } finally {
        if (typeof onLoadingChange === 'function') onLoadingChange(false);
    }
};

/**
 * Aggregates two-column relational flow pairs (source -> target) with optional disambiguation and metric aggregation.
 */
export function aggregateFlows(data, { sourceCol, targetCol, valCol, aggFunc = 'sum', disambiguate = true, limit = 50 } = {}) {
    if (!data || !sourceCol || !targetCol || sourceCol === targetCol) return [];

    const srcValues = new Set();
    const tgtValues = new Set();
    data.forEach(row => {
        const s = String(row[sourceCol] ?? '').trim();
        const t = String(row[targetCol] ?? '').trim();
        if (s) srcValues.add(s);
        if (t) tgtValues.add(t);
    });

    const hasOverlap = Array.from(srcValues).some(v => tgtValues.has(v));
    const shouldDisambiguate = disambiguate && hasOverlap;

    const flowAgg = new Map();
    data.forEach(row => {
        let s = String(row[sourceCol] ?? '').trim();
        let t = String(row[targetCol] ?? '').trim();
        if (!s || !t) return;

        if (shouldDisambiguate) {
            s = `${s} (${sourceCol})`;
            t = `${t} (${targetCol})`;
        }

        let val = 1;
        if (valCol) {
            if (row[valCol] === undefined || row[valCol] === null || row[valCol] === '') return;
            const parsed = parseFloat(row[valCol]);
            if (!Number.isFinite(parsed)) return;
            val = Math.max(0, parsed);
        }

        let targets = flowAgg.get(s);
        if (!targets) {
            targets = new Map();
            flowAgg.set(s, targets);
        }
        let bucket = targets.get(t);
        if (!bucket) {
            bucket = [];
            targets.set(t, bucket);
        }
        bucket.push(val);
    });

    const flows = [];
    for (const [source, targets] of flowAgg.entries()) {
        for (const [target, vals] of targets.entries()) {
            const computedVal = aggFunc === 'none' ? (vals[0] ?? 0) : aggregateValues(vals, aggFunc);
            if (computedVal > 0) {
                flows.push({ source, target, value: computedVal });
            }
        }
    }

    flows.sort((a, b) => b.value - a.value);
    return typeof limit === 'number' && limit > 0 ? flows.slice(0, limit) : flows;
}

/**
 * Analyzes dataset columns to determine initial categorical and numeric axis selections,
 * and detects whether any unique ID column exists (distinct values = total rows).
 */
export function getInitialViewColumns(data) {
    if (!data || data.length === 0) {
        return {
            hasIdColumn: false,
            idColumns: [],
            categoricalCol: '',
            numericCol: '',
            categoricalCols: [],
            numericCols: []
        };
    }

    const totalRows = data.length;
    const cols = Object.keys(data[0] || {}).filter(c => !isInternalColumn(c));

    if (cols.length === 0) {
        return {
            hasIdColumn: false,
            idColumns: [],
            categoricalCol: '',
            numericCol: '',
            categoricalCols: [],
            numericCols: []
        };
    }

    const idCols = [];
    const colDistinctCounts = {};
    const colTypes = {};

    const isIdName = c => /^(id|_id|uuid|guid|pk|index|row_id|key|code)$/i.test(c) || /(_id|Id|ID)$/.test(c);
    const isMeasureName = c => /qty|quantity|count|amount|total|volume|sales|revenue|profit|salary|price|cost|weight|height|duration|rate|percent|score|value|val|sum/i.test(c);

    cols.forEach(col => {
        let isUnique = totalRows > 1;
        const seen = new Set();
        for (let i = 0; i < totalRows; i++) {
            const v = data[i][col];
            if (v === null || v === undefined || v === '') {
                isUnique = false;
            } else if (seen.has(v)) {
                isUnique = false;
            } else {
                seen.add(v);
            }
        }
        colDistinctCounts[col] = seen.size;

        colTypes[col] = detectColumnType(
            data.slice(0, 50).map(r => r[col])
        );

        const isNumeric = colTypes[col] === 'Number';
        const isStrictId = isUnique && seen.size === totalRows && (
            isIdName(col) ||
            (!isNumeric && !isMeasureName(col)) ||
            (isNumeric && isIdName(col))
        );

        if (isStrictId) {
            idCols.push(col);
        }
    });

    const hasIdColumn = idCols.length > 0;
    const numericCols = cols.filter(c => colTypes[c] === 'Number');

    const nonIdCols = cols.filter(c => !idCols.includes(c));

    const scoredCategoricals = (nonIdCols.length > 0 ? nonIdCols : cols).map(c => {
        const type = colTypes[c];
        const distinct = colDistinctCounts[c] || 0;
        let score = 0;

        if (type === 'String' || type === 'Boolean') {
            score += 100;
            if (distinct >= 2 && distinct <= 30) score += 50;
            else if (distinct <= 100) score += 25;
            else if (distinct > 500) score -= 30;
        } else if (type === 'Date' || type === 'DateTime' || type === 'Time') {
            score += 60;
            if (distinct <= 50) score += 20;
        } else if (type === 'Number') {
            if (distinct >= 2 && distinct <= 20 && distinct < totalRows) {
                score += 40;
            } else {
                score -= 50;
            }
        }

        if (isIdName(c)) score -= 60;
        if (idCols.includes(c)) score -= 200;

        return { col: c, score, distinct, type };
    });

    scoredCategoricals.sort((a, b) => b.score - a.score);

    const categoricalCol = scoredCategoricals[0]?.col || cols[0];

    const validNumeric = numericCols.filter(c => !idCols.includes(c) || numericCols.length === 1);
    let numericCol = validNumeric.find(c => c !== categoricalCol) || validNumeric[0];
    if (!numericCol) {
        numericCol = cols.find(c => c !== categoricalCol && !idCols.includes(c)) || cols.find(c => c !== categoricalCol) || cols[0];
    }

    return {
        hasIdColumn,
        idColumns: idCols,
        categoricalCol,
        numericCol,
        categoricalCols: scoredCategoricals.map(s => s.col),
        numericCols
    };
}

export const isExcelFile = (file) => {
    if (!file) return false;
    const name = String(file.name || '').toLowerCase();
    if (/\.(xlsx|xls|xlsm|xlsb|ods)$/i.test(name)) return true;
    const mime = String(file.type || '').toLowerCase();
    return mime.includes('spreadsheetml') || mime === 'application/vnd.ms-excel' || mime.includes('opendocument.spreadsheet');
};

const pad2 = (n) => String(n).padStart(2, '0');

/**
 * Format an Excel cell value dynamically: Date-only -> YYYY-MM-DD, DateTime -> YYYY-MM-DD HH:mm:ss.
 */
export const formatExcelCell = (val) => {
    if (val === null || val === undefined) return '';
    if (val instanceof Date) {
        if (isNaN(val.getTime())) return '';
        const datePart = `${val.getFullYear()}-${pad2(val.getMonth() + 1)}-${pad2(val.getDate())}`;
        const hasTime = val.getHours() !== 0 || val.getMinutes() !== 0 || val.getSeconds() !== 0 || val.getMilliseconds() !== 0;
        if (!hasTime) return datePart;
        return `${datePart} ${pad2(val.getHours())}:${pad2(val.getMinutes())}:${pad2(val.getSeconds())}`;
    }
    if (typeof val === 'number') return Number.isFinite(val) ? String(val) : '';
    if (typeof val === 'boolean') return val ? 'true' : 'false';
    return String(val);
};

export const excelSheetToCsv = (sheet, xlsxLib = globalThis.XLSX) => {
    if (!sheet || !xlsxLib?.utils?.sheet_to_json) return '';
    const rows = xlsxLib.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '' });
    const lines = [];
    for (const row of rows) {
        if (!Array.isArray(row)) continue;
        const formatted = row.map(formatExcelCell);
        if (formatted.every(cell => cell === '')) continue;
        lines.push(formatted.map((cell) => (
            /[",\n\r]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell
        )).join(','));
    }
    return lines.join('\n');
};

export const readExcelWorkbook = async (file, xlsxLib = globalThis.XLSX) => {
    if (!xlsxLib?.read) {
        throw new Error('Excel parser library (SheetJS) is not loaded.');
    }
    let bytes;
    if (file instanceof Uint8Array) {
        bytes = file;
    } else if (file instanceof ArrayBuffer) {
        bytes = new Uint8Array(file);
    } else if (file && typeof file.arrayBuffer === 'function') {
        bytes = new Uint8Array(await file.arrayBuffer());
    } else {
        throw new Error('Unsupported Excel file input.');
    }
    const workbook = xlsxLib.read(bytes, { type: 'array', cellDates: true });
    const sheetNames = Array.isArray(workbook?.SheetNames) ? workbook.SheetNames : [];
    return { workbook, sheetNames };
};

export const excelWorkbookToCsvFile = (workbook, sheetName, originalFileName = 'workbook.xlsx', xlsxLib = globalThis.XLSX) => {
    const sheet = workbook?.Sheets?.[sheetName];
    if (!sheet) {
        throw new Error(`Sheet "${sheetName}" not found in workbook.`);
    }
    const csvText = excelSheetToCsv(sheet, xlsxLib);
    const baseName = String(originalFileName || 'workbook').replace(/\.(xlsx|xls|xlsm|xlsb|ods)$/i, '') || 'workbook';
    const isMultiSheet = Array.isArray(workbook.SheetNames) && workbook.SheetNames.length > 1;
    const csvFileName = isMultiSheet ? `${baseName} (${sheetName}).csv` : `${baseName}.csv`;
    return new File([csvText], csvFileName, { type: 'text/csv' });
};

/**
 * Returns true for string identifiers with leading zeros (e.g. "00123", "01").
 */
export const isLeadingZeroId = (value) =>
    typeof value === 'string' && /^0\d+$/.test(value.trim());

/**
 * Returns true if a column has at least one non-empty sampled value and every
 * sampled non-empty value is a Number (excluding leading-zero string IDs).
 */
export const isNumericColumn = (rows = [], col, sampleLimit = 50) => {
    let seen = 0;
    for (const row of rows) {
        const val = row?.[col];
        if (val === null || val === undefined) continue;
        if (typeof val === 'string' && !val.trim()) continue;
        if (isLeadingZeroId(val)) return false;
        if (detectType(val) !== 'Number') return false;
        seen++;
        if (seen >= sampleLimit) break;
    }
    return seen > 0;
};

