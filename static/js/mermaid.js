/**
 * Mermaid Integration Module
 * Handles presets, UI controls, deterministic diagram generation from data,
 * AI diagram generation via backend agent, live rendering, zoom, and exports.
 */

import { aggregateValues, aggregateFlows, getInitialViewColumns, detectType } from './data-transform.js';
import {
    SHARED_CONFIG_OPTIONS,
    MERMAID_CONFIG_OPTIONS,
    splitFrontmatter,
    serializeFrontmatter,
    getPath,
    setPath,
    deletePath
} from './mermaid-config.js';
import { formatMermaidSyntax } from './spec-formatter.js';
import {
    exportSvg,
    extractStandaloneSvg,
    fetchAiDiagram,
    bindSidebarToggle,
    isInternalColumn,
    populateColumnSelects,
    bindAiModal,
    copyToClipboard,
    withButtonSpinner
} from './studio-utils.js';

export const MERMAID_DEMOS = {
    sankey: `sankey-beta

Agricultural 'waste',Bio-conversion,124.729
Bio-conversion,Liquid,0.597
Bio-conversion,Solid,110.11
Bio-conversion,Gas,28.297
Biofuels,Liquid,35
Biomass,Solid,280
Coal,Solid,150
Solid,Direct firing,400
Liquid,Transportation,35.597
Gas,Power generation,28.297`,
    radar: `radar-beta
    title Performance Evaluation
    axis quality["Quality"], speed["Speed"], reliability["Reliability"], innovation["Innovation"], efficiency["Efficiency"]
    curve alpha["Team Alpha"]{85, 70, 90, 60, 80}
    curve beta["Team Beta"]{65, 95, 75, 90, 85}
    max 100
    min 0
    graticule polygon
    ticks 5
    showLegend true`,
    treemap: `treemap-beta
    "Organization Budget"
        "Engineering"
            "Infrastructure": 220
            "Mobile": 140
            "Web": 90
        "Marketing"
            "Advertising": 160
            "Content": 90
        "Sales"
            "Enterprise": 250
            "SMB": 130`,
    flowchart: `flowchart TD
    subgraph Ingestion["1 · Ingestion"]
        A([Upload CSV]) --> B{Header valid?}
        B -- No --> C[/Log formatting error/]
        B -- Yes --> D[(Parse rows)]
    end
    subgraph Analysis["2 · Analysis"]
        D --> E[Detect column types]
        E --> F(Aggregate groups)
        F --> G{{Compute metrics}}
    end
    G --> H[Render visualizations]
    C --> H
    H --> I([Publish dashboards])
    classDef error fill:#fee2e2,stroke:#dc2626,color:#991b1b
    classDef done fill:#dcfce7,stroke:#16a34a,color:#166534
    class C error
    class I done
    linkStyle 0 stroke:#94a3b8,stroke-width:2px`,
    pie: `pie showData title Regional Revenue Distribution
    "North America" : 85
    "EMEA" : 64
    "APAC" : 52
    "LATAM" : 28`,
    xychart: `xychart-beta
    title "Department Headcount and Hiring"
    x-axis ["Engineering", "Marketing", "Sales", "Product", "Support"]
    y-axis "Headcount"
    bar [45, 25, 38, 20, 15]
    line [6, 3, 5, 2, 1]`,
    sequence: `sequenceDiagram
    autonumber
    participant C as Client
    participant A as API
    participant G as Agent
    participant T as Tools
    C->>A: POST /chat {message, data}
    activate A
    A->>G: Run ReAct analysis
    loop up to 5 iterations
        G->>T: execute_tool(schema)
        T-->>G: Observation result
    end
    alt valid mermaid code
        G-->>A: Final answer + diagram
    else invalid syntax
        G-->>A: Fallback preset
    end
    deactivate A
    A-->>C: Render diagram in UI
    Note over C,T: Live preview refreshes on every edit`,
    erDiagram: `erDiagram
    DEPARTMENT ||--o{ PROJECT : manages
    PROJECT ||--|{ EMPLOYEE : assigns
    EMPLOYEE }o--|| DEPARTMENT : belongs_to
    DEPARTMENT {
        string name PK
        int headcount
        float budget_k
    }
    PROJECT {
        string id PK
        string region
        float budget_k
    }
    EMPLOYEE {
        string id PK
        string name
        string role
    }
`
};

export const MERMAID_PRESETS = MERMAID_DEMOS;

const PRESET_CONFIGS = {
    sankey: { col1: 'Source Column', col2: 'Target Column', val: 'Value Column', agg: true },
    radar: { col1: 'Axis / Dimension Column', curves: true, agg: true },
    treemap: { col1: 'Category (Level 1)', col2: 'Subcategory (Level 2)', val: 'Value Column', agg: true, limit: true },
    xychart: { col1: 'Category (X-Axis)', col2: 'Value (Y-Axis Metric)', agg: true, limit: true },
    pie: { col1: 'Category Slices', col2: 'Value (Metric)', agg: true, limit: true },
    flowchart: { col1: 'Source Node', col2: 'Target Node', agg: true, limit: true },
    erDiagram: { col1: 'Primary Entity Column', col2: 'Related Entity Column (Optional)' }
};

const toAsciiSafe = (str) => String(str ?? '')
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue')
    .replace(/Ä/g, 'Ae').replace(/Ö/g, 'Oe').replace(/Ü/g, 'Ue')
    .replace(/ß/g, 'ss')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, '')
    .trim();

const stripNewlines = (str) => String(str ?? '').replace(/[\r\n]+/g, ' ').trim();

const safeQuote = (str) => stripNewlines(str).replace(/"/g, "'").replace(/[\[\]]/g, '').trim();

const safeExportName = (title, preset) => {
    const raw = stripNewlines(title) || preset || 'mermaid-chart';
    return raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'mermaid-chart';
};

const groupByKey = (items, keyFn) => {
    if (typeof Object.groupBy === 'function') return Object.groupBy(items, keyFn);
    return items.reduce((acc, item) => {
        const k = keyFn(item);
        (acc[k] = acc[k] || []).push(item);
        return acc;
    }, {});
};

const formatDateBucket = (val, unit) => {
    const str = String(val ?? '').trim();
    if (!unit || unit === 'none' || !str) return str;
    const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
    const d = isoMatch
        ? new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]))
        : new Date(str);
    if (isNaN(d.getTime())) return str;
    const y = d.getFullYear();
    const m = d.getMonth();
    const day = d.getDate();
    const pad2 = (n) => String(n).padStart(2, '0');
    if (unit === 'year') return String(y);
    if (unit === 'quarter') return `${y}-Q${Math.floor(m / 3) + 1}`;
    if (unit === 'month') return `${y}-${pad2(m + 1)}`;
    if (unit === 'day') return `${y}-${pad2(m + 1)}-${pad2(day)}`;
    if (unit === 'week') {
        const tmp = new Date(Date.UTC(y, m, day));
        const dayNum = tmp.getUTCDay() || 7;
        tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
        const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
        const weekNum = Math.ceil((((tmp - yearStart) / 86400000) + 1) / 7);
        return `${tmp.getUTCFullYear()}-W${pad2(weekNum)}`;
    }
    return str;
};

const isTemporalColumn = (data, col) => {
    if (!data || !col) return false;
    const sample = [];
    for (let i = 0; i < data.length && sample.length < 30; i++) {
        const v = data[i][col];
        if (v !== undefined && v !== null && String(v).trim() !== '') {
            sample.push(detectType(v));
        }
    }
    if (sample.length === 0) return false;
    const dateCount = sample.filter(t => t === 'Date' || t === 'DateTime').length;
    return dateCount / sample.length >= 0.8;
};

