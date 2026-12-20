/**
 * SandDance Manager Module
 * Handles WebGL unit-visualization via Microsoft SandDance and Vega.
 * Supports particle unrolling/disaggregation, axis/color mapping, and PNG export.
 */

import { detectType, getInitialViewColumns } from './data-transform.js';
import { bindSidebarToggle, isInternalColumn } from './studio-utils.js';

export class SandDanceManager {
    constructor(options = {}) {
        this.getData = options.getData || (() => []);
        this.viewer = null;

        // DOM elements
        this.root = document.getElementById('sanddance-root');
        this.container = document.getElementById('sanddance-container');
        this.toolbar = document.getElementById('sanddance-toolbar');
        this.chartSelect = document.getElementById('sanddance-chart-type');
        this.xSelect = document.getElementById('sanddance-x-axis');
        this.ySelect = document.getElementById('sanddance-y-axis');
        this.colorSelect = document.getElementById('sanddance-color');
        this.sortSelect = document.getElementById('sanddance-sort');
        this.facetSelect = document.getElementById('sanddance-facet');
        this.noIdInfo = document.getElementById('sanddance-no-id-info');
        this.disaggregateCheck = document.getElementById('sanddance-disaggregate-check');
        this.disaggregateContainer = document.getElementById('sanddance-disaggregate-container');
        this.disaggregateCol = document.getElementById('sanddance-disaggregate-col');
        this.disaggregateInfo = document.getElementById('sanddance-disaggregate-info');
        this.totalStyleSelect = document.getElementById('sanddance-total-style');
        this.totalStyleGroup = document.getElementById('sanddance-total-style-group');
        this.xLabel = document.getElementById('sanddance-x-label');
        this.yLabel = document.getElementById('sanddance-y-label');
        this.xGroup = document.getElementById('sanddance-x-group');
        this.yGroup = document.getElementById('sanddance-y-group');
        this.chartHint = document.getElementById('sanddance-chart-hint');
        this.exportBtn = document.getElementById('sanddance-export-btn');
        this.collapseBtn = document.getElementById('sanddance-controls-collapse-btn');
        this.canvasWrapper = document.getElementById('sanddance-canvas-wrapper');
        this.panelContainer = document.getElementById('sanddance-panel-container');
        this.panelGroup = document.getElementById('sanddance-panel-group');
        this.tooltipCheck = document.getElementById('sanddance-tooltip-check');
        this.tooltipsEnabled = true;
        this.currentMouseX = 0;
        this.currentMouseY = 0;
        this.activeTooltipEl = null;
        this.mutationObserver = null;
        this.resizeObserver = null;
        this.resizeTimeout = null;
        this.hasRenderedData = false;
        this.lastDataLength = 0;
        this._lastRenderData = null;
        this._lastSourceDataRef = null;
        this._disaggregateCapped = false;
        this._onWindowMouseMove = null;
        this._clickTimer = null;
    }

    isColNumeric(data, colName, maxSamples = 50) {
        if (!colName || !data || data.length === 0) return false;
        let seen = 0;
        for (let r = 0; r < data.length && seen < maxSamples; r++) {
            const v = data[r][colName];
            if (v !== null && v !== undefined && v !== '') {
                seen++;
                if (detectType(v) === 'Number') return true;
                return false;
            }
        }
        return false;
    }

    detectColumnType(data, colName, maxSamples = 50) {
        if (!colName || !data || data.length === 0) return null;
        let checked = 0;
        for (let r = 0; r < data.length && checked < maxSamples; r++) {
            const v = data[r][colName];
            if (v !== null && v !== undefined && v !== '') {
                checked++;
                return detectType(v);
            }
        }
        return null;
    }

    init() {
        this.initViewer();
        this.setupPanelObserver();
        this.setupResizeObserver();
        this.updateLabelsForChartType();
        this.updateTotalStyleVisibility();
        this.toolbarToggle = bindSidebarToggle({
            sidebar: this.toolbar,
            collapseBtn: this.collapseBtn,
            storageKey: 'sanddance_toolbar_collapsed',
            onToggle: () => setTimeout(() => this.scheduleResize(), 300)
        });
        if (window.innerWidth < 900) {
            this.setToolbarCollapsed(true);
        }
        this.bindEvents();
    }

    setToolbarCollapsed(collapsed) {
        this.toolbarToggle?.setCollapsed(collapsed);
    }

    relocatePanel() {
        if (!this.panelContainer) return;
        let panel = (this.root && this.root.querySelector('.sanddance-panel')) ||
            (this.canvasWrapper && this.canvasWrapper.querySelector('.sanddance-panel')) ||
            document.querySelector('#sanddance-container .sanddance-panel') ||
            document.querySelector('.sanddance-panel');

        if (!panel && this.viewer && this.viewer.presenter) {
            try {
                const prefix = (this.viewer.presenter.style && this.viewer.presenter.style.cssPrefix) || 'sanddance-';
                panel = document.createElement('div');
                panel.className = `${prefix}panel`;
                const vegaControls = document.createElement('div');
                vegaControls.className = `${prefix}vegaControls`;
                const legend = document.createElement('div');
                legend.className = `${prefix}legend`;
                panel.appendChild(vegaControls);
                panel.appendChild(legend);
                this.panelContainer.appendChild(panel);
            } catch (e) {
                console.warn('Could not ensure sanddance-panel:', e);
            }
        }

        if (panel) {
            if (panel.parentElement !== this.panelContainer) {
                this.panelContainer.appendChild(panel);
            }
            if (this.panelGroup) {
                this.panelGroup.classList.remove('hidden');
            }
            this.bindSelectionButtons();
        }
    }

