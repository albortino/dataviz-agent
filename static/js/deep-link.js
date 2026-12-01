/**
 * Deep-Link Module
 * Extracts column references, validates schemas, compiles Explorer intents,
 * builds snapshot cards, and hydrates Table/Explorer views from Canvas links.
 */

const NUMERIC_SQL_TYPE_RE = /INT|FLOAT|DOUBLE|DECIMAL|NUMERIC|REAL|NUMBER|BIGINT|SMALLINT|TINYINT|HUGEINT/;
const TEMPORAL_SQL_TYPE_RE = /DATE|TIME|TIMESTAMP/;
const GW_SYNTHETIC_FIDS = new Set(['gw_count_fid', 'gw_mea_key_fid']);
const GW_SHELF_KEYS = ['rows', 'columns', 'color', 'size', 'opacity', 'shape', 'theta', 'radius', 'details', 'text', 'filters'];
const LINEUP_INTERNAL_COLS = new Set(['rank', 'selection', 'aggregate', 'actions', 'group']);

/**
 * Normalize a LineUp column descriptor (e.g. "categorical@department" or { column: "budget_k" })
 * into the dataset column name, returning null for internal/synthetic LineUp tokens.
 */
function parseLineUpColDesc(desc) {
    let raw = null;
    if (typeof desc === 'string') {
        raw = desc;
    } else if (desc && typeof desc === 'object') {
        raw = typeof desc.column === 'string' ? desc.column : (typeof desc.label === 'string' ? desc.label : null);
    }
    if (!raw) return null;
    const atIdx = raw.indexOf('@');
    if (atIdx !== -1) {
        // LineUpJS encodes typed columns in dumps as "<type>@<colName>"
        raw = raw.slice(atIdx + 1);
    }
    if (!raw || LINEUP_INTERNAL_COLS.has(raw) || raw.startsWith('_') || /^col\d+$/.test(raw)) {
        return null;
    }
    return raw;
}

/**
 * Map synthetic LineUp column IDs (e.g. "col14") to dataset column names.
 */
function buildLineUpIdMap(colList, map = new Map()) {
    if (!Array.isArray(colList)) return map;
    for (const col of colList) {
        if (!col || typeof col !== 'object') continue;
        const resolved = parseLineUpColDesc(col.column || col.desc);
        if (typeof col.id === 'string' && col.id && resolved) {
            map.set(col.id, resolved);
        }
        if (Array.isArray(col.children)) {
            buildLineUpIdMap(col.children, map);
        }
    }
    return map;
}

function resolveLineUpRef(ref, idMap) {
    if (typeof ref === 'string') return idMap.get(ref) || parseLineUpColDesc(ref);
    if (ref && typeof ref === 'object') {
        return parseLineUpColDesc(ref.column || ref.desc)
            || resolveLineUpRef(ref.col ?? ref.id, idMap);
    }
    return null;
}

function collectLineUpColumns(colList, out) {
    if (!Array.isArray(colList)) return;
    for (const col of colList) {
        if (!col || typeof col !== 'object') continue;
        const resolved = parseLineUpColDesc(col.column || col.desc);
        if (resolved) out.add(resolved);
        if (Array.isArray(col.children)) {
            collectLineUpColumns(col.children, out);
        }
    }
}

function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getCanvasCards(canvasMgr) {
    if (!canvasMgr) return [];
    if (canvasMgr.cards instanceof Map) return Array.from(canvasMgr.cards.values());
    if (Array.isArray(canvasMgr.cards)) return canvasMgr.cards;
    if (typeof canvasMgr.exportState === 'function') return canvasMgr.exportState()?.cards || [];
    return [];
}

function collectSnapshotColumns(snap, out) {
    if (!snap || typeof snap !== 'object') return;

    // Graphic-Walker { spec: IChart[] } or IChart[] or IChart
    const gwSpecs = Array.isArray(snap)
        ? snap
        : (Array.isArray(snap.spec) ? snap.spec : (snap.encodings ? [snap] : null));
    if (gwSpecs) {
        for (const chart of gwSpecs) {
            const enc = chart?.encodings;
            if (!enc || typeof enc !== 'object') continue;
            for (const shelf of GW_SHELF_KEYS) {
                const entries = enc[shelf];
                if (!Array.isArray(entries)) continue;
                for (const entry of entries) {
                    if (!entry || typeof entry !== 'object') continue;
                    if (entry.fid && GW_SYNTHETIC_FIDS.has(entry.fid)) continue;
                    const col = entry.name || entry.fid || entry.column || entry.field;
                    if (typeof col === 'string' && col) out.add(col);
                }
            }
        }
    }

    // LineUp dump { rankings: [...] } or { dump: { rankings: [...] } }
    const rankings = Array.isArray(snap.rankings)
        ? snap.rankings
        : (Array.isArray(snap.dump?.rankings) ? snap.dump.rankings : null);
    if (rankings) {
        for (const ranking of rankings) {
            if (!ranking || typeof ranking !== 'object') continue;
            const idMap = buildLineUpIdMap(ranking.columns);
            collectLineUpColumns(ranking.columns, out);
            for (const criteria of [ranking.sortCriteria, ranking.groupCriteria, ranking.groupColumns]) {
                if (!Array.isArray(criteria)) continue;
                for (const item of criteria) {
                    const col = resolveLineUpRef(item, idMap);
                    if (col) out.add(col);
                }
            }
        }
    }
}