const aggregateCategory = (data, catCol, valCol, aggFunc, limit = 10, sortMode = 'default', bucketOther = true, options = {}) => {
    const nullMode = options.nullMode || 'hide';
    const dateUnit = options.dateUnit || 'none';
    const filteredRows = [];
    for (const r of data) {
        const rawVal = r[catCol];
        const isEmpty = rawVal === undefined || rawVal === null || String(rawVal).trim() === '';
        if (isEmpty && nullMode === 'hide') continue;
        filteredRows.push({ r, cat: isEmpty ? '(Empty)' : formatDateBucket(rawVal, dateUnit) });
    }
    const groups = groupByKey(filteredRows, item => item.cat);

    const entries = Object.entries(groups).map(([cat, items]) => {
        let vals;
        if (aggFunc === 'count') {
            vals = items.map(() => 1);
        } else {
            vals = [];
            for (const { r } of items) {
                if (!valCol || r[valCol] === undefined || r[valCol] === null || String(r[valCol]).trim() === '') {
                    if (nullMode === 'zero') vals.push(0);
                    continue;
                }
                const parsed = parseFloat(r[valCol]);
                if (!isNaN(parsed) && isFinite(parsed)) vals.push(parsed);
            }
            if (vals.length === 0) return [cat, NaN];
        }
        const res = Math.round(aggregateValues(vals, aggFunc) * 100) / 100;
        return [cat, res];
    });

    const valid = entries.filter(([, v]) => typeof v === 'number' && !isNaN(v));
    if (sortMode === 'desc' || sortMode === true) {
        valid.sort((a, b) => b[1] - a[1]);
    } else if (sortMode === 'asc') {
        valid.sort((a, b) => a[1] - b[1]);
    } else if (sortMode === 'alpha') {
        valid.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    }

    const totalCount = valid.length;
    if (!limit || limit <= 0 || totalCount <= limit) {
        return { items: valid, totalCount, bucketedCount: 0 };
    }

    const top = valid.slice(0, limit);
    const rest = valid.slice(limit);
    const canSumOther = bucketOther && (aggFunc === 'sum' || aggFunc === 'count' || aggFunc === 'none');
    if (canSumOther && rest.length > 0) {
        const otherSum = Math.round(rest.reduce((acc, [, v]) => acc + v, 0) * 100) / 100;
        top.push(['Other', otherSum]);
        return { items: top, totalCount, bucketedCount: rest.length };
    }
    return { items: top, totalCount, bucketedCount: 0 };
};


export class MermaidManager {
    constructor(options = {}) {
        this.getData = options.getData || (() => []);
        this.zoomLevel = 1.0;
        this.renderTimeout = null;
        this.titleTimeout = null;
        this._renderSeq = 0;
        this._pendingNotice = '';
        this._onWindowMouseMove = null;
        this._onWindowMouseUp = null;

        // DOM elements
        this.sidebar = document.getElementById('mermaid-sidebar');
        this.collapseBtn = document.getElementById('mermaid-collapse-btn');
        this.formatBtn = document.getElementById('mermaid-format-btn');
        this.textEditor = document.getElementById('mermaid-text-editor');
        this.presetSelect = document.getElementById('mermaid-chart-preset');
        this.chartTitleInput = document.getElementById('mermaid-chart-title');
        this.titleGroup = document.getElementById('mermaid-title-group');
        this.sourceCol = document.getElementById('mermaid-source-col');
        this.targetCol = document.getElementById('mermaid-target-col');
        this.curvesGroup = document.getElementById('mermaid-curves-group');
        this.curvesList = document.getElementById('mermaid-curves-list');
        this.curvesSelectAllBtn = document.getElementById('mermaid-curves-select-all');
        this.curvesClearBtn = document.getElementById('mermaid-curves-clear');
        this.valCol = document.getElementById('mermaid-val-col');
        this.aggFunc = document.getElementById('mermaid-agg-func');
        this.limitGroup = document.getElementById('mermaid-limit-group');
        this.sortOrderSelect = document.getElementById('mermaid-sort-order');
        this.topNSelect = document.getElementById('mermaid-top-n');
        this.dataModeGroup = document.getElementById('mermaid-data-mode-group');
        this.scaleModeSelect = document.getElementById('mermaid-scale-mode');
        this.nullHandlingSelect = document.getElementById('mermaid-null-handling');
        this.dateUnitGroup = document.getElementById('mermaid-date-unit-group');
        this.dateUnitSelect = document.getElementById('mermaid-date-unit');
        this.copyMdBtn = document.getElementById('mermaid-copy-md-btn');
        this.demoBtn = document.getElementById('mermaid-demo-btn');
        this.aiBtn = document.getElementById('mermaid-ai-btn');
        this.configPanel = document.getElementById('mermaid-config-panel');
        this.col1Group = document.getElementById('mermaid-col1-group');
        this.col2Group = document.getElementById('mermaid-col2-group');
        this.valGroup = document.getElementById('mermaid-val-group');
        this.aggGroup = document.getElementById('mermaid-agg-group');
        this.sourceLabel = document.getElementById('mermaid-source-label');
        this.targetLabel = document.getElementById('mermaid-target-label');
        this.valLabel = document.getElementById('mermaid-val-label');
        this.renderOutput = document.getElementById('mermaid-render-output');
        this.canvasWrapper = document.getElementById('mermaid-canvas-wrapper');
        this.errorNotice = document.getElementById('mermaid-error-notice');
        this.zoomInBtn = document.getElementById('mermaid-zoom-in');
        this.zoomOutBtn = document.getElementById('mermaid-zoom-out');
        this.zoomResetBtn = document.getElementById('mermaid-zoom-reset');
        this.exportPngBtn = document.getElementById('mermaid-export-png-btn');
        this.exportSvgBtn = document.getElementById('mermaid-export-svg-btn');
        this.controlsSidebar = document.getElementById('mermaid-controls-sidebar');
        this.controlsCollapseBtn = document.getElementById('mermaid-controls-collapse-btn');
        this.aiModal = document.getElementById('mermaid-ai-modal');
        this.aiModalPrompt = document.getElementById('mermaid-ai-prompt-input');
        this.aiModalCloseBtn = document.getElementById('close-mermaid-ai-modal-btn');
        this.aiModalCancelBtn = document.getElementById('cancel-mermaid-ai-modal-btn');
        this.aiModalSubmitBtn = document.getElementById('confirm-mermaid-ai-modal-btn');
        this.applyChatBtn = document.getElementById('mermaid-apply-chat-btn');
        this.pinCanvasBtn = document.getElementById('mermaid-pin-canvas-btn');
        this.sourceChartId = null;
        this.onApplyToChat = options.onApplyToChat || null;
        this.getDatasetName = options.getDatasetName || null;
        this.onAuthError = typeof options.onAuthError === 'function' ? options.onAuthError : null;
    }

    setSourceChartId(chartId) {
        this.sourceChartId = chartId;
        if (this.applyChatBtn) {
            this.applyChatBtn.innerHTML = chartId
                ? '<i class="fa-solid fa-arrows-rotate"></i><span>Update in Chat</span>'
                : '<i class="fa-solid fa-paper-plane"></i><span>Send to Chat</span>';
            this.applyChatBtn.title = chartId ? 'Update this diagram in the originating chat card' : 'Send this diagram to chat as a new card';
        }
    }

    loadDiagram(code, sourceChartId = null) {
        if (!code) return;
        this.setSourceChartId(sourceChartId);
        if (this.textEditor) this.textEditor.value = code;
        this.renderConfigPanel();
        this.updateUIControls();
        this.renderChart();
    }

    init() {
        if (window.mermaid) {
            try {
                mermaid.initialize({
                    startOnLoad: false,
                    theme: 'default',
                    securityLevel: 'strict',
                    fontFamily: 'Inter, -apple-system, sans-serif'
                });
            } catch (e) {
                console.warn("Mermaid init notice:", e);
            }
        }

        this.leftSidebarToggle = bindSidebarToggle({
            sidebar: this.sidebar,
            collapseBtn: this.collapseBtn,
            storageKey: 'mermaid_sidebar_collapsed'
        });
        this.controlsSidebarToggle = bindSidebarToggle({
            sidebar: this.controlsSidebar,
            collapseBtn: this.controlsCollapseBtn,
            storageKey: 'mermaid_controls_collapsed'
        });
        if (window.innerWidth < 900) {
            this.setControlsCollapsed(true);
        }

        this.bindEvents();
        this.updateColumnOptions();
        this.updateUIControls();

        const currentData = this.getData();
        if (currentData && currentData.length > 0) {
            this.generateFromData();
        } else {
            if (this.textEditor) this.textEditor.value = '';
            this.renderConfigPanel();
            this.renderChart();
        }
    }

    reset() {
        [this.sourceCol, this.targetCol, this.valCol].forEach(el => {
            if (el) {
                el.value = '';
                el.innerHTML = '';
            }
        });
        if (this.chartTitleInput) this.chartTitleInput.value = '';
        if (this.aggFunc) this.aggFunc.value = 'sum';
        if (this.sortOrderSelect) this.sortOrderSelect.value = 'default';
        if (this.topNSelect) this.topNSelect.value = '10';
        if (this.scaleModeSelect) this.scaleModeSelect.value = 'abs';
        if (this.nullHandlingSelect) this.nullHandlingSelect.value = 'hide';
        if (this.dateUnitSelect) this.dateUnitSelect.value = 'none';
        this.setSourceChartId(null);
        this.setZoom(1.0);
        this._pendingNotice = '';
        if (this.presetSelect) this.presetSelect.value = 'xychart';
        this.updateColumnOptions();
        this.updateUIControls();

        const currentData = this.getData();
        if (currentData && currentData.length > 0) {
            this.generateFromData();
        } else {
            if (this.textEditor) this.textEditor.value = '';
            this.renderConfigPanel();
            this.renderChart();
        }
    }

