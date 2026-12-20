/**
 * LineUp Manager Module
 * Encapsulates LineUp.js initialization, responsive width scaling,
 * side panel adjustment, snapshot serialization, and lifecycle management.
 */

const LINEUP_INTERNAL_COLS = new Set(['rank', 'selection', 'aggregate', 'actions', 'group']);

function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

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
        raw = raw.slice(atIdx + 1);
    }
    if (!raw || LINEUP_INTERNAL_COLS.has(raw) || raw.startsWith('_')) {
        return null;
    }
    return raw;
}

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

/**
 * Summarize active sorts, filters, and groupings from a LineUp dump into readable chips.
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
 * Extract unique dataset column names referenced by a LineUp snapshot or intent payload.
 */
export function extractLineupColumns(snapshotOrIntent) {
    if (!snapshotOrIntent || typeof snapshotOrIntent !== 'object') return [];
    const out = new Set();

    const addFromActions = (actions) => {
        if (!Array.isArray(actions)) return;
        for (const a of actions) {
            if (typeof a?.column === 'string' && a.column) out.add(a.column);
        }
    };

    const addFromDump = (dump) => {
        if (!dump || typeof dump !== 'object') return;
        const rankings = Array.isArray(dump.rankings)
            ? dump.rankings
            : (Array.isArray(dump.dump?.rankings) ? dump.dump.rankings : null);
        if (!rankings) return;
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
    };

    addFromActions(snapshotOrIntent.actions);
    addFromActions(snapshotOrIntent.intent?.actions);
    addFromDump(snapshotOrIntent);
    addFromDump(snapshotOrIntent.snapshot);
    addFromDump(snapshotOrIntent.state);
    return [...out];
}

function rewriteLineUpDescString(val, oldName, newName) {
    if (typeof val !== 'string') return val;
    if (val === oldName) return newName;
    const atIdx = val.indexOf('@');
    if (atIdx !== -1 && val.slice(atIdx + 1) === oldName) {
        return `${val.slice(0, atIdx + 1)}${newName}`;
    }
    return val;
}

/**
 * Rewrite LineUp column references (intent actions, dumps, and chips) in place.
 */