    bindSelectionButtons() {
        if (!this.panelContainer || !this.viewer) return;
        const buttons = this.panelContainer.querySelectorAll('button');
        buttons.forEach(btn => {
            if (btn._sdBound) return;
            btn._sdBound = true;
            btn.addEventListener('click', () => {
                setTimeout(() => this.updateSelectionButtons(), 120);
            });
        });
        this.updateSelectionButtons();
    }

    updateSelectionButtons(search) {
        if (!this.panelContainer || !this.viewer) return;
        let hasSelection = false;
        let selectedRecords = [];
        try {
            const sel = search || (typeof this.viewer.getSelection === 'function' ? this.viewer.getSelection() : null);
            if (sel) {
                if (Array.isArray(sel.selectedData) && sel.selectedData.length > 0) {
                    hasSelection = true;
                    selectedRecords = sel.selectedData;
                } else if (Array.isArray(sel.search) && sel.search.length > 0) {
                    hasSelection = true;
                } else if (sel.search) {
                    hasSelection = true;
                } else if (Array.isArray(sel) && sel.length > 0) {
                    hasSelection = true;
                    selectedRecords = sel;
                } else if (sel.active) {
                    hasSelection = true;
                }
            }
        } catch (e) { }

        const buttons = this.panelContainer.querySelectorAll('button');
        buttons.forEach(btn => {
            const txt = (btn.textContent || '').trim().toLowerCase();
            if (txt === 'deselect' || txt === 'isolate' || txt === 'exclude') {
                btn.disabled = !hasSelection;
            }
        });

        // Broadcast selection to CohortDriver / Copilot HUD
        if (hasSelection && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
            window.dispatchEvent(new CustomEvent('sanddance:selection', {
                detail: { selectedRecords, count: selectedRecords.length }
            }));
        }
    }

    setupPanelObserver() {
        if (this.mutationObserver || !this.root) return;
        this.mutationObserver = new MutationObserver((mutations) => {
            for (const m of mutations) {
                for (const node of m.addedNodes) {
                    if (node.nodeType === Node.ELEMENT_NODE) {
                        if (node.classList && (node.classList.contains('sanddance-panel') || node.classList.contains('sanddance-vegaControls') || node.classList.contains('vega-bind'))) {
                            this.relocatePanel();
                            return;
                        }
                        if (node.querySelector && node.querySelector('.sanddance-panel, .sanddance-vegaControls, .vega-bind')) {
                            this.relocatePanel();
                            return;
                        }
                    }
                }
            }
        });
        this.mutationObserver.observe(this.root, { childList: true, subtree: true });
        if (this.canvasWrapper && this.canvasWrapper !== this.root) {
            this.mutationObserver.observe(this.canvasWrapper, { childList: true });
        }
        if (this.panelContainer) {
            this.mutationObserver.observe(this.panelContainer, { childList: true, subtree: true });
        }
    }

    setupResizeObserver() {
        if (this.resizeObserver || !this.canvasWrapper || typeof ResizeObserver === 'undefined') return;
        this.resizeObserver = new ResizeObserver((entries) => {
            for (const entry of entries) {
                const { width, height } = entry.contentRect;
                if (width > 50 && height > 50 && this.hasRenderedData && this.container && !this.container.classList.contains('hidden')) {
                    this.scheduleResize();
                }
            }
        });
        this.resizeObserver.observe(this.canvasWrapper);
    }

    scheduleResize() {
        if (this.resizeTimeout) clearTimeout(this.resizeTimeout);
        this.resizeTimeout = setTimeout(() => {
            this.resize();
        }, 80);
    }

    resize() {
        if (!this.viewer || !this.hasRenderedData || !this.container || this.container.classList.contains('hidden')) {
            return;
        }
        // Prefer lightweight presenter resize before falling back to re-rendering cached data.
        if (this.viewer.presenter && typeof this.viewer.presenter.resize === 'function') {
            try {
                const { width, height } = this.getViewportSize();
                this.viewer.presenter.resize(width, height);
                return;
            } catch (e) {
                console.warn('SandDance presenter.resize failed, falling back to cached render:', e);
            }
        }
        if (this._lastRenderData && this._lastRenderData.length > 0) {
            this.render(true);
        }
    }

    getViewportSize() {
        const wrapper = this.canvasWrapper || document.getElementById('sanddance-canvas-wrapper');
        const wrapperRect = wrapper ? wrapper.getBoundingClientRect() : { width: 0, height: 0 };
        const containerRect = this.container ? this.container.getBoundingClientRect() : { width: 0, height: 0 };
        const isCollapsed = this.toolbar && this.toolbar.classList.contains('collapsed');
        const toolbarWidth = isCollapsed ? 0 : 270;

        const availWidth = Math.floor(
            (wrapper && wrapper.clientWidth > 0 ? wrapper.clientWidth : 0) ||
            wrapperRect.width ||
            (containerRect.width > toolbarWidth ? containerRect.width - toolbarWidth : 0) ||
            (window.innerWidth > toolbarWidth + 60 ? window.innerWidth - toolbarWidth - 60 : 600)
        );
        const availHeight = Math.floor(
            (wrapper && wrapper.clientHeight > 0 ? wrapper.clientHeight : 0) ||
            wrapperRect.height ||
            (containerRect.height > 100 ? containerRect.height - 100 : 0) ||
            Math.max(window.innerHeight - 210, 400)
        );
        return {
            width: Math.max(availWidth, 300),
            height: Math.max(availHeight, 300)
        };
    }