    showDemo(preset) {
        const p = preset || this.presetSelect?.value || 'xychart';
        const demo = MERMAID_DEMOS[p] || MERMAID_DEMOS.xychart;
        if (this.textEditor) {
            this.textEditor.value = demo;
        }
        this.renderConfigPanel();
        this.renderChart();
    }

    initCollapseState() {
        if (window.innerWidth < 900) {
            this.setControlsCollapsed(true);
        }
    }

    setControlsCollapsed(collapsed) {
        this.controlsSidebarToggle?.setCollapsed(collapsed);
    }

    setSidebarCollapsed(collapsed) {
        this.leftSidebarToggle?.setCollapsed(collapsed);
    }

    updateUIControls() {
        if (!this.presetSelect) return;
        const preset = this.presetSelect.value;
        const hasData = Boolean(this.getData()?.length);
        const cfg = PRESET_CONFIGS[preset];

        if (this.titleGroup) this.titleGroup.style.display = 'flex';
        if (this.col1Group) this.col1Group.style.display = cfg?.col1 ? 'flex' : 'none';
        if (this.col2Group) this.col2Group.style.display = cfg?.col2 ? 'flex' : 'none';
        if (this.curvesGroup) this.curvesGroup.style.display = cfg?.curves ? 'flex' : 'none';
        if (this.valGroup) this.valGroup.style.display = cfg?.val ? 'flex' : 'none';
        if (this.aggGroup) this.aggGroup.style.display = cfg?.agg ? 'flex' : 'none';
        if (this.limitGroup) this.limitGroup.style.display = cfg?.limit ? 'flex' : 'none';
        const dataModePresets = ['xychart', 'pie', 'treemap', 'radar', 'flowchart', 'sankey'];
        if (this.dataModeGroup) this.dataModeGroup.style.display = dataModePresets.includes(preset) ? 'flex' : 'none';
        const col1 = this.sourceCol ? this.sourceCol.value : '';
        const showDateUnit = ['xychart', 'pie', 'treemap'].includes(preset) && hasData && col1 && isTemporalColumn(this.getData(), col1);
        if (this.dateUnitGroup) this.dateUnitGroup.style.display = showDateUnit ? 'flex' : 'none';

        if (this.sourceLabel && cfg?.col1) this.sourceLabel.textContent = cfg.col1;
        if (this.targetLabel && cfg?.col2) this.targetLabel.textContent = cfg.col2;
        if (this.valLabel && cfg?.val) this.valLabel.textContent = cfg.val;

        if (this.demoBtn) {
            this.demoBtn.disabled = false;
            this.demoBtn.title = `Show sample ${preset} diagram`;
        }

        if (this.aiBtn) {
            this.aiBtn.disabled = !hasData;
            this.aiBtn.title = hasData
                ? `Generate ${preset} with AI agent using dataset`
                : 'Please load a CSV dataset or dummy data first';
        }
    }

    /** Rebuild the per-chart config panels clustered by category from frontmatter. */
    renderConfigPanel() {
        if (!this.configPanel || !this.presetSelect) return;
        // Skip rebuilding while the user is actively editing a control inside this panel.
        if (this.configPanel.contains(document.activeElement)) return;
        const options = MERMAID_CONFIG_OPTIONS[this.presetSelect.value] || [];
        const { config } = splitFrontmatter(this.textEditor ? this.textEditor.value : '');

        const openCategories = new Set();
        this.configPanel.querySelectorAll('.studio-config-details[open]').forEach(el => {
            if (el.dataset.category) openCategories.add(el.dataset.category);
        });

        this.configPanel.innerHTML = '';
        const allOptions = [...SHARED_CONFIG_OPTIONS, ...options];
        if (allOptions.length === 0) {
            this.configPanel.innerHTML = '<span class="mermaid-config-hint">No tunable options for this diagram.</span>';
            return;
        }

        const categories = [
            { id: 'styling', label: 'Style & Theme' },
            { id: 'labels', label: 'Labels & Text' },
            { id: 'layout', label: 'Axes & Layout' }
        ];

        categories.forEach(cat => {
            const catOptions = allOptions.filter(opt => (opt.category || 'styling') === cat.id);
            if (catOptions.length === 0) return;

            const details = document.createElement('details');
            details.className = 'control-group studio-config-details';
            details.dataset.category = cat.id;
            if (openCategories.has(cat.id)) {
                details.open = true;
            }

            const summary = document.createElement('summary');
            summary.className = 'studio-config-summary';
            summary.innerHTML = `<span class="cursor-pointer-no-margin">${cat.label}</span><i class="fa-solid fa-chevron-down details-chevron"></i>`;

            const content = document.createElement('div');
            content.className = 'vega-section-content';

            catOptions.forEach(opt => {
                const current = getPath(config, opt.path);
                const item = document.createElement('div');
                item.className = 'mermaid-config-item';
                item.dataset.path = opt.path.join('.');
                item.dataset.type = opt.type;
                item.dataset.key = opt.key;

                if (opt.type === 'toggle') {
                    const head = document.createElement('label');
                    head.className = 'curves-checkbox-item';
                    const control = document.createElement('input');
                    control.type = 'checkbox';
                    control.className = 'cfg-control';
                    if (opt.key === 'yAxisZero') {
                        const yMatch = (this.textEditor ? this.textEditor.value : '').match(/^\s*y-axis\s*(?:"([^"]*)")?\s*(?:(-?\d+(?:\.\d+)?)\s*-->\s*(-?\d+(?:\.\d+)?))?/m);
                        if (yMatch) {
                            control.checked = yMatch[2] !== undefined ? Number(yMatch[2]) === 0 : false;
                        } else {
                            control.checked = false;
                        }
                    } else {
                        control.checked = current !== undefined ? Boolean(current) : false;
                    }
                    control.addEventListener('change', () => this.applyConfig());

                    head.appendChild(control);
                    const span = document.createElement('span');
                    span.textContent = opt.label;
                    head.appendChild(span);
                    item.appendChild(head);
                } else {
                    const head = document.createElement('label');
                    head.className = 'curves-checkbox-item';
                    const enable = document.createElement('input');
                    enable.type = 'checkbox';
                    enable.className = 'cfg-enable';
                    enable.checked = current !== undefined;

                    const span = document.createElement('span');
                    span.textContent = opt.label;
                    head.appendChild(enable);
                    head.appendChild(span);

                    const control = this.buildConfigControl(opt, current !== undefined ? current : opt.default);
                    control.disabled = !enable.checked;
                    enable.addEventListener('change', () => {
                        control.disabled = !enable.checked;
                        this.applyConfig();
                    });
                    control.addEventListener('change', () => this.applyConfig());

                    item.appendChild(head);
                    item.appendChild(control);
                }
                content.appendChild(item);
            });

            details.appendChild(summary);
            details.appendChild(content);
            this.configPanel.appendChild(details);
        });
    }

    /** Build the value widget for a config option based on its declared type. */
    buildConfigControl(opt, value) {
        let el;
        if (opt.type === 'select') {
            el = document.createElement('select');
            el.className = 'control-select cfg-control';
            opt.options.forEach(o => {
                const option = document.createElement('option');
                option.value = o;
                option.textContent = o;
                el.appendChild(option);
            });
            el.value = String(value);
        } else {
            el = document.createElement('input');
            el.className = 'control-input cfg-control';
            el.type = opt.type === 'number' ? 'number' : 'text';
            if (opt.step) el.step = String(opt.step);
            el.value = value === undefined || value === null ? '' : String(value);
        }
        return el;
    }

