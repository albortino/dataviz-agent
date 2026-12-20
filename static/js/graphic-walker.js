/**
 * Graphic-Walker Manager Module
 * Embeds Tableau / Voyager-style automated visual data exploration
 * via @kanaries/graphic-walker with full drag-and-drop shelves,
 * data aggregations, intent compilation, and snapshot helpers.
 */

import { escapeHtml } from './studio-utils.js';

const NUMERIC_SQL_TYPE_RE = /INT|FLOAT|DOUBLE|DECIMAL|NUMERIC|REAL|NUMBER|BIGINT|SMALLINT|TINYINT|HUGEINT/;
const TEMPORAL_SQL_TYPE_RE = /DATE|TIME|TIMESTAMP/;
const GW_SYNTHETIC_FIDS = new Set(['gw_count_fid', 'gw_mea_key_fid']);
const GW_SHELF_KEYS = ['rows', 'columns', 'color', 'size', 'opacity', 'shape', 'theta', 'radius', 'details', 'text', 'filters'];

function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function classifySchemaField(entry) {
    const name = typeof entry === 'string' ? entry : entry?.name;
    const rawType = typeof entry === 'string' ? '' : String(entry?.type || '').toUpperCase();
    if (!name) return null;

    if (NUMERIC_SQL_TYPE_RE.test(rawType) || rawType === 'NUMBER') {
        return { fid: name, name, semanticType: 'quantitative', analyticType: 'measure', dataType: 'number' };
    }
    if (TEMPORAL_SQL_TYPE_RE.test(rawType) || rawType === 'DATETIME') {
        return { fid: name, name, semanticType: 'temporal', analyticType: 'dimension', dataType: 'datetime' };
    }
    return { fid: name, name, semanticType: 'nominal', analyticType: 'dimension', dataType: 'string' };
}

function normalizeGeom(mark) {
    if (!mark) return 'auto';
    const m = String(mark).toLowerCase();
    if (m === 'scatter' || m === 'circle') return 'point';
    return m;
}

/**
 * Compile a declarative Explorer intent against datasetSchema into a Graphic-Walker IChart[] spec.
 */
export function compileExplorerIntent(intent = {}, datasetSchema = []) {
    const fields = (Array.isArray(datasetSchema) ? datasetSchema : [])
        .map(classifySchemaField)
        .filter(Boolean);
    const fieldMap = new Map(fields.map(f => [f.name, f]));
    const skipped = new Set();

    const dimensions = fields.filter(f => f.analyticType === 'dimension').map(f => ({ ...f }));
    const measures = fields.filter(f => f.analyticType === 'measure').map(f => ({ ...f }));

    const aggName = intent?.aggregate === 'avg'
        ? 'mean'
        : (typeof intent?.aggregate === 'string' ? intent.aggregate : undefined);

    const resolveShelf = (colName, applyAgg = false) => {
        if (!colName) return [];
        const base = fieldMap.get(colName);
        if (!base) {
            skipped.add(colName);
            return [];
        }
        const item = { ...base };
        if (applyAgg && aggName && item.analyticType === 'measure') {
            item.aggName = aggName;
        }
        return [item];
    };

    const filters = [];
    if (Array.isArray(intent?.filters)) {
        for (const f of intent.filters) {
            const colName = f?.column || f?.field;
            if (!colName) continue;
            const base = fieldMap.get(colName);
            if (!base) {
                skipped.add(colName);
                continue;
            }
            const rule = f.rule || {
                type: f.operator || f.op || 'one of',
                value: f.values ?? (f.value !== undefined ? [f.value] : [])
            };
            filters.push({ ...base, rule });
        }
    }

    const chart = {
        visId: intent?.visId || 'vis-deep-link',
        name: intent?.name || intent?.title || 'Explorer View',
        encodings: {
            dimensions,
            measures,
            rows: resolveShelf(intent?.y, true),
            columns: resolveShelf(intent?.x, true),
            color: resolveShelf(intent?.color, false),
            size: resolveShelf(intent?.size, true),
            filters
        },
        config: {
            defaultAggregated: intent?.aggregate !== false,
            geoms: [normalizeGeom(intent?.mark)],
            coordSystem: intent?.coordSystem || 'generic'
        }
    };

    return {
        spec: [chart],
        skippedColumns: [...skipped]
    };
}