    initViewer() {
        if (!this.viewer && window.SandDance && window.vega && this.root) {
            try {
                SandDance.use(vega);
                if (SandDance.VegaMorphCharts && SandDance.VegaMorphCharts.Presenter) {
                    const proto = SandDance.VegaMorphCharts.Presenter.prototype;
                    if (!proto._origGetElement) {
                        proto._origGetElement = proto.getElement;
                        proto.getElement = function (type) {
                            let el = this._origGetElement(type);
                            if (!el && typeof document !== 'undefined') {
                                const typeName = typeof type === 'number'
                                    ? (SandDance.VegaMorphCharts.PresenterElement[type] || '')
                                    : (typeof type === 'string' ? type : '');
                                const prefix = (this.style && this.style.cssPrefix) || 'sanddance-';
                                if (typeName) {
                                    el = document.querySelector(`.${prefix}${typeName}`) ||
                                        document.querySelector(`[class*="${typeName}"]`);
                                }
                                if (!el && (type === 2 || type === 'panel')) {
                                    el = document.querySelector('.sanddance-panel') ||
                                        document.getElementById('sanddance-panel-container');
                                }
                            }
                            return el;
                        };
                    }
                }
                this.viewer = new SandDance.Viewer(this.root, {
                    onError: (errs) => {
                        console.error("SandDance Viewer internal errors:", Array.isArray(errs) ? errs.join("; ") : errs);
                    },
                    onSelect: (search) => {
                        this.updateSelectionButtons(search);
                    },
                    onSelectionChanged: (search) => {
                        this.updateSelectionButtons(search);
                    },
                    onDataFilter: () => {
                        this.updateSelectionButtons();
                    },
                    tooltipOptions: {
                        prepareDataItem: (item) => item,
                        create: (props) => {
                            if (!this.tooltipsEnabled) {
                                return { destroy: () => { } };
                            }
                            return this.createTooltip(props);
                        }
                    }
                });
                this.relocatePanel();
            } catch (err) {
                console.error("SandDance initialization error:", err);
            }
        }
        return this.viewer;
    }

    createTooltip(props) {
        if (!props || !this.tooltipsEnabled) return { update: () => { }, destroy: () => { } };
        const data = props.dataItem || props.datum || props.item || props.data || (typeof props === 'object' && !props.event && !props.position ? props : null);
        if (!data || typeof data !== 'object') return { update: () => { }, destroy: () => { } };

        if (this.activeTooltipEl && this.activeTooltipEl.parentElement) {
            this.activeTooltipEl.parentElement.removeChild(this.activeTooltipEl);
            this.activeTooltipEl = null;
        }

        const tooltipEl = document.createElement('div');
        tooltipEl.className = 'sanddance-custom-tooltip';

        const escapeHtml = (str) => {
            const div = document.createElement('div');
            div.textContent = str;
            return div.innerHTML;
        };

        const updateContent = (p) => {
            const currentItem = p?.dataItem || p?.datum || p?.item || p?.data || (typeof p === 'object' && !p?.event && !p?.position ? p : null) || data;
            if (!currentItem || typeof currentItem !== 'object') return;

            const entries = Object.entries(currentItem).filter(([key]) => {
                const lk = key.toLowerCase();
                return !key.startsWith('__') && !key.startsWith('GL_') && lk !== 'id' && !lk.includes('sanddance');
            });

            if (entries.length === 0) return;

            let html = '<div class="sanddance-tooltip-header"><i class="fa-solid fa-circle-info" style="font-size: 0.7rem;"></i><span>Data Point</span></div><div class="sanddance-tooltip-grid">';
            for (const [key, val] of entries) {
                let displayVal = '-';
                if (val !== null && val !== undefined && val !== '') {
                    if (typeof val === 'number') {
                        displayVal = Number.isInteger(val) ? val.toLocaleString() : val.toLocaleString(undefined, { maximumFractionDigits: 3 });
                    } else {
                        displayVal = String(val);
                    }
                }
                html += `<span class="sanddance-tooltip-key">${escapeHtml(key)}:</span><span class="sanddance-tooltip-val">${escapeHtml(displayVal)}</span>`;
            }
            html += '</div>';
            tooltipEl.innerHTML = html;
        };

        const updatePosition = (p) => {
            const e = p?.event;
            const src = (e && e.srcEvent) || e || {};
            let clientX = src.clientX ?? (e && e.clientX);
            let clientY = src.clientY ?? (e && e.clientY);

            if (clientX === undefined && p?.position && Array.isArray(p.position)) {
                const rootRect = this.root ? this.root.getBoundingClientRect() : { left: 0, top: 0 };
                clientX = rootRect.left + p.position[0];
                clientY = rootRect.top + p.position[1];
            }

            if (clientX === undefined || clientX === null) {
                clientX = this.currentMouseX || 20;
                clientY = this.currentMouseY || 20;
            }

            const offset = 14;
            const rect = tooltipEl.getBoundingClientRect();
            let left = clientX + offset;
            let top = clientY + offset;

            if (left + rect.width > window.innerWidth - 12) {
                left = Math.max(10, clientX - rect.width - offset);
            }
            if (top + rect.height > window.innerHeight - 12) {
                top = Math.max(10, clientY - rect.height - offset);
            }

            tooltipEl.style.left = `${left}px`;
            tooltipEl.style.top = `${top}px`;
        };

        updateContent(props);
        document.body.appendChild(tooltipEl);
        this.activeTooltipEl = tooltipEl;
        updatePosition(props);

        return {
            update: (updateProps) => {
                if (!this.tooltipsEnabled) {
                    if (tooltipEl.parentElement) tooltipEl.parentElement.removeChild(tooltipEl);
                    return;
                }
                if (updateProps) {
                    updateContent(updateProps);
                    updatePosition(updateProps);
                }
            },
            destroy: () => {
                if (tooltipEl && tooltipEl.parentElement) {
                    tooltipEl.parentElement.removeChild(tooltipEl);
                }
                if (this.activeTooltipEl === tooltipEl) {
                    this.activeTooltipEl = null;
                }
            }
        };
    }