/**
 * Extract unique column names referenced by a view-link card's intent or snapshot
 */
export function extractReferencedColumns(card) {
    const out = new Set();
    const payload = card?.payload;
    if (!payload || typeof payload !== 'object') return [];

    const intent = payload.intent;
    if (intent && typeof intent === 'object') {
        for (const key of ['x', 'y', 'color', 'size']) {
            if (typeof intent[key] === 'string' && intent[key]) {
                out.add(intent[key]);
            }
        }
        if (Array.isArray(intent.filters)) {
            for (const f of intent.filters) {
                const col = f?.column || f?.field;
                if (typeof col === 'string' && col) out.add(col);
            }
        }
        if (Array.isArray(intent.actions)) {
            for (const a of intent.actions) {
                if (typeof a?.column === 'string' && a.column) out.add(a.column);
            }
        }
    }

    if (payload.snapshot) collectSnapshotColumns(payload.snapshot, out);
    if (payload.state) collectSnapshotColumns(payload.state, out);

    return [...out];
}

/**
 * Validate whether all columns referenced by a view-link card exist in liveColumns
 */
export function validateViewLink(card, liveColumns = []) {
    const liveSet = new Set(
        (Array.isArray(liveColumns) ? liveColumns : [])
            .map(c => (typeof c === 'string' ? c : c?.name))
            .filter(Boolean)
    );
    const referenced = extractReferencedColumns(card);
    const missingColumns = referenced.filter(col => !liveSet.has(col));
    return {
        valid: missingColumns.length === 0,
        missingColumns
    };
}

/**
 * Count how many view-link cards on Canvas reference a given column name
 */
export function countViewLinksReferencingColumn(canvasMgr, colName) {
    if (!colName) return 0;
    return getCanvasCards(canvasMgr).filter(
        card => card?.type === 'view-link' && extractReferencedColumns(card).includes(colName)
    ).length;
}

/**
 * Rewrite column references in view-link card payloads (intent + chips) in place
 */