    /**
     * Write enabled toggles into the diagram's frontmatter config and re-render.
     * Unchecked options are removed so the panel stays in sync with the code.
     */
    applyConfig() {
        if (!this.textEditor) return;
        const { frontmatter, body } = splitFrontmatter(this.textEditor.value);
        const config = frontmatter.config && typeof frontmatter.config === 'object' ? frontmatter.config : {};
        frontmatter.config = config;
        let updatedBody = body;

        this.configPanel?.querySelectorAll('.mermaid-config-item').forEach(item => {
            const path = item.dataset.path.split('.');
            const type = item.dataset.type;
            const key = item.dataset.key;

            if (type === 'toggle') {
                const control = item.querySelector('.cfg-control');
                if (control) {
                    if (key === 'yAxisZero') {
                        const yAxisRegex = /^([ \t]*y-axis\s*(?:"([^"]*)")?\s*)(?:(-?\d+(?:\.\d+)?)\s*-->\s*(-?\d+(?:\.\d+)?))?/m;
                        const yMatch = updatedBody.match(yAxisRegex);
                        if (yMatch) {
                            const titlePart = yMatch[2] !== undefined ? `"${yMatch[2]}"` : '';
                            if (control.checked) {
                                let maxVal = yMatch[4] !== undefined ? yMatch[4] : '';
                                if (!maxVal) {
                                    const numbers = Array.from(updatedBody.matchAll(/(?:bar|line)\s*(?:"[^"]*")?\s*\[([0-9.,\s-]+)\]/g))
                                        .flatMap(m => m[1].split(',').map(Number))
                                        .filter(n => !isNaN(n));
                                    const maxFound = numbers.length > 0 ? Math.max(...numbers) : 10;
                                    maxVal = maxFound > 0 ? String(Math.ceil(maxFound * 1.15)) : (numbers.length > 0 ? String(maxFound) : '10');
                                }
                                const newLine = `y-axis ${titlePart} 0 --> ${maxVal}`.replace(/\s+/g, ' ').trim();
                                updatedBody = updatedBody.replace(yAxisRegex, `    ${newLine}`);
                            } else if (yMatch[3] === undefined || Number(yMatch[3]) === 0) {
                                const newLine = `y-axis ${titlePart}`.trim();
                                updatedBody = updatedBody.replace(yAxisRegex, `    ${newLine}`);
                            }
                        }
                    } else {
                        if (control.checked) {
                            setPath(config, path, true);
                        } else {
                            deletePath(config, path);
                        }
                    }
                }
                return;
            }

            const enable = item.querySelector('.cfg-enable');
            const control = item.querySelector('.cfg-control');
            if (!enable.checked) {
                deletePath(config, path);
                return;
            }
            let value = control.value;
            if (value === '') {
                deletePath(config, path);
                return;
            }
            if (control.type === 'number') value = Number(value);
            setPath(config, path, value);
        });
        // Drop an empty config subtree so no dangling `config:` key is emitted.
        if (Object.keys(config).length === 0) delete frontmatter.config;
        this.textEditor.value = serializeFrontmatter(frontmatter) + updatedBody;
        this.renderChart();
    }

    updateColumnOptions() {
        const currentData = this.getData();
        if (!currentData || currentData.length === 0) return;
        const columns = Object.keys(currentData[0]).filter(c => !isInternalColumn(c));
        const initialCols = getInitialViewColumns(currentData);

        const numCol = initialCols.numericCol || columns.find(c => {
            const sample = currentData.find(r => r[c] !== null && r[c] !== undefined)?.[c];
            return typeof sample === 'number' || (!isNaN(parseFloat(sample)) && isFinite(sample));
        });
        const preset = this.presetSelect?.value || 'xychart';
        const prefersCategoricalTarget = ['sankey', 'treemap', 'flowchart', 'erDiagram'].includes(preset);
        const catTarget = columns.find(c => c !== initialCols.categoricalCol) || initialCols.categoricalCol || '';
        const targetDefault = prefersCategoricalTarget ? catTarget : (numCol || '');

        populateColumnSelects([
            { select: this.sourceCol, defaultVal: initialCols.categoricalCol, defaultIndex: 0 },
            { select: this.targetCol, defaultIndex: 1, defaultVal: targetDefault },
            { select: this.valCol, includeNone: true, noneText: 'Row Count (1 per row)', defaultVal: numCol || '' }
        ], columns);

        if (this.curvesList) {
            const numericCols = columns.filter(c => currentData.some(r => r[c] !== null && r[c] !== undefined && !isNaN(parseFloat(r[c]))));
            const prevChecked = Array.from(this.curvesList.querySelectorAll('input:checked')).map(i => i.value);
            this.curvesList.innerHTML = '';
            if (numericCols.length === 0) {
                this.curvesList.innerHTML = '<span class="curves-empty-hint">No numeric columns found</span>';
            } else {
                numericCols.forEach((col, cIdx) => {
                    const label = document.createElement('label');
                    label.className = 'curves-checkbox-item';
                    const chk = document.createElement('input');
                    chk.type = 'checkbox';
                    chk.value = col;
                    chk.checked = prevChecked.length > 0 ? prevChecked.includes(col) : true;
                    chk.addEventListener('change', () => {
                        if (this.presetSelect && this.presetSelect.value === 'radar') {
                            this.generateFromData();
                        }
                    });
                    label.appendChild(chk);
                    label.appendChild(document.createTextNode(col));
                    this.curvesList.appendChild(label);
                });
            }
        }

        this.updateUIControls();
    }

    generateFromData() {
        const currentData = this.getData();
        if (!currentData || currentData.length === 0) return;
        const preset = this.presetSelect?.value || 'xychart';
        const userTitle = this.chartTitleInput ? this.chartTitleInput.value.trim() : '';
        const col1 = this.sourceCol ? this.sourceCol.value : '';
        const col2 = this.targetCol ? this.targetCol.value : '';
        const valCol = this.valCol ? this.valCol.value : '';
        const aggFunc = this.aggFunc ? this.aggFunc.value : 'sum';
        const scaleMode = this.scaleModeSelect?.value || 'abs';
        const nullMode = this.nullHandlingSelect?.value || 'hide';
        const rawDateUnit = this.dateUnitSelect?.value || 'none';
        const dateUnit = rawDateUnit !== 'none' && ['xychart', 'pie', 'treemap'].includes(preset) && col1 && isTemporalColumn(currentData, col1)
            ? rawDateUnit
            : 'none';
        this._pendingNotice = '';

        if (preset === 'sankey') {
            const flowRows = nullMode === 'hide' ? currentData : currentData.map(r => {
                const next = { ...r };
                if (nullMode === 'label') {
                    if (col1 && (next[col1] === undefined || next[col1] === null || String(next[col1]).trim() === '')) next[col1] = '(Empty)';
                    if (col2 && (next[col2] === undefined || next[col2] === null || String(next[col2]).trim() === '')) next[col2] = '(Empty)';
                }
                if (nullMode === 'zero' && valCol && (next[valCol] === undefined || next[valCol] === null || String(next[valCol]).trim() === '')) {
                    next[valCol] = 0;
                }
                return next;
            });
            const topNRaw = this.topNSelect?.value || 'all';
            const sankeyLimit = topNRaw === 'all' ? 0 : (parseInt(topNRaw, 10) || 50);
            const topFlows = aggregateFlows(flowRows, {
                sourceCol: col1,
                targetCol: col2,
                valCol,
                aggFunc,
                limit: sankeyLimit
            });

            if (topFlows.length === 0) {
                this.textEditor.value = '';
                this.renderConfigPanel();
                this.renderChart();
                return;
            }

            const formatNode = (name) => `"${toAsciiSafe(stripNewlines(name)).replace(/"/g, "'") || 'Unknown'}"`;

            let code = `sankey-beta\n`;
            topFlows.forEach(({ source, target, value }) => {
                code += `${formatNode(source)},${formatNode(target)},${value}\n`;
            });
            this.textEditor.value = code;

        } else if (preset === 'radar') {
            const selectedCurves = this.curvesList
                ? Array.from(this.curvesList.querySelectorAll('input:checked')).map(i => i.value)
                : [];

            if (!col1 || selectedCurves.length === 0) {
                this.textEditor.value = '';
                this.renderConfigPanel();
                this.renderChart();
                return;
            }

            const axisRows = nullMode === 'hide'
                ? currentData.filter(r => r[col1] !== undefined && r[col1] !== null && String(r[col1]).trim() !== '')
                : currentData;
            const axisGroups = groupByKey(axisRows, r => {
                const raw = r[col1];
                return (raw !== undefined && raw !== null && String(raw).trim() !== '') ? String(raw).trim() : '(Empty)';
            });

            const topNRaw = this.topNSelect?.value || '10';
            const radarLimit = topNRaw === 'all' ? 0 : (parseInt(topNRaw, 10) || 10);
            const allAxes = Object.keys(axisGroups).sort((a, b) => axisGroups[b].length - axisGroups[a].length);
            const topAxes = radarLimit > 0 ? allAxes.slice(0, radarLimit) : allAxes;
            if (topAxes.length < 3) {
                this._pendingNotice = `Radar charts require at least 3 unique axes in "${col1}" (found ${topAxes.length}).`;
                this.textEditor.value = '';
                this.renderConfigPanel();
                this.renderChart();
                return;
            }
            if (allAxes.length > topAxes.length) {
                this._pendingNotice = `Showing top ${topAxes.length} of ${allAxes.length} unique axes.`;
            }

            const cleanAxes = topAxes.map((ax, idx) => `ax_${idx + 1}["${safeQuote(ax)}"]`);
            const titleStr = safeQuote(userTitle || `Comparison by ${col1}`);
            let code = `radar-beta\n    title "${titleStr}"\n    axis ${cleanAxes.join(', ')}\n`;

            selectedCurves.forEach((curveCol, cIdx) => {
                const valList = topAxes.map(ax => {
                    const vals = [];
                    for (const r of axisGroups[ax]) {
                        const v = r[curveCol];
                        if (v === undefined || v === null || String(v).trim() === '') {
                            if (nullMode === 'zero') vals.push(0);
                            continue;
                        }
                        vals.push(v);
                    }
                    return Math.round(aggregateValues(vals, aggFunc) * 100) / 100;
                });
                code += `    curve curve_${cIdx + 1}["${safeQuote(curveCol)}"]{${valList.join(', ')}}\n`;
            });
            code += `    showLegend true\n`;
            this.textEditor.value = code;

        } else if (preset === 'treemap') {
            if (!col1) {
                this.textEditor.value = '';
                this.renderConfigPanel();
                this.renderChart();
                return;
            }

            const rootTitleBase = stripNewlines(userTitle || `${col1} Distribution`).replace(/"/g, "'");
            const rootTitle = scaleMode === 'pct' ? `${rootTitleBase} (%)` : rootTitleBase;
            const tree = {};

            currentData.forEach(r => {
                const rawC1 = r[col1];
                const isEmptyC1 = rawC1 === undefined || rawC1 === null || String(rawC1).trim() === '';
                if (isEmptyC1 && nullMode === 'hide') return;
                const c1 = isEmptyC1 ? '(Empty)' : (stripNewlines(formatDateBucket(rawC1, dateUnit)) || '(Empty)');
                let c2 = null;
                if (col2 && col2 !== col1) {
                    const rawC2 = r[col2];
                    const isEmptyC2 = rawC2 === undefined || rawC2 === null || String(rawC2).trim() === '';
                    if (isEmptyC2 && nullMode === 'hide') return;
                    c2 = isEmptyC2 ? '(Empty)' : (stripNewlines(rawC2) || '(Empty)');
                }

                let v = null;
                if (valCol && aggFunc !== 'count') {
                    const raw = r[valCol];
                    if (raw === undefined || raw === null || String(raw).trim() === '') {
                        if (nullMode === 'zero') v = 0;
                        else return;
                    } else {
                        const p = parseFloat(raw);
                        if (isNaN(p) || !isFinite(p)) return;
                        v = Math.max(0, p);
                    }
                } else {
                    v = 1;
                }

                tree[c1] = tree[c1] || {};
                const subKey = c2 || '__self__';
                (tree[c1][subKey] = tree[c1][subKey] || []).push(v);
            });

            const sortMode = this.sortOrderSelect?.value || 'default';
            const topNRaw = this.topNSelect?.value || '10';
            const topNLimit = topNRaw === 'all' ? 0 : (parseInt(topNRaw, 10) || 10);
            let code = `treemap-beta\n    "${rootTitle}"\n`;
            let allC1 = Object.entries(tree).map(([c1Name, subMap]) => {
                const total = Object.values(subMap).flat().reduce((acc, v) => acc + v, 0);
                return [c1Name, subMap, total];
            });
            if (sortMode === 'desc') allC1.sort((a, b) => b[2] - a[2]);
            else if (sortMode === 'asc') allC1.sort((a, b) => a[2] - b[2]);
            else if (sortMode === 'alpha') allC1.sort((a, b) => a[0].localeCompare(b[0]));

            const topC1 = topNLimit > 0 ? allC1.slice(0, topNLimit) : allC1;
            const restC1 = topNLimit > 0 ? allC1.slice(topNLimit) : [];
            if (restC1.length > 0) {
                if (aggFunc === 'sum' || aggFunc === 'count' || aggFunc === 'none') {
                    const otherTotal = Math.round(restC1.reduce((acc, [, , t]) => acc + t, 0) * 100) / 100;
                    if (otherTotal > 0) {
                        topC1.push(['Other', { __self__: [otherTotal] }, otherTotal]);
                        this._pendingNotice = `Showing top ${topNLimit} of ${allC1.length} categories (${restC1.length} grouped into Other).`;
                    }
                } else {
                    this._pendingNotice = `Showing top ${topNLimit} of ${allC1.length} treemap categories.`;
                }
            }
            const treeNodes = [];
            let grandTotal = 0;
            topC1.forEach(([c1Name, subMap]) => {
                const subEntries = Object.entries(subMap);
                if (subEntries.length === 1 && subEntries[0][0] === '__self__') {
                    const totalVal = Math.round(aggregateValues(subEntries[0][1], aggFunc) * 100) / 100;
                    if (totalVal > 0) {
                        grandTotal += totalVal;
                        treeNodes.push({ name: c1Name, value: totalVal });
                    }
                } else {
                    const scored = subEntries
                        .map(([c2Name, vals]) => ({
                            name: c2Name,
                            value: Math.round(aggregateValues(vals, aggFunc) * 100) / 100
                        }))
                        .filter(l => l.value > 0)
                        .sort((a, b) => b.value - a.value);
                    // Sum grandTotal across all positive leaves before applying any display cap.
                    scored.forEach(l => { grandTotal += l.value; });
                    const leaves = topNLimit > 0 ? scored.slice(0, topNLimit) : scored;
                    if (leaves.length > 0) treeNodes.push({ name: c1Name, leaves });
                }
            });
            const fmtVal = (v) => (scaleMode === 'pct' && grandTotal > 0) ? Math.round((v / grandTotal) * 1000) / 10 : v;
            treeNodes.forEach(node => {
                if (node.leaves) {
                    const leafLines = node.leaves.map(l => `            "${l.name.replace(/"/g, "'")}": ${fmtVal(l.value)}\n`);
                    code += `        "${node.name.replace(/"/g, "'")}"\n${leafLines.join('')}`;
                } else {
                    code += `        "${node.name.replace(/"/g, "'")}": ${fmtVal(node.value)}\n`;
                }
            });
            this.textEditor.value = code;

        } else if (preset === 'pie') {
            const sortMode = this.sortOrderSelect?.value === 'default' ? 'desc' : (this.sortOrderSelect?.value || 'desc');
            const topNRaw = this.topNSelect?.value || '10';
            const topNLimit = topNRaw === 'all' ? 0 : (parseInt(topNRaw, 10) || 10);
            const { items: aggregated, totalCount, bucketedCount } = aggregateCategory(currentData, col1, col2, aggFunc, topNLimit, sortMode, true, { nullMode, dateUnit });
            if (bucketedCount > 0) {
                this._pendingNotice = `Showing top ${topNLimit} of ${totalCount} categories (${bucketedCount} grouped into Other).`;
            } else if (totalCount > aggregated.length) {
                this._pendingNotice = `Showing top ${aggregated.length} of ${totalCount} categories.`;
            }
            const pieTotal = scaleMode === 'pct' ? aggregated.reduce((acc, [, v]) => acc + v, 0) : 0;
            const titleBase = stripNewlines(userTitle || `Distribution of ${col1} (${aggFunc === 'none' ? (col2 || 'First') : `${aggFunc.toUpperCase()} ${col2 || 'rows'}`})`).replace(/"/g, "'");
            const title = scaleMode === 'pct' ? `${titleBase} (%)` : titleBase;
            let code = `pie title ${title}\n`;
            aggregated.forEach(([k, v]) => {
                const label = stripNewlines(k).replace(/"/g, "'");
                const outVal = (scaleMode === 'pct' && pieTotal > 0) ? Math.round((v / pieTotal) * 1000) / 10 : v;
                code += `    "${label}" : ${outVal}\n`;
            });
            this.textEditor.value = code;

        } else if (preset === 'flowchart') {
            const pairValues = {};
            currentData.forEach(r => {
                const rawS = r[col1];
                const rawT = r[col2];
                const sEmpty = rawS === undefined || rawS === null || stripNewlines(rawS) === '';
                const tEmpty = rawT === undefined || rawT === null || stripNewlines(rawT) === '';
                if ((sEmpty || tEmpty) && nullMode === 'hide') return;
                const s = sEmpty ? '(Empty)' : stripNewlines(rawS);
                const t = tEmpty ? '(Empty)' : stripNewlines(rawT);
                const key = JSON.stringify([s, t]);
                if (!pairValues[key]) pairValues[key] = [];
                if (valCol && aggFunc !== 'count') {
                    const raw = r[valCol];
                    if (raw === undefined || raw === null || String(raw).trim() === '') {
                        if (nullMode === 'zero') pairValues[key].push(0);
                        return;
                    }
                    const p = parseFloat(raw);
                    if (!isNaN(p) && isFinite(p)) pairValues[key].push(p);
                } else {
                    pairValues[key].push(1);
                }
            });
            const sortMode = this.sortOrderSelect?.value || 'default';
            const topNRaw = this.topNSelect?.value || '10';
            const flowLimit = topNRaw === 'all' ? 100 : (parseInt(topNRaw, 10) || 10);
            const allPairs = Object.entries(pairValues)
                .filter(([, vals]) => vals.length > 0)
                .map(([k, vals]) => [k, Math.round(aggregateValues(vals, aggFunc === 'none' ? 'first' : aggFunc) * 100) / 100])
                .filter(([, v]) => typeof v === 'number' && !isNaN(v));
            if (sortMode === 'asc') allPairs.sort((a, b) => a[1] - b[1]);
            else if (sortMode === 'alpha') allPairs.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
            else allPairs.sort((a, b) => b[1] - a[1]);
            const topPairs = allPairs.slice(0, flowLimit);
            if (allPairs.length > topPairs.length) {
                this._pendingNotice = `Showing top ${topPairs.length} of ${allPairs.length} flows.`;
            }

            let code = `flowchart LR\n`;
            if (userTitle) code += `    %% Title: ${stripNewlines(userTitle)}\n`;
            const nodeMap = {};
            let nodeIdx = 1;
            const getNodeId = (name) => {
                if (!nodeMap[name]) nodeMap[name] = `node_${nodeIdx++}`;
                return nodeMap[name];
            };
            topPairs.forEach(([k, val]) => {
                const [s, t] = JSON.parse(k);
                const sId = getNodeId(s);
                const tId = getNodeId(t);
                code += `    ${sId}["${s.replace(/"/g, "'")}"] -->|"${val}"| ${tId}["${t.replace(/"/g, "'")}"]\n`;
            });
            this.textEditor.value = code;

        } else if (preset === 'xychart') {
            const sortMode = this.sortOrderSelect?.value || 'default';
            const topNRaw = this.topNSelect?.value || '10';
            const topNLimit = topNRaw === 'all' ? 0 : (parseInt(topNRaw, 10) || 10);
            const { items: topGroups, totalCount, bucketedCount } = aggregateCategory(currentData, col1, col2, aggFunc, topNLimit, sortMode, true, { nullMode, dateUnit });
            if (bucketedCount > 0) {
                this._pendingNotice = `Showing top ${topNLimit} of ${totalCount} categories (${bucketedCount} grouped into Other).`;
            } else if (totalCount > topGroups.length) {
                this._pendingNotice = `Showing first ${topGroups.length} of ${totalCount} categories.`;
            }
            const xLabels = topGroups.map(([k]) => {
                const clean = stripNewlines(k).replace(/"/g, "'");
                const short = clean.length > 28 ? `${clean.slice(0, 27)}…` : clean;
                return `"${short}"`;
            });
            const rawYVals = topGroups.map(([, val]) => val);
            const xyTotal = scaleMode === 'pct' ? rawYVals.reduce((acc, v) => acc + v, 0) : 0;
            const yVals = (scaleMode === 'pct' && xyTotal > 0)
                ? rawYVals.map(v => Math.round((v / xyTotal) * 1000) / 10)
                : rawYVals;
            const yLabelBase = stripNewlines(aggFunc === 'none' ? (col2 || 'Value') : `${aggFunc.toUpperCase()} ${col2 || 'Count'}`).replace(/"/g, "'");
            const yLabel = scaleMode === 'pct' ? `${yLabelBase} (%)` : yLabelBase;
            const title = stripNewlines(userTitle || `${col1} (${yLabel})`).replace(/"/g, "'");
            const maxVal = yVals.length > 0 ? Math.max(...yVals) : 10;
            const minVal = yVals.length > 0 ? Math.min(...yVals) : 0;
            const yMin = scaleMode === 'pct' ? 0 : (minVal < 0 ? Math.floor(minVal * 1.1) : 0);
            const yMax = scaleMode === 'pct'
                ? Math.max(100, Math.ceil(maxVal))
                : (yVals.length === 0
                    ? 10
                    : (maxVal > 0 ? Math.ceil(maxVal * 1.15) : (minVal < 0 && maxVal < 0 ? Math.ceil(maxVal) : Math.max(maxVal, 0))));
            let code = `xychart-beta\n`;
            code += `    title "${title}"\n`;
            code += `    x-axis [${xLabels.join(', ')}]\n`;
            code += `    y-axis "${yLabel}" ${yMin} --> ${yMax}\n`;
            code += `    bar [${yVals.join(', ')}]\n`;
            this.textEditor.value = code;

        } else if (preset === 'erDiagram') {
            const columns = Object.keys(currentData[0] || {}).filter(c => !isInternalColumn(c));
            const toEntityId = (raw, fallback) => {
                const cleaned = toAsciiSafe(raw || '').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
                if (!cleaned) return fallback;
                return /^\d/.test(cleaned) ? `T_${cleaned}` : cleaned.toUpperCase();
            };
            const toAttrId = (raw, idx) => {
                const cleaned = toAsciiSafe(raw || '').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
                if (!cleaned) return `col_${idx + 1}`;
                return /^\d/.test(cleaned) ? `c_${cleaned}` : cleaned;
            };
            const inferErType = (colName) => {
                const sample = currentData.slice(0, 50).map(r => r[colName]).filter(v => v !== null && v !== undefined && String(v).trim() !== '');
                if (sample.length === 0) return 'string';
                const types = sample.map(v => detectType(v));
                if (types.every(t => t === 'Boolean')) return 'bool';
                if (types.every(t => t === 'Date' || t === 'DateTime')) return 'date';
                if (types.every(t => t === 'Number')) {
                    return sample.every(v => Number.isInteger(Number(String(v).replace(/,/g, '')))) ? 'int' : 'float';
                }
                return 'string';
            };
            const primaryCol = col1 || columns[0] || '';
            const relatedCol = col2 && col2 !== primaryCol ? col2 : '';
            let code = 'erDiagram\n';
            if (userTitle) code += `    %% Title: ${stripNewlines(userTitle)}\n`;

            if (primaryCol && relatedCol) {
                const e1 = toEntityId(primaryCol, 'ENTITY_A');
                const e2 = toEntityId(relatedCol, 'ENTITY_B');
                // Infer cardinality across all rows so late duplicates are detected accurately.
                const pairToR = new Map();
                const rToP = new Map();
                currentData.forEach(row => {
                    const p = String(row[primaryCol] ?? '').trim();
                    const r = String(row[relatedCol] ?? '').trim();
                    if (!p || !r) return;
                    if (!pairToR.has(p)) pairToR.set(p, new Set());
                    pairToR.get(p).add(r);
                    if (!rToP.has(r)) rToP.set(r, new Set());
                    rToP.get(r).add(p);
                });
                const pHasManyR = [...pairToR.values()].some(s => s.size > 1);
                const rHasManyP = [...rToP.values()].some(s => s.size > 1);
                const rel = pHasManyR && rHasManyP ? '}o--o{' : (pHasManyR ? '||--o{' : (rHasManyP ? '}o--||' : '||--||'));
                const extraCols = columns.filter(c => c !== primaryCol && c !== relatedCol);
                code += `    ${e1} ${rel} ${e2} : "linked by"\n`;
                code += `    ${e1} {\n        ${inferErType(primaryCol)} ${toAttrId(primaryCol, 0)} PK\n    }\n`;
                code += `    ${e2} {\n        ${inferErType(relatedCol)} ${toAttrId(relatedCol, 1)} PK\n`;
                extraCols.forEach((c, idx) => {
                    code += `        ${inferErType(c)} ${toAttrId(c, idx + 2)}\n`;
                });
                code += `    }\n`;
            } else {
                const tableId = toEntityId(userTitle || 'DATASET', 'DATASET');
                code += `    ${tableId} {\n`;
                columns.forEach((c, idx) => {
                    const pkTag = c === primaryCol ? ' PK' : '';
                    code += `        ${inferErType(c)} ${toAttrId(c, idx)}${pkTag}\n`;
                });
                code += `    }\n`;
            }
            this.textEditor.value = code;

        } else {
            this.textEditor.value = '';
        }

        this.renderConfigPanel();
        this.renderChart();
    }

    async generateWithAI(customPrompt = '') {
        const currentData = this.getData();
        if (!currentData || currentData.length === 0) {
            alert("Please upload a dataset or load dummy data first.");
            return;
        }

        const preset = this.presetSelect?.value || 'xychart';
        const col1 = this.sourceCol ? this.sourceCol.value : '';
        const col2 = this.targetCol ? this.targetCol.value : '';
        const agg = this.aggFunc ? this.aggFunc.value : '';

        let prompt = `Create a clean, syntactically valid Mermaid diagram of type '${preset}' based on the active dataset.`;
        if (preset === 'sankey') {
            const valCol = this.valCol ? this.valCol.value : '';
            prompt = `Create a clean, syntactically valid Mermaid sankey-beta diagram based on the active dataset.`;
            prompt += ` Use valid 'sankey-beta' syntax where each line is formatted as: "Source","Target",Value.`;
            if (col1 && col2) {
                prompt += ` Connect source column '${col1}' to target column '${col2}' measuring '${valCol || 'frequency count'}' with '${agg}' aggregation.`;
            }
        } else if (preset === 'radar') {
            const selectedCurves = this.curvesList
                ? Array.from(this.curvesList.querySelectorAll('input:checked')).map(i => i.value)
                : [];
            prompt = `Create a clean, syntactically valid Mermaid radar-beta chart based on the active dataset.`;
            prompt += ` Use syntax: radar-beta\n title <Title>\n axis ax_1["Axis1"], ax_2["Axis2"], ...\n curve id1["CurveName"]{val1, val2, ...}\n showLegend true.`;
            if (col1) prompt += ` Categorical axis column: '${col1}'.`;
            if (selectedCurves.length > 0) prompt += ` Metric curve columns: ${selectedCurves.join(', ')}.`;
            prompt += ` Aggregation method: '${agg}'.`;
        } else if (preset === 'treemap') {
            const valCol = this.valCol ? this.valCol.value : '';
            prompt = `Create a clean, syntactically valid Mermaid treemap-beta diagram based on the active dataset.`;
            prompt += ` Use syntax: treemap-beta\n "Root"\n "Branch"\n "Leaf": value.`;
            if (col1) prompt += ` Category column: '${col1}'.`;
            if (col2 && col2 !== col1) prompt += ` Subcategory column: '${col2}'.`;
            if (valCol) prompt += ` Value/metric column: '${valCol}'.`;
            prompt += ` Aggregation: '${agg}'.`;
        } else if (preset === 'erDiagram') {
            prompt += ` Model the entities, relationships, attributes and primary keys suggested by the columns in the dataset.`;
        } else if (preset === 'sequence') {
            prompt += ` Illustrate a realistic process or interaction sequence using the domain and attributes of this dataset.`;
        } else if (col1 && col2) {
            prompt += ` Focus on category '${col1}' and metric/target '${col2}' with '${agg}' aggregation.`;
        }

        if (customPrompt) {
            prompt += `\nAdditional user formatting instructions: ${customPrompt}`;
        }

        prompt += ` Output ONLY the valid Mermaid diagram code enclosed in \`\`\`mermaid ... \`\`\` code fence. Do not include conversational markdown outside the code fence.`;

        try {
            await withButtonSpinner(this.aiBtn, async () => {
                const rawCode = await fetchAiDiagram({
                    systemPrompt: prompt,
                    sampleData: currentData,
                    codeRegex: /```mermaid\s*([\s\S]*?)\s*```/i
                });

                if (rawCode) {
                    this.textEditor.value = rawCode;
                    this.renderConfigPanel();
                    this.renderChart();
                } else {
                    alert("AI response did not contain a valid Mermaid diagram code fence. Please check AI settings or try again.");
                }
            });
        } catch (err) {
            console.error("Mermaid AI generation error:", err);
            alert(`AI generation failed: ${err.message}`);
            if (err?.code === 'LLM_AUTH_ERROR') {
                this.onAuthError?.(err);
            }
        }
    }

    async renderChart() {
        if (!this.textEditor || !this.renderOutput) return;
        const seq = ++this._renderSeq;
        const code = this.textEditor.value.trim();
        if (!code) {
            this.renderOutput.innerHTML = '<p class="mermaid-placeholder-text">Load a dataset and click "Generate Chart", or click "Show Demo" to see a sample chart.</p>';
            if (this.errorNotice) {
                if (this._pendingNotice) {
                    this.errorNotice.textContent = this._pendingNotice;
                    this.errorNotice.classList.remove('hidden');
                } else {
                    this.errorNotice.textContent = '';
                    this.errorNotice.classList.add('hidden');
                }
            }
            return;
        }

        try {
            if (this.errorNotice) {
                this.errorNotice.classList.add('hidden');
                this.errorNotice.textContent = '';
            }
            if (!window.mermaid) {
                this.renderOutput.innerHTML = '<p class="mermaid-error-text">Mermaid library not loaded.</p>';
                return;
            }
            const uniqueId = `mermaid-svg-${Date.now()}-${seq}`;
            const { svg } = await mermaid.render(uniqueId, code);
            if (seq !== this._renderSeq) return;
            this.renderOutput.innerHTML = svg;
            this.setZoom(this.zoomLevel);
            if (this.errorNotice && this._pendingNotice) {
                this.errorNotice.textContent = this._pendingNotice;
                this.errorNotice.classList.remove('hidden');
            }
        } catch (err) {
            if (seq !== this._renderSeq) return;
            console.warn("Mermaid render error:", err);
            const stray = document.querySelectorAll(`[id^="dmermaid-svg-"], [id^="mermaid-svg-"]`);
            stray.forEach(el => {
                if (el !== this.renderOutput && !this.renderOutput.contains(el)) el.remove();
            });
            if (this.errorNotice) {
                this.errorNotice.classList.remove('hidden');
                this.errorNotice.textContent = `Syntax error: ${err.message || String(err)}`;
            }
        }
    }

    setZoom(level) {
        this.zoomLevel = Math.max(0.2, Math.min(10.0, Math.round(level * 100) / 100));
        if (this.renderOutput) {
            this.renderOutput.style.transform = `scale(${this.zoomLevel})`;
        }
    }

    applyZoom() {
        this.setZoom(this.zoomLevel);
    }

    bindEvents() {
        if (this.formatBtn) {
            this.formatBtn.addEventListener('click', () => {
                if (this.textEditor) {
                    this.textEditor.value = formatMermaidSyntax(this.textEditor.value);
                    this.renderChart();
                }
            });
        }

        if (this.presetSelect) {
            this.presetSelect.addEventListener('change', () => {
                const p = this.presetSelect.value;
                this.updateUIControls();
                const currentData = this.getData();
                if (currentData && currentData.length > 0 && ['xychart', 'pie', 'sankey', 'radar', 'treemap', 'flowchart'].includes(p)) {
                    this.generateFromData();
                } else {
                    if (this.textEditor) this.textEditor.value = '';
                    this.renderConfigPanel();
                    this.renderChart();
                }
            });
        }

        if (this.demoBtn) this.demoBtn.addEventListener('click', () => this.showDemo());

        if (this.applyChatBtn) {
            this.applyChatBtn.addEventListener('click', () => {
                const code = this.textEditor?.value?.trim();
                if (!code) return;
                if (typeof this.onApplyToChat === 'function') {
                    this.onApplyToChat({ code, sourceChartId: this.sourceChartId });
                }
            });
        }

        if (this.pinCanvasBtn) {
            this.pinCanvasBtn.addEventListener('click', () => {
                const code = this.textEditor?.value?.trim() || '';
                const svgEl = this.renderOutput?.querySelector('svg');
                const svgString = svgEl ? extractStandaloneSvg(svgEl) : '';
                const title = this.chartTitleInput?.value?.trim() || 'Mermaid Diagram';
                const currentDatasetName = (typeof this.getDatasetName === 'function' ? this.getDatasetName() : null) || window.currentDatasetName || 'dataset.csv';

                window.dispatchEvent(new CustomEvent('dataviz:pin-card', {
                    detail: {
                        type: 'mermaid',
                        title: title || 'Mermaid Diagram',
                        payload: { code, svgString },
                        source: { origin: 'mermaid', datasetName: currentDatasetName, timestamp: Date.now() }
                    }
                }));
            });
        }
        
        bindAiModal({
            aiBtn: this.aiBtn,
            modal: this.aiModal,
            input: this.aiModalPrompt,
            closeBtn: this.aiModalCloseBtn,
            cancelBtn: this.aiModalCancelBtn,
            submitBtn: this.aiModalSubmitBtn,
            onSubmit: (prompt) => this.generateWithAI(prompt)
        });

        if (this.curvesSelectAllBtn) {
            this.curvesSelectAllBtn.addEventListener('click', () => {
                if (this.curvesList) {
                    const chks = this.curvesList.querySelectorAll('input[type="checkbox"]');
                    chks.forEach(chk => { chk.checked = true; });
                    if (this.presetSelect && this.presetSelect.value === 'radar') {
                        this.generateFromData();
                    }
                }
            });
        }

        if (this.curvesClearBtn) {
            this.curvesClearBtn.addEventListener('click', () => {
                if (this.curvesList) {
                    const chks = this.curvesList.querySelectorAll('input[type="checkbox"]');
                    chks.forEach(chk => { chk.checked = false; });
                    if (this.presetSelect && this.presetSelect.value === 'radar') {
                        this.generateFromData();
                    }
                }
            });
        }

        if (this.copyMdBtn) {
            this.copyMdBtn.addEventListener('click', () => {
                const code = this.textEditor?.value?.trim();
                if (!code) return;
                copyToClipboard(`\`\`\`mermaid\n${code}\n\`\`\``, this.copyMdBtn);
            });
        }

        [this.sourceCol, this.targetCol, this.valCol, this.aggFunc, this.sortOrderSelect, this.topNSelect, this.scaleModeSelect, this.nullHandlingSelect, this.dateUnitSelect].forEach(el => {
            if (el) {
                el.addEventListener('change', () => {
                    if (el === this.sourceCol) this.updateUIControls();
                    this.generateFromData();
                });
            }
        });

        if (this.chartTitleInput) {
            this.chartTitleInput.addEventListener('input', () => {
                clearTimeout(this.titleTimeout);
                this.titleTimeout = setTimeout(() => {
                    const rawTitle = stripNewlines(this.chartTitleInput.value).replace(/"/g, "'");
                    const code = this.textEditor?.value || '';
                    if (code.trim() && /^\s*(?:title\s+|pie(?:\s+showData)?\s+title\s+|%% Title:\s*)/m.test(code)) {
                        const updated = code
                            .replace(/^([ \t]*title\s+)(?:"[^"]*"|.+)$/m, `$1"${rawTitle}"`)
                            .replace(/^(pie(?:\s+showData)?\s+title\s+).+$/m, `$1${rawTitle}`)
                            .replace(/^([ \t]*%% Title:\s*).*$/m, `$1${rawTitle}`);
                        this.textEditor.value = updated;
                        this.renderChart();
                    } else if (!code.trim()) {
                        this.generateFromData();
                    }
                }, 300);
            });
        }

        if (this.textEditor) {
            this.textEditor.addEventListener('input', () => {
                this._pendingNotice = '';
                clearTimeout(this.renderTimeout);
                this.renderTimeout = setTimeout(() => {
                    this.renderConfigPanel();
                    this.renderChart();
                }, 350);
            });
        }

        if (this.zoomInBtn) {
            this.zoomInBtn.addEventListener('click', () => {
                const step = this.zoomLevel < 1.5 ? 0.15 : (this.zoomLevel < 3.0 ? 0.3 : 0.6);
                this.setZoom(this.zoomLevel + step);
            });
        }

        if (this.zoomOutBtn) {
            this.zoomOutBtn.addEventListener('click', () => {
                const step = this.zoomLevel <= 1.5 ? 0.15 : (this.zoomLevel <= 3.0 ? 0.3 : 0.6);
                this.setZoom(this.zoomLevel - step);
            });
        }

        if (this.zoomResetBtn) {
            this.zoomResetBtn.addEventListener('click', () => this.setZoom(1.0));
        }

        if (this.canvasWrapper) {
            let isDragging = false;
            let startX = 0, startY = 0;
            let scrollLeft = 0, scrollTop = 0;

            this.canvasWrapper.addEventListener('mousedown', (e) => {
                if (e.button !== 0 || e.target.closest('button, input, select, textarea')) return;
                isDragging = true;
                startX = e.clientX;
                startY = e.clientY;
                scrollLeft = this.canvasWrapper.scrollLeft;
                scrollTop = this.canvasWrapper.scrollTop;
            });

            this._onWindowMouseMove = (e) => {
                if (!isDragging) return;
                this.canvasWrapper.scrollLeft = scrollLeft - (e.clientX - startX);
                this.canvasWrapper.scrollTop = scrollTop - (e.clientY - startY);
            };
            this._onWindowMouseUp = () => {
                isDragging = false;
            };
            window.addEventListener('mousemove', this._onWindowMouseMove);
            window.addEventListener('mouseup', this._onWindowMouseUp);

            this.canvasWrapper.addEventListener('wheel', (e) => {
                if (e.ctrlKey || e.metaKey) {
                    e.preventDefault();
                    const delta = e.deltaY < 0 ? 0.15 : -0.15;
                    this.setZoom(this.zoomLevel + delta);
                }
            }, { passive: false });
        }

        if (this.exportPngBtn) {
            this.exportPngBtn.addEventListener('click', () => {
                const name = safeExportName(this.chartTitleInput?.value, this.presetSelect?.value);
                exportSvg(this.renderOutput?.querySelector('svg'), 'png', name);
            });
        }

        if (this.exportSvgBtn) {
            this.exportSvgBtn.addEventListener('click', () => {
                const name = safeExportName(this.chartTitleInput?.value, this.presetSelect?.value);
                exportSvg(this.renderOutput?.querySelector('svg'), 'svg', name);
            });
        }
    }

    destroy() {
        clearTimeout(this.renderTimeout);
        clearTimeout(this.titleTimeout);
        if (this._onWindowMouseMove) {
            window.removeEventListener('mousemove', this._onWindowMouseMove);
            this._onWindowMouseMove = null;
        }
        if (this._onWindowMouseUp) {
            window.removeEventListener('mouseup', this._onWindowMouseUp);
            this._onWindowMouseUp = null;
        }
    }

    exportState() {
        const selectedCurves = this.curvesList
            ? Array.from(this.curvesList.querySelectorAll('input:checked')).map(i => i.value)
            : [];
        return {
            text: (this.textEditor && this.textEditor.value) || '',
            preset: (this.presetSelect && this.presetSelect.value) || 'xychart',
            title: (this.chartTitleInput && this.chartTitleInput.value) || '',
            sourceCol: (this.sourceCol && this.sourceCol.value) || '',
            targetCol: (this.targetCol && this.targetCol.value) || '',
            valCol: (this.valCol && this.valCol.value) || '',
            aggFunc: (this.aggFunc && this.aggFunc.value) || 'sum',
            sortOrder: (this.sortOrderSelect && this.sortOrderSelect.value) || 'default',
            topN: (this.topNSelect && this.topNSelect.value) || '10',
            scaleMode: (this.scaleModeSelect && this.scaleModeSelect.value) || 'abs',
            nullHandling: (this.nullHandlingSelect && this.nullHandlingSelect.value) || 'hide',
            dateUnit: (this.dateUnitSelect && this.dateUnitSelect.value) || 'none',
            zoomLevel: this.zoomLevel || 1.0,
            curvesList: selectedCurves,
            sourceChartId: this.sourceChartId || null
        };
    }

    importState(state) {
        if (!state) return;
        this._pendingNotice = null;
        this.updateColumnOptions();
        if (state.preset && this.presetSelect) {
            this.presetSelect.value = state.preset;
        }
        this.updateUIControls();
        if (state.title !== undefined && this.chartTitleInput) this.chartTitleInput.value = state.title;
        if (state.sourceCol !== undefined && this.sourceCol) this.sourceCol.value = state.sourceCol;
        if (state.targetCol !== undefined && this.targetCol) this.targetCol.value = state.targetCol;
        if (state.valCol !== undefined && this.valCol) this.valCol.value = state.valCol;
        if (state.aggFunc && this.aggFunc) this.aggFunc.value = state.aggFunc;
        if (state.sortOrder && this.sortOrderSelect) this.sortOrderSelect.value = state.sortOrder;
        if (state.topN && this.topNSelect) this.topNSelect.value = state.topN;
        if (state.scaleMode && this.scaleModeSelect) this.scaleModeSelect.value = state.scaleMode;
        if (state.nullHandling && this.nullHandlingSelect) this.nullHandlingSelect.value = state.nullHandling;
        if (state.dateUnit && this.dateUnitSelect) this.dateUnitSelect.value = state.dateUnit;
        this.updateUIControls();
        if (Array.isArray(state.curvesList) && this.curvesList) {
            this.curvesList.querySelectorAll('input[type="checkbox"]').forEach(chk => {
                chk.checked = state.curvesList.includes(chk.value);
            });
        }
        if (state.sourceChartId !== undefined) {
            this.setSourceChartId(state.sourceChartId);
        }
        if (typeof state.zoomLevel === 'number') {
            this.setZoom(state.zoomLevel);
        }
        if (state.text !== undefined && this.textEditor) {
            this.textEditor.value = state.text;
        }
        this.renderConfigPanel();
        this.renderChart();
    }
}