    reset() {
        if (this.activeTooltipEl && this.activeTooltipEl.parentElement) {
            this.activeTooltipEl.parentElement.removeChild(this.activeTooltipEl);
            this.activeTooltipEl = null;
        }
        if (this.viewer && this.hasRenderedData) {
            try {
                if (typeof this.viewer.reset === 'function') {
                    const p = this.viewer.reset();
                    if (p && typeof p.catch === 'function') {
                        p.catch(() => { });
                    }
                }
            } catch (e) { }
        }
        this.hasRenderedData = false;
        this.lastDataLength = 0;
        this._lastRenderData = null;
        this._lastSourceDataRef = null;
        this._disaggregateCapped = false;
        const gpuBadge = document.getElementById('sanddance-gpu-indicator');
        if (gpuBadge) {
            gpuBadge.classList.add('hidden');
            gpuBadge.innerHTML = '';
        }
        if (this.chartSelect) this.chartSelect.value = 'stacks';
        if (this.totalStyleSelect) this.totalStyleSelect.value = '';
        [this.xSelect, this.ySelect, this.colorSelect, this.sortSelect, this.facetSelect, this.disaggregateCol].forEach(el => {
            if (el) {
                el.value = '';
                el.innerHTML = '';
            }
        });
        if (this.disaggregateCheck) this.disaggregateCheck.checked = false;
        if (this.disaggregateContainer) this.disaggregateContainer.classList.add('hidden');
        if (this.disaggregateInfo) this.disaggregateInfo.textContent = 'Unrolls rows by numerical count';
        if (this.noIdInfo) this.noIdInfo.classList.add('hidden');
        if (this.panelGroup) this.panelGroup.classList.add('hidden');
        this.updateLabelsForChartType();
        this.updateTotalStyleVisibility();
    }

    updateLabelsForChartType() {
        const chartType = (this.chartSelect && this.chartSelect.value) || 'stacks';
        const totalStyle = (this.totalStyleSelect && this.totalStyleSelect.value) || '';
        if (!this.xLabel || !this.yLabel) return;

        if (chartType === 'treemap') {
            this.xLabel.textContent = 'Group By (Category)';
            this.yLabel.textContent = 'Size By (Measure)';
            if (this.xSelect) this.xSelect.disabled = false;
            if (this.ySelect) this.ySelect.disabled = false;
            if (this.chartHint) {
                this.chartHint.style.display = 'block';
                this.chartHint.textContent = 'Treemap tiles are grouped by Category and sized by Measure.';
            }
        } else if (chartType === 'strips') {
            this.xLabel.textContent = 'X Axis (Unused for Strips)';
            this.yLabel.textContent = 'Size By (Measure)';
            if (this.xSelect) this.xSelect.disabled = true;
            if (this.ySelect) this.ySelect.disabled = false;
            if (this.chartHint) {
                this.chartHint.style.display = 'block';
                this.chartHint.textContent = 'Strips packs units into a continuous ribbon. Use Color By or Facet By for grouping.';
            }
        } else if (chartType === 'grid') {
            this.xLabel.textContent = 'X Axis (Unused for Grid)';
            this.yLabel.textContent = 'Y Axis (Unused for Grid)';
            if (this.xSelect) this.xSelect.disabled = true;
            if (this.ySelect) this.ySelect.disabled = true;
            if (this.chartHint) {
                this.chartHint.style.display = 'block';
                this.chartHint.textContent = 'Grid organizes all units into a regular matrix. Use Color By or Sort By.';
            }
        } else if (chartType === 'stacks') {
            this.xLabel.textContent = 'Category (X Axis)';
            this.yLabel.textContent = 'Measure (Y Axis)';
            if (this.xSelect) this.xSelect.disabled = false;
            if (this.ySelect) this.ySelect.disabled = false;
            if (this.chartHint) {
                this.chartHint.style.display = 'block';
                this.chartHint.textContent = 'Stacks builds 3D columns of particles grouped by category and ordered by measure.';
            }
        } else if (chartType === 'barchart' || chartType === 'barchartV') {
            this.xLabel.textContent = 'Category (X Axis)';
            if (this.xSelect) this.xSelect.disabled = false;
            if (this.ySelect) this.ySelect.disabled = false;
            if (totalStyle.startsWith('sum')) {
                this.yLabel.textContent = 'Measure to Sum (Y Axis)';
            } else {
                this.yLabel.textContent = 'Height: Particle Count';
            }
            if (this.chartHint) this.chartHint.style.display = 'none';
        } else if (chartType === 'barchartH') {
            if (this.xSelect) this.xSelect.disabled = false;
            if (this.ySelect) this.ySelect.disabled = false;
            if (totalStyle.startsWith('sum')) {
                this.xLabel.textContent = 'Measure to Sum (X Axis)';
            } else {
                this.xLabel.textContent = 'Length: Particle Count';
            }
            this.yLabel.textContent = 'Category (Y Axis)';
            if (this.chartHint) this.chartHint.style.display = 'none';
        } else {
            this.xLabel.textContent = 'X Axis';
            this.yLabel.textContent = 'Y Axis';
            if (this.xSelect) this.xSelect.disabled = false;
            if (this.ySelect) this.ySelect.disabled = false;
            if (this.chartHint) this.chartHint.style.display = 'none';
        }
    }

