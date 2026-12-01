/**
 * LineUp Manager Module
 * Encapsulates LineUp.js initialization, responsive width scaling,
 * side panel adjustment, and lifecycle management.
 */

export class LineUpManager {
    constructor(options = {}) {
        this.getData = options.getData || (() => []);
        this.root = typeof document !== 'undefined' ? document.getElementById('lineup-root') : null;
        this.container = typeof document !== 'undefined' ? document.getElementById('lineup-container') : null;
        this.instance = null;
        this.resizeObserver = null;
        this.resizeTimeout = null;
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

    /**
     * Render or re-render LineUp with dataset
     */
    render(data) {
        if (!window.LineUpJS || !this.root) return;
        const dataset = data || this.getData();
        if (!dataset || dataset.length === 0) return;

        this.destroy();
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
                        if (typeof ranking.clearSortCriteria === 'function') ranking.clearSortCriteria();
                        if (typeof ranking.clearGroupCriteria === 'function') ranking.clearGroupCriteria();
                        ranking.children.forEach(c => {
                            if (typeof c.setFilter === 'function') c.setFilter(null);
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

        this.destroy();
        this.root.innerHTML = '';

        try {
            this.instance = LineUpJS.asLineUp(this.root, dataset);
            if (dump) {
                if (typeof this.instance.restore === 'function') {
                    this.instance.restore(dump);
                } else if (this.instance.data && typeof this.instance.data.restore === 'function') {
                    this.instance.data.restore(dump);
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

            // Find the side panel (config panel) width and position
            const sidePanel = this.root.querySelector('.lu-side-panel') || this.root.querySelector('.lineup-side-panel');
            const sidePanelWidth = (sidePanel && sidePanel.offsetWidth > 0) ? sidePanel.offsetWidth : 280;
            const containerWidth = this.root.clientWidth;

            // Space available for the table body: container width minus the config panel and buffer
            // (128px padding/margin allowance ensures zero horizontal overflow or spurious scrollbars)
            const targetAvailableWidth = containerWidth - sidePanelWidth - 128;

            if (targetAvailableWidth <= 150) return;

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

                // Minimum readable width of 80px and hard maximum cap of 200px
                const clampedWidth = Math.max(80, Math.min(calculatedWidth, 200));

                resizableCols.forEach(col => {
                    if (typeof col.setWidth === 'function') {
                        col.setWidth(clampedWidth);
                    }
                });
            }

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

        const cols = [
            ...(Array.isArray(ranking.children) ? ranking.children : []),
            ...(Array.isArray(ranking.flatColumns) ? ranking.flatColumns : [])
        ];
        const findCol = (name) => cols.find(c => c?.desc?.column === name || c?.desc?.label === name);

        let applied = 0;
        const skipped = new Set();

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

        this.update();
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
        if (this.instance) {
            try {
                this.instance.destroy();
            } catch (e) { }
            this.instance = null;
        }
    }
}