/**
 * Summarize active Graphic-Walker chart mark and encodings into readable chips.
 */
export function summarizeExplorerState(state, fallbackCols = []) {
    const rawSpec = state?.spec ?? state;
    const charts = Array.isArray(rawSpec) ? rawSpec : (rawSpec && typeof rawSpec === 'object' ? [rawSpec] : []);
    const chips = [];
    for (const chart of charts) {
        if (!chart || typeof chart !== 'object') continue;
        const geom = Array.isArray(chart.config?.geoms) ? chart.config.geoms[0] : null;
        if (geom && geom !== 'auto') chips.push(`Mark: ${geom}`);
        const enc = chart.encodings || {};
        const addShelf = (label, arr) => {
            if (!Array.isArray(arr)) return;
            for (const f of arr) {
                const name = f?.name || f?.fid || (typeof f === 'string' ? f : '');
                if (name && !String(name).startsWith('gw_')) chips.push(`${label}: ${name}`);
            }
        };
        addShelf('X', enc.columns);
        addShelf('Y', enc.rows);
        addShelf('Color', enc.color);
        if (Array.isArray(enc.filters)) {
            for (const flt of enc.filters) {
                const name = flt?.name || flt?.fid || flt?.column;
                if (name) chips.push(`Filter: ${name}`);
            }
        }
    }
    const unique = [...new Set(chips)].slice(0, 6);
    return unique.length > 0 ? unique : (Array.isArray(fallbackCols) ? fallbackCols.slice(0, 4) : []);
}

/**
 * Extract unique dataset column names referenced by a Graphic-Walker spec, snapshot, or intent.
 */
export function extractExplorerColumns(snapshotOrIntent) {
    if (!snapshotOrIntent || typeof snapshotOrIntent !== 'object') return [];
    const out = new Set();

    const addIntent = (intent) => {
        if (!intent || typeof intent !== 'object') return;
        for (const key of ['x', 'y', 'color', 'size']) {
            if (typeof intent[key] === 'string' && intent[key]) out.add(intent[key]);
        }
        if (Array.isArray(intent.filters)) {
            for (const f of intent.filters) {
                const col = f?.column || f?.field;
                if (typeof col === 'string' && col) out.add(col);
            }
        }
    };

    const addSpecs = (snap) => {
        if (!snap || typeof snap !== 'object') return;
        const gwSpecs = Array.isArray(snap)
            ? snap
            : (Array.isArray(snap.spec) ? snap.spec : (snap.encodings ? [snap] : null));
        if (!gwSpecs) return;
        for (const chart of gwSpecs) {
            const enc = chart?.encodings;
            if (!enc || typeof enc !== 'object') continue;
            for (const shelf of GW_SHELF_KEYS) {
                const entries = enc[shelf];
                if (!Array.isArray(entries)) continue;
                for (const entry of entries) {
                    if (!entry || typeof entry !== 'object') continue;
                    if (entry.fid && GW_SYNTHETIC_FIDS.has(entry.fid)) continue;
                    const col = entry.fid || entry.name || entry.column || entry.field;
                    if (typeof col === 'string' && col) out.add(col);
                }
            }
        }
    };

    addIntent(snapshotOrIntent);
    addIntent(snapshotOrIntent.intent);
    addSpecs(snapshotOrIntent);
    addSpecs(snapshotOrIntent.snapshot);
    addSpecs(snapshotOrIntent.state);
    return [...out];
}

/**
 * Rewrite Graphic-Walker shelf/intent/chip column references in place.
 */