    ensureValidColumnsForChartType() {
        const currentData = this.getData();
        if (!currentData || currentData.length === 0) return;
        const chartType = (this.chartSelect && this.chartSelect.value) || 'stacks';
        const totalStyle = (this.totalStyleSelect && this.totalStyleSelect.value) || '';

        const initialCols = getInitialViewColumns(currentData);
        const cols = Object.keys(currentData[0]).filter(c => !isInternalColumn(c));
        const numericCols = cols.filter(c => this.isColNumeric(currentData, c));
        const categoricalCols = cols.filter(c => !this.isColNumeric(currentData, c));

        if (chartType === 'stacks') {
            if (this.xSelect && (!this.xSelect.value || initialCols.idColumns.includes(this.xSelect.value))) {
                if (initialCols.categoricalCol) {
                    this.xSelect.value = initialCols.categoricalCol;
                }
            }
            if (this.ySelect && (!this.ySelect.value || this.ySelect.value === this.xSelect.value) && initialCols.numericCol) {
                this.ySelect.value = initialCols.numericCol;
            }
        } else if (chartType === 'treemap') {
            // Ensure Group By is preferably categorical and Size By is numeric
            if (this.xSelect && !this.xSelect.value && categoricalCols.length > 0) {
                this.xSelect.value = categoricalCols[0];
            }
            if (this.ySelect && (!this.ySelect.value || !this.isColNumeric(currentData, this.ySelect.value)) && numericCols.length > 0) {
                this.ySelect.value = numericCols[0];
            }
        } else if (chartType === 'strips') {
            if (this.ySelect && (!this.ySelect.value || !this.isColNumeric(currentData, this.ySelect.value)) && numericCols.length > 0) {
                this.ySelect.value = numericCols[0];
            }
            if (this.colorSelect && !this.colorSelect.value && categoricalCols.length > 0) {
                this.colorSelect.value = categoricalCols[0];
            }
        } else if (chartType.startsWith('bar') && totalStyle.startsWith('sum')) {
            const targetSelect = chartType === 'barchartH' ? this.xSelect : this.ySelect;
            if (targetSelect && (!targetSelect.value || !this.isColNumeric(currentData, targetSelect.value)) && numericCols.length > 0) {
                targetSelect.value = numericCols[0];
            }
        }
    }

    updateTotalStyleVisibility() {
        if (!this.totalStyleGroup) return;
        const chartType = (this.chartSelect && this.chartSelect.value) || '';
        if (chartType.startsWith('bar')) {
            this.totalStyleGroup.classList.remove('hidden');
        } else {
            this.totalStyleGroup.classList.add('hidden');
        }
    }