export function rewriteLineupColumn(payload, oldName, newName) {
    if (!payload || typeof payload !== 'object' || !oldName || !newName || oldName === newName) return false;
    const tokenRe = new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(oldName)}(?![A-Za-z0-9_])`, 'g');
    let changed = false;

    const rewriteActions = (actions) => {
        if (!Array.isArray(actions)) return;
        for (const a of actions) {
            if (a && typeof a === 'object' && a.column === oldName) {
                a.column = newName;
                changed = true;
            }
        }
    };

    const rewriteCols = (colList) => {
        if (!Array.isArray(colList)) return;
        for (const col of colList) {
            if (!col || typeof col !== 'object') continue;
            for (const key of ['column', 'label']) {
                if (typeof col[key] === 'string') {
                    const next = rewriteLineUpDescString(col[key], oldName, newName);
                    if (next !== col[key]) {
                        col[key] = next;
                        changed = true;
                    }
                }
            }
            if (typeof col.desc === 'string') {
                const next = rewriteLineUpDescString(col.desc, oldName, newName);
                if (next !== col.desc) {
                    col.desc = next;
                    changed = true;
                }
            } else if (col.desc && typeof col.desc === 'object') {
                for (const key of ['column', 'label']) {
                    if (typeof col.desc[key] === 'string') {
                        const next = rewriteLineUpDescString(col.desc[key], oldName, newName);
                        if (next !== col.desc[key]) {
                            col.desc[key] = next;
                            changed = true;
                        }
                    }
                }
            }
            if (Array.isArray(col.children)) rewriteCols(col.children);
        }
    };

    const rewriteDump = (dump) => {
        if (!dump || typeof dump !== 'object') return;
        const rankings = Array.isArray(dump.rankings)
            ? dump.rankings
            : (Array.isArray(dump.dump?.rankings) ? dump.dump.rankings : null);
        if (!rankings) return;
        for (const ranking of rankings) {
            if (!ranking || typeof ranking !== 'object') continue;
            rewriteCols(ranking.columns);
            for (const listKey of ['sortCriteria', 'groupCriteria', 'groupColumns']) {
                const list = ranking[listKey];
                if (!Array.isArray(list)) continue;
                ranking[listKey] = list.map(item => {
                    if (typeof item === 'string') {
                        const next = rewriteLineUpDescString(item, oldName, newName);
                        if (next !== item) changed = true;
                        return next;
                    }
                    if (item && typeof item === 'object') {
                        for (const key of ['column', 'col']) {
                            if (typeof item[key] === 'string') {
                                const next = rewriteLineUpDescString(item[key], oldName, newName);
                                if (next !== item[key]) {
                                    item[key] = next;
                                    changed = true;
                                }
                            }
                        }
                        if (typeof item.desc === 'string') {
                            const next = rewriteLineUpDescString(item.desc, oldName, newName);
                            if (next !== item.desc) {
                                item.desc = next;
                                changed = true;
                            }
                        }
                    }
                    return item;
                });
            }
        }
    };

    rewriteActions(payload.actions);
    rewriteActions(payload.intent?.actions);
    rewriteDump(payload);
    rewriteDump(payload.snapshot);
    rewriteDump(payload.state);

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

    return changed;
}

export class LineUpManager {
    constructor(options = {}) {
        this.getData = options.getData || (() => []);
        this.getDatasetName = options.getDatasetName || null;
        this.root = typeof document !== 'undefined' ? document.getElementById('lineup-root') : null;
        this.container = typeof document !== 'undefined' ? document.getElementById('lineup-container') : null;
        this.instance = null;
        this.resizeObserver = null;
        this.resizeTimeout = null;
        this._lastAdjustedWidth = 0;
        this.undoStack = [];
    }

    init() {
        if (!this.root) return;

        // Auto-rescaling on window/container resize
        if (window.ResizeObserver && this.root) {
            this.resizeObserver = new ResizeObserver(() => {
                if (this.resizeTimeout) clearTimeout(this.resizeTimeout);
                this.resizeTimeout = setTimeout(() => {
                    this.adjustColumnWidths();
                }, 100);
            });
            this.resizeObserver.observe(this.root);
        }
    }

    /**
     * Get the active LineUp instance
     */
    getInstance() {
        return this.instance;
    }

    _teardownInstance() {
        if (this.instance) {
            try {
                this.instance.destroy();
            } catch (e) { }
            this.instance = null;
        }
        this.undoStack = [];
        this._lastAdjustedWidth = 0;
    }

    /**
     * Render or re-render LineUp with dataset
     */
    render(data) {
        if (!window.LineUpJS || !this.root) return;
        const dataset = data || this.getData();
        if (!dataset || dataset.length === 0) return;

        this._teardownInstance();
        this.root.innerHTML = '';

        try {
            this.instance = LineUpJS.asLineUp(this.root, dataset);
            requestAnimationFrame(() => this.adjustColumnWidths());
        } catch (err) {
            console.error('Failed to initialize LineUp:', err);
        }
    }

    /**
     * Capture dump of current LineUp ranking state
     */
    dumpState() {
        if (!this.instance) return null;
        if (typeof this.instance.dump === 'function') {
            return this.instance.dump();
        } else if (this.instance.data && typeof this.instance.data.dump === 'function') {
            return this.instance.data.dump();
        }
        return null;
    }

    /**
     * Return the currently visible (filtered/sorted) rows from LineUp's active ranking
     */
    getVisibleRows(limit = 5) {
        const sourceData = Array.isArray(this.instance?.data?.data)
            ? this.instance.data.data
            : (typeof this.getData === 'function' ? (this.getData() || []) : []);
        const ranking = typeof this.instance?.data?.getFirstRanking === 'function'
            ? this.instance.data.getFirstRanking()
            : null;
        const order = typeof ranking?.getOrder === 'function' ? ranking.getOrder() : null;
        if (!order || typeof order.length !== 'number') {
            return {
                rows: sourceData.slice(0, limit),
                totalVisible: sourceData.length,
                totalRows: sourceData.length
            };
        }
        const count = Math.min(order.length, limit);
        const rows = [];
        for (let i = 0; i < count; i++) {
            const row = sourceData[order[i]];
            if (row !== undefined) rows.push(row);
        }
        return {
            rows,
            totalVisible: order.length,
            totalRows: sourceData.length
        };
    }

    /**
     * Find a column descriptor by name
     */
    findColumn(columnName) {
        if (!this.instance || !this.instance.data) return null;
        const ranking = this.instance.data.getFirstRanking ? this.instance.data.getFirstRanking() : null;
        if (!ranking || !ranking.children) return null;

        // Try direct find or match by description column property
        if (typeof ranking.find === 'function') {
            const found = ranking.find(columnName);
            if (found) return found;
        }
        return ranking.children.find(col => col.desc && (col.desc.column === columnName || col.desc.label === columnName));
    }

    /**
     * Execute batch transaction of sorting, filtering, and grouping
     * Wraps execution in ranking.startBatch() / endBatch() to eliminate visual DOM reflows
     */
    applyBatchTransaction(actions = []) {
        if (!this.instance || !this.instance.data || actions.length === 0) return false;
        const ranking = this.instance.data.getFirstRanking ? this.instance.data.getFirstRanking() : null;
        if (!ranking) return false;

        // Save current state for 1-click Undo
        const prevState = this.dumpState();
        if (prevState) {
            this.undoStack.push(prevState);
            if (this.undoStack.length > 30) this.undoStack.shift();
        }

        const hasBatch = typeof ranking.startBatch === 'function' && typeof ranking.endBatch === 'function';
        if (hasBatch) {
            ranking.startBatch();
        }

        try {
            for (const action of actions) {
                switch (action.type) {
                    case 'sort': {
                        const col = this.findColumn(action.column);
                        if (col && typeof ranking.sortBy === 'function') {
                            ranking.sortBy(col, action.ascending !== false);
                        }
                        break;
                    }
                    case 'filter': {
                        const col = this.findColumn(action.column);
                        if (col && typeof col.setFilter === 'function') {
                            col.setFilter(action.filter !== undefined ? action.filter : null);
                        }
                        break;
                    }
                    case 'group': {
                        const col = this.findColumn(action.column);
                        if (col && typeof ranking.groupBy === 'function') {
                            ranking.groupBy(col);
                        }
                        break;
                    }
                    case 'reset': {
                        if (typeof ranking.clearFilters === 'function') ranking.clearFilters();
                        if (typeof ranking.clearSortCriteria === 'function') ranking.clearSortCriteria();
                        if (typeof ranking.clearGroupCriteria === 'function') ranking.clearGroupCriteria();
                        const allCols = [
                            ...(Array.isArray(ranking.children) ? ranking.children : []),
                            ...(Array.isArray(ranking.flatColumns) ? ranking.flatColumns : [])
                        ];
                        allCols.forEach(c => {
                            if (typeof c?.setFilter === 'function') c.setFilter(null);
                        });
                        break;
                    }
                }
            }
        } finally {
            if (hasBatch) {
                ranking.endBatch();
            }
            this.update();
            this.adjustColumnWidths();
        }

        // Dispatch custom event for UI feedback / Undo toast
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
            window.dispatchEvent(new CustomEvent('lineup:batch-applied', {
                detail: { actions, canUndo: this.undoStack.length > 0 }
            }));
        }

        return true;
    }

    /**
     * Restore previous state from undo stack
     */
    undo() {
        if (this.undoStack.length === 0) return false;
        const prevDump = this.undoStack.pop();
        if (prevDump && this.instance) {
            if (typeof this.instance.restore === 'function') {
                this.instance.restore(prevDump);
            } else if (this.instance.data && typeof this.instance.data.restore === 'function') {
                this.instance.data.restore(prevDump);
            }
            this.update();
            this.adjustColumnWidths();
            return true;
        }
        return false;
    }

    /**
     * Restore LineUp state from serialized session dump
     */
    restore(dump, data) {
        if (!window.LineUpJS || !this.root) return;
        const dataset = data || this.getData();
        if (!dataset || dataset.length === 0) return;

        this._teardownInstance();
        this.root.innerHTML = '';

        let validDump = dump;
        if (dump) {
            const liveCols = new Set();
            const sampleLimit = Math.min(dataset.length, 500);
            for (let i = 0; i < sampleLimit; i++) {
                const row = dataset[i];
                if (row && typeof row === 'object') {
                    for (const k of Object.keys(row)) liveCols.add(k);
                }
            }
            const missingCols = extractLineupColumns({ dump }).filter(c => !liveCols.has(c));
            if (missingCols.length > 0) {
                console.warn('Skipping LineUp dump restore due to missing columns:', missingCols);
                validDump = null;
            }
        }

        try {
            this.instance = LineUpJS.asLineUp(this.root, dataset);
            if (validDump) {
                if (typeof this.instance.restore === 'function') {
                    this.instance.restore(validDump);
                } else if (this.instance.data && typeof this.instance.data.restore === 'function') {
                    this.instance.data.restore(validDump);
                }
            }
            this.update();
            requestAnimationFrame(() => this.adjustColumnWidths());
        } catch (err) {
            console.error('Failed to restore LineUp with dump:', err);
            this.render(dataset);
        }
    }

    /**
     * Auto-scale column widths so columns fill available space up to side panel
     */
    adjustColumnWidths() {
        if (!this.instance || !this.instance.data || !this.root) return;

        try {
            const ranking = this.instance.data.getFirstRanking ? this.instance.data.getFirstRanking() : null;
            if (!ranking || !ranking.children) return;

            // Find the side panel (config panel) width; 0 when hidden/collapsed
            const sidePanel = this.root.querySelector('.lu-side-panel') || this.root.querySelector('.lineup-side-panel');
            const sidePanelWidth = (sidePanel && sidePanel.offsetWidth > 0) ? sidePanel.offsetWidth : 0;
            const containerWidth = this.root.clientWidth;

            // Space available for the table body: container width minus the config panel and buffer
            // (128px padding/margin allowance ensures zero horizontal overflow or spurious scrollbars)
            const targetAvailableWidth = containerWidth - sidePanelWidth - 128;

            if (targetAvailableWidth <= 150) return;

            // Skip tiny/no-op resizes so user-dragged column widths aren't constantly reset
            if (this._lastAdjustedWidth && Math.abs(targetAvailableWidth - this._lastAdjustedWidth) <= 4) {
                return;
            }

            const visibleColumns = ranking.children.filter(col => !col.isHidden || !col.isHidden());
            if (visibleColumns.length === 0) return;

            // Sum fixed columns (rank, selection, aggregate, actions)
            let fixedWidth = 0;
            const resizableCols = [];

            visibleColumns.forEach(col => {
                const colType = col.desc ? col.desc.type : '';
                if (colType === 'rank' || colType === 'selection' || colType === 'aggregate' || colType === 'actions') {
                    fixedWidth += (col.getWidth ? col.getWidth() : 40);
                } else {
                    resizableCols.push(col);
                }
            });

            if (resizableCols.length > 0) {
                // Distribute remaining space evenly across content columns
                const availableForContent = targetAvailableWidth - fixedWidth;
                const calculatedWidth = Math.floor(availableForContent / resizableCols.length);

                // Minimum readable width of 80px and maximum cap of 420px
                const clampedWidth = Math.max(80, Math.min(calculatedWidth, 420));

                resizableCols.forEach(col => {
                    if (typeof col.setWidth === 'function') {
                        const cur = typeof col.getWidth === 'function' ? col.getWidth() : null;
                        if (cur === null || Math.abs(cur - clampedWidth) > 1) {
                            col.setWidth(clampedWidth);
                        }
                    }
                });
            }

            this._lastAdjustedWidth = targetAvailableWidth;
            this.update();
        } catch (e) {
            console.debug('LineUp width auto-scale info:', e);
        }
    }

    /**
     * Apply declarative intent actions (reset, sort, filter, group) to the active ranking
     */
    applyIntentActions(actions = []) {
        if (!Array.isArray(actions) || actions.length === 0) {
            return { applied: 0, skippedColumns: [] };
        }
        const ranking = this.instance?.data?.getFirstRanking?.();
        if (!ranking) {
            const skippedColumns = actions.map(a => a?.column).filter(Boolean);
            return { applied: 0, skippedColumns: [...new Set(skippedColumns)] };
        }

        const prevState = this.dumpState();
        if (prevState) {
            this.undoStack.push(prevState);
            if (this.undoStack.length > 30) this.undoStack.shift();
        }

        const cols = [
            ...(Array.isArray(ranking.children) ? ranking.children : []),
            ...(Array.isArray(ranking.flatColumns) ? ranking.flatColumns : [])
        ];
        const findCol = (name) => cols.find(c => c?.desc?.column === name || c?.desc?.label === name);

        let applied = 0;
        const skipped = new Set();

        const hasBatch = typeof ranking.startBatch === 'function' && typeof ranking.endBatch === 'function';
        if (hasBatch) ranking.startBatch();

        try {
            for (const action of actions) {
                if (!action || typeof action !== 'object') continue;
                if (action.type === 'reset') {
                    if (typeof ranking.clearFilters === 'function') ranking.clearFilters();
                    if (typeof ranking.clearSortCriteria === 'function') ranking.clearSortCriteria();
                    else if (typeof ranking.setSortCriteria === 'function') ranking.setSortCriteria([]);
                    if (typeof ranking.clearGroupCriteria === 'function') ranking.clearGroupCriteria();
                    else if (typeof ranking.setGroupCriteria === 'function') ranking.setGroupCriteria([]);
                    for (const col of cols) {
                        if (typeof col?.setFilter === 'function') col.setFilter(null);
                    }
                    applied++;
                    continue;
                }

                const colName = action.column;
                const col = colName ? findCol(colName) : null;
                if (!col) {
                    if (colName) skipped.add(colName);
                    continue;
                }

                if (action.type === 'sort' && typeof col.sortByMe === 'function') {
                    col.sortByMe(action.ascending !== false);
                    applied++;
                } else if (action.type === 'filter' && typeof col.setFilter === 'function') {
                    col.setFilter(action.filter ?? null);
                    applied++;
                } else if (action.type === 'group' && typeof col.groupByMe === 'function') {
                    col.groupByMe();
                    applied++;
                }
            }
        } finally {
            if (hasBatch) ranking.endBatch();
            this.update();
        }

        if (applied > 0 && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
            window.dispatchEvent(new CustomEvent('lineup:batch-applied', {
                detail: { actions, canUndo: this.undoStack.length > 0 }
            }));
        } else if (applied === 0 && prevState) {
            this.undoStack.pop();
        }

        return { applied, skippedColumns: [...skipped] };
    }

    /**
     * Trigger redraw / layout update
     */
    update() {
        if (this.instance && typeof this.instance.update === 'function') {
            try {
                this.instance.update();
            } catch (e) { }
        }
    }

    /**
     * Safely destroy instance
     */
    destroy() {
        if (this.resizeTimeout) {
            clearTimeout(this.resizeTimeout);
            this.resizeTimeout = null;
        }
        if (this.resizeObserver) {
            this.resizeObserver.disconnect();
            this.resizeObserver = null;
        }
        this._teardownInstance();
    }
}