export function rewriteViewLinkColumn(canvasMgr, oldName, newName) {
    if (!oldName || !newName || oldName === newName) return 0;
    const cards = getCanvasCards(canvasMgr).filter(c => c?.type === 'view-link');
    const tokenRe = new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(oldName)}(?![A-Za-z0-9_])`, 'g');
    let updatedCount = 0;

    for (const card of cards) {
        const payload = card.payload;
        if (!payload || typeof payload !== 'object') continue;
        let changed = false;

        const intent = payload.intent;
        if (intent && typeof intent === 'object') {
            for (const key of ['x', 'y', 'color', 'size']) {
                if (intent[key] === oldName) {
                    intent[key] = newName;
                    changed = true;
                }
            }
            if (Array.isArray(intent.filters)) {
                for (const f of intent.filters) {
                    if (!f || typeof f !== 'object') continue;
                    if (f.column === oldName) {
                        f.column = newName;
                        changed = true;
                    }
                    if (f.field === oldName) {
                        f.field = newName;
                        changed = true;
                    }
                }
            }
            if (Array.isArray(intent.actions)) {
                for (const a of intent.actions) {
                    if (a && typeof a === 'object' && a.column === oldName) {
                        a.column = newName;
                        changed = true;
                    }
                }
            }
        }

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
                    if (copy.column === oldName) {
                        copy.column = newName;
                        chipChanged = true;
                    }
                    if (typeof copy.label === 'string') {
                        const nextLabel = copy.label.replace(tokenRe, newName);
                        if (nextLabel !== copy.label) {
                            copy.label = nextLabel;
                            chipChanged = true;
                        }
                    }
                    if (chipChanged) changed = true;
                    return copy;
                }
                return chip;
            });
        }

        if (changed) updatedCount++;
    }

    return updatedCount;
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
 * Compile a declarative Explorer intent against datasetSchema into a Graphic-Walker IChart[] spec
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
            columns: resolveShelf(intent?.x, false),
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
 * Summarize active sorts, filters, and groupings from a LineUp dump into readable chips
 */
export function summarizeLineupDump(dump, fallbackCols = []) {
    const chips = [];
    const rankings = Array.isArray(dump?.rankings) ? dump.rankings : (dump ? [dump] : []);
    for (const ranking of rankings) {
        if (!ranking || typeof ranking !== 'object') continue;
        const idMap = buildLineUpIdMap(ranking.columns);
        if (Array.isArray(ranking.sortCriteria)) {
            for (const s of ranking.sortCriteria) {
                const col = resolveLineUpRef(s, idMap);
                if (col) chips.push(`Sort: ${col} ${s?.asc === false ? 'desc' : 'asc'}`);
            }
        }
        if (Array.isArray(ranking.groupColumns)) {
            for (const g of ranking.groupColumns) {
                const col = resolveLineUpRef(g, idMap);
                if (col) chips.push(`Group: ${col}`);
            }
        }
        const cols = Array.isArray(ranking.columns) ? ranking.columns : [];
        for (const c of cols) {
            if (c && c.filter !== undefined && c.filter !== null && c.filter !== '') {
                const col = resolveLineUpRef(c, idMap);
                if (col) chips.push(`Filter: ${col}`);
            }
        }
    }
    const unique = [...new Set(chips)].slice(0, 5);
    return unique.length > 0 ? unique : (Array.isArray(fallbackCols) ? fallbackCols.slice(0, 4) : []);
}

/**
 * Summarize active Graphic-Walker chart mark and encodings into readable chips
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
 * Build a portable Canvas view-link card capturing a Table or Explorer snapshot
 */
export function buildViewLinkSnapshotCard({ targetView, title, description, chips, state, previewRows }) {
    const view = targetView === 'table' ? 'table' : 'explorer';
    const payload = {
        targetView: view,
        description: description || '',
        ctaLabel: view === 'table' ? 'Open in Table' : 'Open in Explorer',
        chips: chips || [],
        stateKind: 'snapshot',
        state
    };
    if (Array.isArray(previewRows) && previewRows.length > 0) {
        payload.previewRows = previewRows.slice(0, 5);
    }
    return {
        type: 'view-link',
        title: title || (view === 'table' ? 'Table Snapshot' : 'Explorer Snapshot'),
        payload,
        source: {
            origin: 'user',
            timestamp: Date.now()
        }
    };
}

/**
 * Hydrate a Table or Explorer view from a Canvas view-link card
 */
export async function hydrateViewLink(
    card,
    { liveColumns, datasetSchema, switchToView, lineupMgr, restoreLineup, explorerMgr, showToast, onHydrated } = {}
) {
    const payload = card?.payload || {};
    const targetView = payload.targetView === 'table' ? 'table' : 'explorer';
    const viewKey = targetView === 'table' ? 'lineup' : 'graphicwalker';

    const validationCols = liveColumns || datasetSchema;
    const missingSet = new Set(
        validationCols ? validateViewLink(card, validationCols).missingColumns : []
    );

    const snap = payload.state ?? payload.snapshot;
    const isSnapshot = payload.stateKind === 'snapshot' || Boolean(snap);

    let explorerSpecToApply = null;
    if (targetView === 'explorer') {
        if (isSnapshot && snap) {
            explorerSpecToApply = snap.spec || snap;
        } else if (payload.intent) {
            const { spec, skippedColumns } = compileExplorerIntent(payload.intent, datasetSchema || []);
            skippedColumns.forEach(c => missingSet.add(c));
            explorerSpecToApply = spec;
        }
        // Pre-seed pendingSpec before switching views so lazy GraphicWalker mount renders it directly without racing
        if (explorerSpecToApply && explorerMgr && !explorerMgr.storeRef?.current) {
            explorerMgr.pendingSpec = explorerSpecToApply;
        }
    }

    if (typeof switchToView === 'function') {
        await switchToView(viewKey);
    }

    if (targetView === 'table') {
        if (isSnapshot && snap) {
            if (typeof restoreLineup === 'function') {
                restoreLineup(snap);
            } else if (lineupMgr && typeof lineupMgr.restore === 'function') {
                lineupMgr.restore(snap);
            }
        } else if (payload.intent?.actions && lineupMgr && typeof lineupMgr.applyIntentActions === 'function') {
            const res = lineupMgr.applyIntentActions(payload.intent.actions);
            (res?.skippedColumns || []).forEach(c => missingSet.add(c));
        }
    } else if (explorerSpecToApply && explorerMgr && typeof explorerMgr.importState === 'function') {
        explorerMgr.importState({ spec: explorerSpecToApply });
    }

    const missingColumns = [...missingSet];
    if (missingColumns.length > 0 && typeof showToast === 'function') {
        showToast(`Missing referenced columns: ${missingColumns.join(', ')}`, 'warning');
    }

    onHydrated?.(card);
    return { hydrated: true, viewKey, missingColumns };
}