    getDisaggregatedData() {
        const currentData = this.getData();
        if (!currentData || currentData.length === 0) return [];
        if (!this.disaggregateCheck || !this.disaggregateCheck.checked) {
            return currentData.map(r => ({ ...r }));
        }

        let disaggCol = this.disaggregateCol ? this.disaggregateCol.value : '';
        if (!disaggCol) {
            const cols = Object.keys(currentData[0] || {});
            disaggCol = cols.find(c => /qty|quantity|count|amount|total|volume|headcount/i.test(c)) ||
                cols.find(c => typeof currentData[0][c] === 'number') || '';
            if (this.disaggregateCol && disaggCol) {
                this.disaggregateCol.value = disaggCol;
            }
        }
        if (!disaggCol) return currentData.map(r => ({ ...r }));

        this._disaggregateCapped = false;
        const maxTotalPoints = 250000;
        let totalCount = 0;
        let isCapped = false;
        let skippedRows = 0;
        const unrolled = [];

        for (let i = 0; i < currentData.length; i++) {
            const row = currentData[i];
            const rawVal = row[disaggCol];
            if (rawVal === undefined || rawVal === null || String(rawVal).trim() === '') {
                skippedRows++;
                continue;
            }
            const parsedNum = Number(String(rawVal).trim().replace(/,/g, ''));
            if (!isFinite(parsedNum) || parsedNum <= 0) {
                skippedRows++;
                continue;
            }
            let count = Math.round(parsedNum);
            if (count <= 0) {
                skippedRows++;
                continue;
            }

            if (totalCount + count > maxTotalPoints) {
                count = Math.max(0, maxTotalPoints - totalCount);
                isCapped = true;
            }

            for (let c = 0; c < count; c++) {
                const item = { ...row, _unit_id: totalCount + c + 1 };
                item[disaggCol] = 1;
                unrolled.push(item);
            }
            totalCount += count;
            if (isCapped) break;
        }

        this._disaggregateCapped = isCapped;
        if (this.disaggregateInfo) {
            const skippedNote = skippedRows > 0 ? ` (${skippedRows.toLocaleString()} non-positive/empty skipped)` : '';
            if (isCapped) {
                this.disaggregateInfo.textContent = `Expanded to ${unrolled.length.toLocaleString()} points (capped at ${maxTotalPoints.toLocaleString()})${skippedNote}`;
            } else {
                this.disaggregateInfo.textContent = `Expanded to ${unrolled.length.toLocaleString()} individual points${skippedNote}`;
            }
        }
        const gpuBadge = document.getElementById('sanddance-gpu-indicator');
        if (gpuBadge && isCapped) {
            gpuBadge.classList.remove('hidden');
            gpuBadge.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> Disaggregation capped at ${maxTotalPoints.toLocaleString()} points`;
        }

        return unrolled;
    }

    updateOptions() {
        const currentData = this.getData();
        if (!currentData || currentData.length === 0) return;
        const columns = Object.keys(currentData[0]).filter(c => !isInternalColumn(c));
        const initialCols = getInitialViewColumns(currentData);

        if (this.noIdInfo) {
            if (!initialCols.hasIdColumn) {
                this.noIdInfo.classList.remove('hidden');
            } else {
                this.noIdInfo.classList.add('hidden');
            }
        }

        const selects = [this.xSelect, this.ySelect, this.colorSelect, this.sortSelect, this.facetSelect];

        selects.forEach((sel, index) => {
            if (!sel) return;
            const currentVal = sel.value;
            sel.innerHTML = '';
            if (index >= 2) {
                const noneOpt = document.createElement('option');
                noneOpt.value = "";
                noneOpt.textContent = "None";
                sel.appendChild(noneOpt);
            }

            columns.forEach(col => {
                const opt = document.createElement('option');
                opt.value = col;
                opt.textContent = col;
                sel.appendChild(opt);
            });
            if (currentVal && columns.includes(currentVal)) {
                sel.value = currentVal;
            } else if (index === 0 && columns.length > 0) {
                sel.value = initialCols.categoricalCol || columns[0];
            } else if (index === 1 && columns.length > 1) {
                sel.value = initialCols.numericCol || (columns.find(c => c !== initialCols.categoricalCol) || columns[1]);
            } else {
                sel.value = "";
            }
        });

        if (this.disaggregateCol) {
            const currentDisagg = this.disaggregateCol.value;
            this.disaggregateCol.innerHTML = '';

            const numericCols = columns.filter(col => this.isColNumeric(currentData, col));

            const colsToUse = numericCols.length > 0 ? numericCols : columns;
            colsToUse.forEach(col => {
                const opt = document.createElement('option');
                opt.value = col;
                opt.textContent = col;
                this.disaggregateCol.appendChild(opt);
            });

            if (currentDisagg && colsToUse.includes(currentDisagg)) {
                this.disaggregateCol.value = currentDisagg;
            } else if (colsToUse.length > 0) {
                const matchName = colsToUse.find(c => /qty|quantity|count|amount|total|volume/i.test(c));
                this.disaggregateCol.value = matchName || colsToUse[0];
            }
        }
    }

    render(reuseCachedData = false) {
        const currentData = this.getData();
        if (!currentData || currentData.length === 0) return;

        let renderData;
        if (reuseCachedData && this._lastRenderData && this._lastSourceDataRef === currentData) {
            renderData = this._lastRenderData;
        } else {
            renderData = this.getDisaggregatedData();
            this._lastRenderData = renderData;
            this._lastSourceDataRef = currentData;
        }
        if (!renderData || renderData.length === 0) return;

        this.lastDataLength = renderData.length;

        const viewer = this.initViewer();
        if (!viewer) {
            console.warn("SandDance viewer could not be initialized");
            return;
        }

        const colorColumn = this.colorSelect ? this.colorSelect.value : '';
        let scheme = undefined;
        if (colorColumn) {
            const type = this.detectColumnType(renderData, colorColumn, 50);
            if (type) {
                scheme = (type === 'Number' || type === 'Date' || type === 'DateTime') ? 'viridis' : 'category10';
            }
        }

        const { width, height } = this.getViewportSize();

        const chartType = (this.chartSelect && this.chartSelect.value) || 'stacks';
        const xVal = (this.xSelect && this.xSelect.value) || undefined;
        const yVal = (this.ySelect && this.ySelect.value) || undefined;
        const totalStyle = (this.totalStyleSelect && this.totalStyleSelect.value) || undefined;

        const numericCols = Object.keys(renderData[0] || {}).filter(c => this.isColNumeric(renderData, c));
        const categoricalCols = Object.keys(renderData[0] || {}).filter(c => !this.isColNumeric(renderData, c));

        let sizeCol = undefined;
        let groupCol = undefined;
        let finalX = xVal;
        let finalY = yVal;

        if (chartType === 'treemap') {
            groupCol = xVal || categoricalCols[0] || undefined;
            sizeCol = this.isColNumeric(renderData, yVal) ? yVal : (numericCols[0] || undefined);
            finalX = undefined;
            finalY = undefined;
        } else if (chartType === 'strips') {
            sizeCol = this.isColNumeric(renderData, yVal) ? yVal : (numericCols[0] || undefined);
            finalX = undefined;
            finalY = undefined;
        } else if (chartType === 'grid') {
            finalX = undefined;
            finalY = undefined;
        } else if (chartType === 'barchart' || chartType === 'barchartV') {
            finalX = xVal;
            finalY = undefined;
            if (totalStyle && totalStyle.startsWith('sum')) {
                sizeCol = this.isColNumeric(renderData, yVal) ? yVal : (numericCols[0] || undefined);
            }
        } else if (chartType === 'barchartH') {
            finalX = undefined;
            finalY = yVal;
            if (totalStyle && totalStyle.startsWith('sum')) {
                sizeCol = this.isColNumeric(renderData, xVal) ? xVal : (numericCols[0] || undefined);
            }
        }

        const insight = {
            chart: chartType,
            columns: {
                x: finalX,
                y: finalY,
                group: groupCol,
                size: sizeCol,
                color: colorColumn || undefined,
                sort: (this.sortSelect && this.sortSelect.value) || undefined,
                facet: (this.facetSelect && this.facetSelect.value) || undefined,
            },
            scheme: scheme,
            size: {
                height: height,
                width: width,
            }
        };

        if (chartType.startsWith('bar') && totalStyle) {
            insight.totalStyle = totalStyle;
        }

        try {
            const startTime = performance.now();
            let p;
            if (typeof viewer.load === 'function') {
                p = viewer.load({ insight }, renderData);
            } else {
                p = viewer.render({ insight }, renderData);
            }

            const onFinish = () => {
                this.hasRenderedData = true;
                this.relocatePanel();
                const elapsed = performance.now() - startTime;
                const gpuBadge = document.getElementById('sanddance-gpu-indicator');
                if (gpuBadge && !this._disaggregateCapped) {
                    if (renderData.length >= 100000 && elapsed > 45) {
                        gpuBadge.classList.remove('hidden');
                        gpuBadge.innerHTML = `<i class="fa-solid fa-microchip"></i> High GPU Load (${Math.round(elapsed)}ms, ${renderData.length.toLocaleString()} points)`;
                    } else {
                        gpuBadge.classList.add('hidden');
                    }
                }
            };

            if (p && typeof p.then === 'function') {
                p.then(onFinish).catch(renderErr => {
                    console.warn("SandDance render notice:", renderErr);
                });
            } else {
                onFinish();
            }
        } catch (renderErr) {
            console.error("SandDance render error:", renderErr);
        }
    }

    bindEvents() {
        this._onWindowMouseMove = (e) => {
            if (e && e.clientX !== undefined) {
                this.currentMouseX = e.clientX;
                this.currentMouseY = e.clientY;
            }
        };
        window.addEventListener('mousemove', this._onWindowMouseMove, { passive: true });
        if (this.root) {
            this.root.addEventListener('click', () => {
                clearTimeout(this._clickTimer);
                this._clickTimer = setTimeout(() => this.updateSelectionButtons(), 80);
            });
        }
        [this.chartSelect, this.totalStyleSelect, this.xSelect, this.ySelect, this.colorSelect, this.sortSelect, this.facetSelect].forEach(el => {
            if (el) {
                el.addEventListener('change', () => {
                    if (el === this.chartSelect) {
                        this.updateLabelsForChartType();
                        this.updateTotalStyleVisibility();
                        this.ensureValidColumnsForChartType();
                    } else if (el === this.totalStyleSelect) {
                        this.ensureValidColumnsForChartType();
                    }
                    if (this.container && !this.container.classList.contains('hidden')) {
                        this.render();
                    }
                });
            }
        });

        if (this.disaggregateCheck) {
            this.disaggregateCheck.addEventListener('change', () => {
                if (this.disaggregateContainer) {
                    if (this.disaggregateCheck.checked) {
                        this.disaggregateContainer.classList.remove('hidden');
                    } else {
                        this.disaggregateContainer.classList.add('hidden');
                    }
                }
                if (this.container && !this.container.classList.contains('hidden')) {
                    this.render();
                }
            });
        }

        if (this.disaggregateCol) {
            this.disaggregateCol.addEventListener('change', () => {
                if (this.disaggregateCheck && this.disaggregateCheck.checked && this.container && !this.container.classList.contains('hidden')) {
                    this.render();
                }
            });
        }

        if (this.noIdInfo) {
            this.noIdInfo.addEventListener('click', () => {
                if (this.disaggregateCheck && !this.disaggregateCheck.checked) {
                    this.disaggregateCheck.checked = true;
                    this.disaggregateCheck.dispatchEvent(new Event('change'));
                }
            });
        }

        if (this.tooltipCheck) {
            this.tooltipCheck.addEventListener('change', () => {
                this.tooltipsEnabled = !!this.tooltipCheck.checked;
            });
        }


        if (this.exportBtn) {
            this.exportBtn.addEventListener('click', () => {
                const canvas = this.root?.querySelector('canvas');
                const warnExport = (msg) => {
                    const gpuBadge = document.getElementById('sanddance-gpu-indicator');
                    if (gpuBadge) {
                        gpuBadge.classList.remove('hidden');
                        gpuBadge.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> ${msg}`;
                    } else {
                        console.warn(msg);
                    }
                };
                if (!canvas || canvas.width === 0 || canvas.height === 0) {
                    warnExport('No chart canvas available to export.');
                    return;
                }
                try {
                    const dataUrl = canvas.toDataURL('image/png');
                    if (!dataUrl || dataUrl === 'data:,') {
                        warnExport('PNG export failed (empty image buffer).');
                        return;
                    }
                    // WebGL buffers without preserveDrawingBuffer export fully transparent.
                    const probe = document.createElement('canvas');
                    probe.width = Math.min(canvas.width, 64);
                    probe.height = Math.min(canvas.height, 64);
                    const ctx = probe.getContext('2d');
                    if (ctx) {
                        ctx.drawImage(canvas, 0, 0, probe.width, probe.height);
                        const pixels = ctx.getImageData(0, 0, probe.width, probe.height).data;
                        let hasVisiblePixel = false;
                        for (let i = 3; i < pixels.length; i += 4) {
                            if (pixels[i] !== 0) {
                                hasVisiblePixel = true;
                                break;
                            }
                        }
                        if (!hasVisiblePixel) {
                            warnExport('Exported WebGL frame was blank (try re-rendering before export).');
                            return;
                        }
                    }
                    const chartType = (this.chartSelect?.value || 'chart').toLowerCase().replace(/[^a-z0-9]+/g, '-');
                    const link = document.createElement('a');
                    link.download = `sanddance-${chartType}.png`;
                    link.href = dataUrl;
                    document.body.appendChild(link);
                    link.click();
                    document.body.removeChild(link);
                } catch (err) {
                    warnExport(`PNG export failed: ${err.message || err}`);
                }
            });
        }
    }

    destroy() {
        if (this.mutationObserver) {
            this.mutationObserver.disconnect();
            this.mutationObserver = null;
        }
        if (this.resizeObserver) {
            this.resizeObserver.disconnect();
            this.resizeObserver = null;
        }
        if (this.resizeTimeout) {
            clearTimeout(this.resizeTimeout);
            this.resizeTimeout = null;
        }
        if (this._clickTimer) {
            clearTimeout(this._clickTimer);
            this._clickTimer = null;
        }
        if (this._onWindowMouseMove) {
            window.removeEventListener('mousemove', this._onWindowMouseMove);
            this._onWindowMouseMove = null;
        }
        if (this.activeTooltipEl) {
            this.activeTooltipEl.remove();
            this.activeTooltipEl = null;
        }
        if (this.viewer && typeof this.viewer.finalize === 'function') {
            try { this.viewer.finalize(); } catch { }
            this.viewer = null;
        }
    }

    exportState() {
        return {
            chart: (this.chartSelect && this.chartSelect.value) || 'stacks',
            x: (this.xSelect && this.xSelect.value) || '',
            y: (this.ySelect && this.ySelect.value) || '',
            color: (this.colorSelect && this.colorSelect.value) || '',
            sort: (this.sortSelect && this.sortSelect.value) || '',
            facet: (this.facetSelect && this.facetSelect.value) || '',
            totalStyle: (this.totalStyleSelect && this.totalStyleSelect.value) || '',
            disaggregate: !!(this.disaggregateCheck && this.disaggregateCheck.checked),
            disaggregateCol: (this.disaggregateCol && this.disaggregateCol.value) || '',
            tooltips: this.tooltipsEnabled
        };
    }

    importState(state) {
        if (!state) return;
        this.updateOptions();
        if (state.chart !== undefined && this.chartSelect) this.chartSelect.value = state.chart;
        if (state.x !== undefined && this.xSelect) this.xSelect.value = state.x;
        if (state.y !== undefined && this.ySelect) this.ySelect.value = state.y;
        if (state.color !== undefined && this.colorSelect) this.colorSelect.value = state.color;
        if (state.sort !== undefined && this.sortSelect) this.sortSelect.value = state.sort;
        if (state.facet !== undefined && this.facetSelect) this.facetSelect.value = state.facet;
        if (state.totalStyle !== undefined && this.totalStyleSelect) this.totalStyleSelect.value = state.totalStyle;
        if (this.disaggregateCheck) {
            this.disaggregateCheck.checked = !!state.disaggregate;
            if (this.disaggregateContainer) {
                this.disaggregateContainer.classList.toggle('hidden', !state.disaggregate);
            }
        }
        if (state.disaggregateCol !== undefined && this.disaggregateCol) {
            this.disaggregateCol.value = state.disaggregateCol;
        }
        if (state.tooltips !== undefined && this.tooltipCheck) {
            this.tooltipsEnabled = !!state.tooltips;
            this.tooltipCheck.checked = !!state.tooltips;
        }
        this._disaggregateCapped = false;
        this.updateLabelsForChartType();
        this.updateTotalStyleVisibility();
        if (this.container && !this.container.classList.contains('hidden')) {
            this.render();
        }
    }
}
