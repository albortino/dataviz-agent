/**
 * Data Transformation & Analytical Utilities
 * Handles type detection, value parsing, aggregation, and full CSV processing.
 */

import { duckdbEngine, tableToObjects } from './duckdb-engine.js';
import { isInternalColumn } from './studio-utils.js';

export const detectType = (value) => {
    if (value === null || value === undefined) return 'String';
    const cleanVal = String(value).trim();
    if (!cleanVal) return 'String';

    if (cleanVal.toLowerCase() === 'true' || cleanVal.toLowerCase() === 'false') return 'Boolean';

    // Time-only detection (e.g. 14:30, 14:30:00, 2:30 PM, 02:30:15 am)
    if (/^\d{1,2}:\d{2}(:\d{2})?(\.\d+)?(\s?[APap][Mm])?$/.test(cleanVal)) {
        return 'Time';
    }

    // Date or DateTime detection
    if (cleanVal.length >= 6 && /[\/\-\.]/.test(cleanVal) && !isNaN(Date.parse(cleanVal))) {
        const sepCount = (cleanVal.match(/[\/\-\.]/g) || []).length;
        if (sepCount >= 2) {
            if (/:/.test(cleanVal)) {
                return 'DateTime';
            }
            return 'Date';
        }
    }

    const numberClean = cleanVal.replace(/[^0-9,.-]/g, '');
    if (numberClean.length > 0 && /\d/.test(numberClean)) {
        return 'Number';
    }

    return 'String';
};

export const parseValue = (value, type, decimalSeparator = 'auto') => {
    if (value === null || value === undefined || value === '') return null;

    if (type === 'Number') {
        let v = value.toString().replace(/[^0-9,.-]/g, '');
        if (!v) return null;

        if (decimalSeparator === '.') {
            v = v.replace(/,/g, '');
        } else if (decimalSeparator === ',') {
            v = v.replace(/\./g, '').replace(',', '.');
        } else {
            if (v.includes(',') && v.includes('.')) {
                if (v.lastIndexOf(',') > v.lastIndexOf('.')) {
                    v = v.replace(/\./g, '').replace(',', '.');
                } else {
                    v = v.replace(/,/g, '');
                }
            } else if (v.includes(',')) {
                const parts = v.split(',');
                const lastPart = parts[parts.length - 1];
                if (parts.length > 1 && lastPart.length === 3) {
                    v = v.replace(/,/g, '');
                } else {
                    v = v.replace(',', '.');
                }
            } else if (v.includes('.')) {
                if ((v.match(/\./g) || []).length > 1) {
                    v = v.replace(/\./g, '');
                }
            }
        }
        return parseFloat(v);
    }

    if (type === 'Date') {
        const parsed = new Date(value);
        if (isNaN(parsed.getTime())) return value;
        // Store standardized YYYY-MM-DD string so table visualization works cleanly
        const year = parsed.getFullYear();
        const month = String(parsed.getMonth() + 1).padStart(2, '0');
        const day = String(parsed.getDate()).padStart(2, '0');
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
    const numVals = values.map(v => {
        const n = parseFloat(v);
        return isNaN(n) ? 0 : n;
    });

    switch (func) {
        case 'none':
            return numVals.length > 0 ? numVals[0] : 0;
        case 'sum':
            return numVals.reduce((acc, v) => acc + v, 0);
        case 'mean':
            return numVals.length > 0 ? numVals.reduce((acc, v) => acc + v, 0) / numVals.length : 0;
        case 'min':
            return numVals.length > 0 ? Math.min(...numVals) : 0;
        case 'max':
            return numVals.length > 0 ? Math.max(...numVals) : 0;
        case 'count':
        default:
            return values.length;
    }
};

export const processFullCSV = async (file, config, onLoadingChange) => {
    if (typeof onLoadingChange === 'function') onLoadingChange(true);

    // 1. Primary Engine: DuckDB-Wasm in Web Worker
    try {
        await duckdbEngine.loadCSV(file, {
            delimiter: config.delimiter,
            decimalSeparator: config.decimalSeparator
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
    return new Promise((resolve, reject) => {
        if (!window.Papa) {
            reject(new Error("PapaParse library is not loaded"));
            return;
        }
        window.Papa.parse(file, {
            header: true,
            skipEmptyLines: true,
            delimiter: config.delimiter,
            complete: (results) => {
                const selectedCols = config.selectedColumns || (config.types ? Object.keys(config.types) : []);
                const rawData = results.data || [];
                const len = rawData.length;
                const processedData = new Array(len);
                for (let i = 0; i < len; i++) {
                    const row = rawData[i];
                    const newRow = {};
                    for (let j = 0; j < selectedCols.length; j++) {
                        const col = selectedCols[j];
                        const type = (config.types && config.types[col]) || 'String';
                        newRow[col] = parseValue(row[col], type, config.decimalSeparator);
                    }
                    processedData[i] = newRow;
                }
                results.data = null;
                resolve({ rows: processedData, alreadyInDuckDB: false });
            },
            error: (error) => reject(error),
        });
    });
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

    const flowAgg = {};
    data.forEach(row => {
        let s = String(row[sourceCol] ?? '').trim();
        let t = String(row[targetCol] ?? '').trim();
        if (!s || !t) return;

        if (shouldDisambiguate) {
            s = `${s} (${sourceCol})`;
            t = `${t} (${targetCol})`;
        }

        const key = `${s}___${t}`;
        let val = 1;
        if (valCol && row[valCol] !== undefined && row[valCol] !== null) {
            const parsed = parseFloat(row[valCol]);
            val = isNaN(parsed) ? 1 : Math.max(0, parsed);
        }
        if (!flowAgg[key]) flowAgg[key] = [];
        flowAgg[key].push(val);
    });

    const flows = Object.entries(flowAgg).map(([key, vals]) => {
        const [source, target] = key.split('___');
        const computedVal = aggFunc === 'none' ? (vals[0] ?? 1) : aggregateValues(vals, aggFunc);
        return { source, target, value: Math.round(computedVal * 100) / 100 };
    }).filter(f => f.value > 0);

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

        for (let r = 0; r < Math.min(totalRows, 50); r++) {
            const val = data[r][col];
            if (val !== null && val !== undefined && val !== '') {
                colTypes[col] = detectType(val);
                break;
            }
        }
        if (!colTypes[col]) colTypes[col] = 'String';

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