export function rewriteExplorerColumn(payload, oldName, newName) {
    if (!payload || typeof payload !== 'object' || !oldName || !newName || oldName === newName) return false;
    const tokenRe = new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(oldName)}(?![A-Za-z0-9_])`, 'g');
    let changed = false;

    const rewriteIntent = (intent) => {
        if (!intent || typeof intent !== 'object') return;
        for (const key of ['x', 'y', 'color', 'size']) {
            if (intent[key] === oldName) {
                intent[key] = newName;
                changed = true;
            }
        }
        if (Array.isArray(intent.filters)) {
            for (const f of intent.filters) {
                if (!f || typeof f !== 'object') continue;
                if (f.column === oldName) { f.column = newName; changed = true; }
                if (f.field === oldName) { f.field = newName; changed = true; }
            }
        }
    };

    const rewriteSpecs = (snap) => {
        if (!snap || typeof snap !== 'object') return;
        const gwSpecs = Array.isArray(snap)
            ? snap
            : (Array.isArray(snap.spec) ? snap.spec : (snap.encodings ? [snap] : null));
        if (!gwSpecs) return;
        const allKeys = [...GW_SHELF_KEYS, 'dimensions', 'measures'];
        for (const chart of gwSpecs) {
            const enc = chart?.encodings;
            if (!enc || typeof enc !== 'object') continue;
            for (const shelf of allKeys) {
                const entries = enc[shelf];
                if (!Array.isArray(entries)) continue;
                for (const entry of entries) {
                    if (!entry || typeof entry !== 'object') continue;
                    if (entry.fid && GW_SYNTHETIC_FIDS.has(entry.fid)) continue;
                    for (const k of ['fid', 'name', 'column', 'field']) {
                        if (entry[k] === oldName) {
                            entry[k] = newName;
                            changed = true;
                        }
                    }
                }
            }
        }
    };

    rewriteIntent(payload);
    rewriteIntent(payload.intent);
    rewriteSpecs(payload);
    rewriteSpecs(payload.snapshot);
    rewriteSpecs(payload.state);

    if (Array.isArray(payload.chips)) {
        payload.chips = payload.chips.map(chip => {
            if (typeof chip === 'string') {
                const next = chip === oldName ? newName : chip.replace(tokenRe, newName);
                if (next !== chip) changed = true;
                return next;
            }
            if (chip && typeof chip === 'object') {
                let chipChanged = false;
                const copy = { ...chip };
                if (copy.column === oldName) { copy.column = newName; chipChanged = true; }
                if (typeof copy.label === 'string') {
                    const nextLabel = copy.label.replace(tokenRe, newName);
                    if (nextLabel !== copy.label) { copy.label = nextLabel; chipChanged = true; }
                }
                if (chipChanged) changed = true;
                return copy;
            }
            return chip;
        });
    }

    return changed;
}

export class GraphicWalkerManager {
    constructor(options = {}) {
        this.getData = options.getData || (() => []);
        this.getDatasetName = options.getDatasetName || null;
        this.container = document.getElementById('graphic-walker-container');
        this.root = document.getElementById('graphic-walker-root');
        this.loadingEl = document.getElementById('graphic-walker-loading');
        this.embedModule = null;
        this.instance = null;
        if (this.storeRef) this.storeRef.current = null;
        this.isLoading = false;
        this.hasRenderedData = false;
        this.lastDataRef = null;
        this.lastDataLength = 0;
        this.storeRef = { current: null };
        this.pendingSpec = null;
        this._pendingSpecTimer = null;
    }

    init() {}

    _clearPendingSpecTimer() {
        if (this._pendingSpecTimer) {
            clearTimeout(this._pendingSpecTimer);
            this._pendingSpecTimer = null;
        }
    }

    _unmountInstance() {
        if (this.instance && typeof this.instance.unmount === 'function') {
            try {
                this.instance.unmount();
            } catch (e) {
                console.warn('Could not unmount Graphic-Walker instance:', e);
            }
        }
        this.instance = null;
        if (this.storeRef) this.storeRef.current = null;
    }

    /**
     * Dynamically inject a script tag and wait for it to load
     */
    loadScript(src) {
        return new Promise((resolve, reject) => {
            const existing = document.querySelector(`script[src="${src}"]`);
            if (existing) {
                if (existing.dataset.loaded === 'true') {
                    return resolve();
                }
                existing.addEventListener('load', () => resolve(), { once: true });
                existing.addEventListener('error', (err) => {
                    existing.remove();
                    reject(err);
                }, { once: true });
                return;
            }

            const script = document.createElement('script');
            script.src = src;
            script.async = false;
            script.onload = () => {
                script.dataset.loaded = 'true';
                resolve();
            };
            script.onerror = () => {
                script.remove();
                reject(new Error(`Failed to load script: ${src}`));
            };
            document.head.appendChild(script);
        });
    }

    /**
     * Load the GraphicWalker UMD bundle and dependencies on demand
     */
    async loadModule() {
        // Ensure window.process is polyfilled before loading any UMD scripts
        window.process = window.process || { env: { NODE_ENV: 'production' } };
        if (!window.process.env) window.process.env = { NODE_ENV: 'production' };

        if (window.GraphicWalker && (window.GraphicWalker.embedGraphicWalker || typeof window.GraphicWalker === 'function')) {
            this.embedModule = window.GraphicWalker.embedGraphicWalker || window.GraphicWalker;
            return this.embedModule;
        }
        this.showLoading(true);
        try {
            // Load UMD dependency chain sequentially to avoid jsdelivr +esm link preload 404s and blob worker errors
            await this.loadScript('https://cdn.jsdelivr.net/npm/react@18.2.0/umd/react.production.min.js');
            await this.loadScript('https://cdn.jsdelivr.net/npm/react-dom@18.2.0/umd/react-dom.production.min.js');
            await this.loadScript('https://cdn.jsdelivr.net/npm/react-is@18.2.0/umd/react-is.production.min.js');
            await this.loadScript('https://cdn.jsdelivr.net/npm/styled-components@5.3.11/dist/styled-components.min.js');
            await this.loadScript('https://cdn.jsdelivr.net/npm/@kanaries/graphic-walker@0.4.61/dist/graphic-walker.umd.js');

            const gw = window.GraphicWalker || window.GraphicWalkerReact;
            if (gw) {
                this.embedModule = gw.embedGraphicWalker || (typeof gw === 'function' ? gw : (gw.default && gw.default.embedGraphicWalker));
                if (this.embedModule) {
                    return this.embedModule;
                }
            }
            throw new Error('GraphicWalker global not found after loading UMD scripts');
        } catch (err) {
            console.error('Failed to load Graphic-Walker from CDN:', err);
            this.showError('Failed to load Graphic-Walker visualization library. Please check your internet connection.');
            throw err;
        } finally {
            this.showLoading(false);
        }
    }

    /**
     * Sanitize and normalize tabular records for Graphic-Walker
     */
    sanitizeData(data) {
        if (!data || !Array.isArray(data)) return [];
        return data.map(row => {
            if (!row || typeof row !== 'object') return {};
            const clean = {};
            for (const [k, v] of Object.entries(row)) {
                if (v === null || v === undefined) {
                    clean[k] = null;
                } else if (typeof v === 'number') {
                    clean[k] = isNaN(v) ? null : v;
                } else if (typeof v === 'string') {
                    const trimmed = v.trim();
                    const hasLeadingZero = /^-?0\d/.test(trimmed);
                    if (trimmed === '') {
                        clean[k] = null;
                    } else if (!hasLeadingZero && !isNaN(Number(trimmed)) && !isNaN(parseFloat(trimmed))) {
                        clean[k] = Number(trimmed);
                    } else {
                        clean[k] = v;
                    }
                } else {
                    clean[k] = v;
                }
            }
            return clean;
        });
    }

    /**
     * Infer schema and rawFields directly so Graphic-Walker immediately populates shelves
     */
    inferRawFields(data) {
        if (!data || !Array.isArray(data) || data.length === 0) return [];
        const keySet = new Set();
        const keyScanLimit = Math.min(data.length, 50);
        for (let i = 0; i < keyScanLimit; i++) {
            const row = data[i];
            if (row && typeof row === 'object') {
                for (const k of Object.keys(row)) keySet.add(k);
            }
        }
        const keys = Array.from(keySet);

        return keys.map(key => {
            let isNumeric = true;
            let isTemporal = false;
            let nonNullCount = 0;

            for (let i = 0; i < Math.min(data.length, 100); i++) {
                const val = data[i]?.[key];
                if (val === null || val === undefined || val === '') continue;
                nonNullCount++;

                if (typeof val === 'number') {
                    if (!Number.isFinite(val)) isNumeric = false;
                } else if (typeof val === 'string') {
                    const trimmed = val.trim();
                    const num = Number(trimmed);
                    if (Number.isFinite(num) && !/^-?0\d/.test(trimmed)) {
                        // numeric string
                    } else if (
                        trimmed.length >= 6 &&
                        /[\/\-\.]/.test(trimmed) &&
                        (trimmed.match(/[\/\-\.]/g) || []).length >= 2 &&
                        !isNaN(Date.parse(trimmed))
                    ) {
                        isTemporal = true;
                        isNumeric = false;
                    } else {
                        isNumeric = false;
                    }
                } else {
                    isNumeric = false;
                }
            }

            if (nonNullCount === 0) {
                isNumeric = false;
            }

            let semanticType = 'nominal';
            let analyticType = 'dimension';
            let dataType = 'string';

            if (isNumeric) {
                semanticType = 'quantitative';
                analyticType = 'measure';
                dataType = 'number';
            } else if (isTemporal) {
                semanticType = 'temporal';
                analyticType = 'dimension';
                dataType = 'datetime';
            }

            return {
                fid: key,
                name: key,
                semanticType: semanticType,
                analyticType: analyticType,
                dataType: dataType
            };
        });
    }

    /**
     * Render or update dataset in GraphicWalker
     */
    async render(forcedData = null, initialSpec = null) {
        if (this.isLoading) return;
        const rawData = forcedData || this.getData();
        if (!rawData || !Array.isArray(rawData) || rawData.length === 0) {
            return;
        }

        const targetSpec = initialSpec || this.pendingSpec;

        // Avoid re-rendering if data reference, length, and spec haven't changed
        if (this.hasRenderedData && this.lastDataRef === rawData && this.lastDataLength === rawData.length && !initialSpec && !this.pendingSpec) {
            return;
        }

        try {
            const embed = await this.loadModule();
            if (!embed || !this.root) return;
            // Re-read pendingSpec after async module load in case importState ran while scripts downloaded.
            const effectiveSpec = initialSpec || this.pendingSpec || targetSpec;

            const cleanData = this.sanitizeData(rawData);
            const rawFields = this.inferRawFields(cleanData);

            // Cancel any queued spec apply and unmount previous React tree before clearing DOM
            this._clearPendingSpecTimer();
            this._unmountInstance();
            this.root.innerHTML = '';

            const props = {
                dataSource: cleanData,
                rawFields: rawFields,
                appearance: 'light',
                hideDataSourceConfig: false,
                storeRef: this.storeRef
            };

            if (effectiveSpec) {
                props.chart = effectiveSpec;
                props.spec = effectiveSpec;
                this.pendingSpec = effectiveSpec;
            }

            // Directly pass clean tabular data and inferred field schemas
            this.instance = embed(this.root, props);

            if (effectiveSpec) {
                this._pendingSpecTimer = setTimeout(() => {
                    this._pendingSpecTimer = null;
                    try {
                        const importer = typeof this.storeRef?.current?.importCode === 'function'
                            ? () => this.storeRef.current.importCode(effectiveSpec)
                            : (typeof this.storeRef?.current?.store?.importCode === 'function'
                                ? () => this.storeRef.current.store.importCode(effectiveSpec)
                                : null);
                        if (importer) {
                            importer();
                            if (this.pendingSpec === effectiveSpec) {
                                this.pendingSpec = null;
                            }
                        }
                    } catch (e) {
                        console.warn('Could not apply Graphic-Walker spec via storeRef:', e);
                    }
                }, 100);
            }

            this.hasRenderedData = true;
            this.lastDataRef = rawData;
            this.lastDataLength = rawData.length;
        } catch (err) {
            console.error('Error rendering Graphic-Walker:', err);
        }
    }

    showLoading(show) {
        this.isLoading = show;
        if (this.loadingEl) {
            if (show) {
                this.loadingEl.classList.remove('hidden');
            } else {
                this.loadingEl.classList.add('hidden');
            }
        }
    }

    showError(message) {
        if (this.root) {
            this.root.innerHTML = `
                <div class="gw-error-container">
                    <i class="fa-solid fa-triangle-exclamation"></i>
                    <h3>Graphic-Walker Error</h3>
                    <p>${escapeHtml(message)}</p>
                </div>
            `;
        }
    }

    reset() {
        this._clearPendingSpecTimer();
        this._unmountInstance();
        this.hasRenderedData = false;
        this.lastDataRef = null;
        this.lastDataLength = 0;
        this.storeRef = { current: null };
        this.pendingSpec = null;
        if (this.root) {
            this.root.innerHTML = '';
        }
    }

    exportState() {
        try {
            if (this.storeRef && this.storeRef.current) {
                if (typeof this.storeRef.current.exportCode === 'function') {
                    return { spec: this.storeRef.current.exportCode() };
                }
                if (this.storeRef.current.store && typeof this.storeRef.current.store.exportCode === 'function') {
                    return { spec: this.storeRef.current.store.exportCode() };
                }
            }
            if (this.instance) {
                if (typeof this.instance.exportCode === 'function') {
                    return { spec: this.instance.exportCode() };
                }
                if (this.instance.store && typeof this.instance.store.exportCode === 'function') {
                    return { spec: this.instance.store.exportCode() };
                }
            }
        } catch (e) {
            console.warn('Could not export Graphic-Walker spec:', e);
        }
        return this.pendingSpec ? { spec: this.pendingSpec } : null;
    }

    prepareSpecBeforeMount(spec) {
        if (!spec || this.storeRef?.current) return false;
        this.pendingSpec = spec;
        return true;
    }

    restore(stateOrSpec, liveColumns = null) {
        const spec = Array.isArray(stateOrSpec) ? stateOrSpec : stateOrSpec?.spec;
        let skippedColumns = [];
        if (spec && Array.isArray(liveColumns)) {
            const liveSet = new Set(
                liveColumns.map(c => (typeof c === 'string' ? c : c?.name)).filter(Boolean)
            );
            skippedColumns = extractExplorerColumns({ spec }).filter(col => !liveSet.has(col));
        }
        if (spec) {
            this.importState({ spec });
        }
        return { skippedColumns };
    }

    importState(state) {
        if (!state || !state.spec) return;
        this._clearPendingSpecTimer();
        this.pendingSpec = state.spec;
        const rawData = this.getData();
        const dataChanged = this.hasRenderedData && rawData && this.lastDataRef !== rawData;
        if (!dataChanged) {
            const importer = typeof this.storeRef?.current?.importCode === 'function'
                ? () => this.storeRef.current.importCode(state.spec)
                : (typeof this.storeRef?.current?.store?.importCode === 'function'
                    ? () => this.storeRef.current.store.importCode(state.spec)
                    : null);
            if (importer) {
                try {
                    importer();
                    this.pendingSpec = null;
                    return;
                } catch (err) {
                    console.warn('Error applying spec to active Graphic-Walker store:', err);
                }
            }
        }
        if (this.isLoading) return;
        if (rawData && rawData.length > 0) {
            this.hasRenderedData = false;
            this.render(rawData, state.spec);
        }
    }
}
