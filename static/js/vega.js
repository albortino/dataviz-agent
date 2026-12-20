/**
 * Vega Studio Manager
 * Spec-first Vega-Lite chart builder with 3-panel studio layout:
 * - Collapsible JSON spec editor (left)
 * - Live vegaEmbed preview with zoom/pan and PNG/SVG/JSON exports (center)
 * - Structured BASE property controls for rapid no-code prototyping (right)
 * - AI-assisted chart generation via /chat
 * - Two-way sync between form controls and the underlying Vega-Lite specification
 */

import { formatVegaSpec } from './spec-formatter.js';
import { getInitialViewColumns, parseNumericValue } from './data-transform.js';
import {
    fetchAiDiagram,
    bindSidebarToggle,
    populateColumnSelects,
    bindAiModal,
    CHART_CATEGORICAL,
    isInternalColumn,
    withButtonSpinner,
    copyToClipboard
} from './studio-utils.js';

export { CHART_CATEGORICAL };
export const CHART_CONFIG = {
    background: '#FFFFFF',
    font: 'Inter, system-ui, sans-serif',
    axis: {
        labelFont: 'Inter, system-ui, sans-serif',
        titleFont: 'Inter, system-ui, sans-serif',
        labelFontSize: 11,
        titleFontSize: 11,
        labelColor: '#475569',
        titleColor: '#334155',
        gridColor: '#E5E5E5',
        domainColor: '#CBD5E1',
        tickColor: '#CBD5E1'
    },
    legend: {
        labelFont: 'Inter, system-ui, sans-serif',
        titleFont: 'Inter, system-ui, sans-serif',
        labelFontSize: 11,
        titleFontSize: 11,
        labelColor: '#334155',
        titleColor: '#0F172A'
    },
    title: { font: 'Inter, system-ui, sans-serif', fontSize: 13, color: '#0F172A' },
    range: { category: CHART_CATEGORICAL }
};

export const VEGA_THEMES = {
    default: CHART_CONFIG,
    editorial: {
        background: '#FAF8F5',
        font: 'Georgia, "Times New Roman", serif',
        axis: {
            labelFont: 'Inter, system-ui, sans-serif',
            titleFont: 'Georgia, "Times New Roman", serif',
            labelFontSize: 11,
            titleFontSize: 12,
            labelColor: '#44403C',
            titleColor: '#1C1917',
            gridColor: '#E7E5E4',
            domainColor: '#A8A29E',
            tickColor: '#A8A29E'
        },
        legend: {
            labelFont: 'Inter, system-ui, sans-serif',
            titleFont: 'Georgia, "Times New Roman", serif',
            labelFontSize: 11,
            titleFontSize: 11,
            labelColor: '#44403C',
            titleColor: '#1C1917'
        },
        title: { font: 'Georgia, "Times New Roman", serif', fontSize: 15, color: '#1C1917' },
        view: { stroke: 'transparent' },
        range: { category: ['#0F4C5C', '#E36414', '#9A031E', '#5F0F40', '#FB8B24', '#606C38', '#8D99AE'] }
    },
    minimal: {
        background: '#FFFFFF',
        font: 'Inter, system-ui, sans-serif',
        axis: {
            labelFont: 'Inter, system-ui, sans-serif',
            titleFont: 'Inter, system-ui, sans-serif',
            labelFontSize: 11,
            titleFontSize: 11,
            labelColor: '#64748B',
            titleColor: '#334155',
            grid: false,
            domainColor: '#E2E8F0',
            tickColor: '#E2E8F0'
        },
        legend: {
            labelFont: 'Inter, system-ui, sans-serif',
            titleFont: 'Inter, system-ui, sans-serif',
            labelFontSize: 11,
            titleFontSize: 11,
            labelColor: '#475569',
            titleColor: '#0F172A'
        },
        title: { font: 'Inter, system-ui, sans-serif', fontSize: 13, color: '#0F172A' },
        view: { stroke: 'transparent' },
        range: { category: CHART_CATEGORICAL }
    },
    dark: {
        background: '#0F172A',
        font: 'Inter, system-ui, sans-serif',
        axis: {
            labelFont: 'Inter, system-ui, sans-serif',
            titleFont: 'Inter, system-ui, sans-serif',
            labelFontSize: 11,
            titleFontSize: 11,
            labelColor: '#CBD5E1',
            titleColor: '#F1F5F9',
            gridColor: '#1E293B',
            domainColor: '#475569',
            tickColor: '#475569'
        },
        legend: {
            labelFont: 'Inter, system-ui, sans-serif',
            titleFont: 'Inter, system-ui, sans-serif',
            labelFontSize: 11,
            titleFontSize: 11,
            labelColor: '#CBD5E1',
            titleColor: '#F8FAFC'
        },
        title: { font: 'Inter, system-ui, sans-serif', fontSize: 13, color: '#F8FAFC' },
        view: { stroke: '#334155' },
        range: { category: ['#38BDF8', '#FB923C', '#34D399', '#F472B6', '#FACC15', '#A78BFA', '#94A3B8'] }
    },
    monochrome: {
        background: '#FFFFFF',
        font: 'Inter, system-ui, sans-serif',
        axis: {
            labelFont: 'Inter, system-ui, sans-serif',
            titleFont: 'Inter, system-ui, sans-serif',
            labelFontSize: 11,
            titleFontSize: 11,
            labelColor: '#334155',
            titleColor: '#0F172A',
            gridColor: '#E2E8F0',
            domainColor: '#64748B',
            tickColor: '#64748B'
        },
        legend: {
            labelFont: 'Inter, system-ui, sans-serif',
            titleFont: 'Inter, system-ui, sans-serif',
            labelFontSize: 11,
            titleFontSize: 11,
            labelColor: '#334155',
            titleColor: '#0F172A'
        },
        title: { font: 'Inter, system-ui, sans-serif', fontSize: 13, color: '#0F172A' },
        view: { stroke: '#CBD5E1' },
        range: { category: ['#0F172A', '#334155', '#64748B', '#94A3B8', '#CBD5E1', '#475569', '#1E293B'] }
    },
    tableau: {
        background: '#FFFFFF',
        font: 'Inter, system-ui, sans-serif',
        axis: { ...CHART_CONFIG.axis },
        legend: { ...CHART_CONFIG.legend },
        title: { ...CHART_CONFIG.title },
        view: { stroke: '#E2E8F0' },
        range: { category: ['#4E79A7', '#F28E2B', '#E15759', '#76B7B2', '#59A14F', '#EDC948', '#B07AA1', '#FF9DA7', '#9C755F', '#BAB0AC'] }
    }
};

export class VegaManager {
    constructor(options = {}) {
        this.getData = options.getData || (() => []);
        this.onAuthError = typeof options.onAuthError === 'function' ? options.onAuthError : null;
        this.vegaView = null;
        this.zoomLevel = 1.0;
        this.isInternalUpdating = false;
        this.renderDebounceTimer = null;
        this._renderSeq = 0;
        this._abortController = null;

        // Container & Sidebars
        this.container = document.getElementById('vega-container');
        this.sidebar = document.getElementById('vega-sidebar');
        this.collapseBtn = document.getElementById('vega-collapse-btn');
        this.formatBtn = document.getElementById('vega-format-btn');
        this.textEditor = document.getElementById('vega-text-editor');
        this.errorNotice = document.getElementById('vega-error-notice');
        this.cm = null;

        // Canvas & Output
        this.canvasWrapper = document.getElementById('vega-canvas-wrapper');
        this.renderOutput = document.getElementById('vega-render-output');
        this.controlsSidebar = document.getElementById('vega-controls-sidebar');
        this.controlsCollapseBtn = document.getElementById('vega-controls-collapse-btn');

        // BASE Controls
        this.presetSelect = document.getElementById('vega-chart-preset');
        this.chartTitleInput = document.getElementById('vega-chart-title');
        this.xCol = document.getElementById('vega-x-col');
        this.yCol = document.getElementById('vega-y-col');
        this.colorCol = document.getElementById('vega-color-col');
        this.aggFunc = document.getElementById('vega-agg-func');
        this.topNGroup = document.getElementById('vega-top-n-group');
        this.topNSelect = document.getElementById('vega-top-n');
        this.scaleModeSelect = document.getElementById('vega-scale-mode');
        this.nullHandlingSelect = document.getElementById('vega-null-handling');
        this.dateUnitGroup = document.getElementById('vega-date-unit-group');
        this.dateUnitSelect = document.getElementById('vega-date-unit');
        this.binsGroup = document.getElementById('vega-bins-group');
        this.maxBinsSelect = document.getElementById('vega-max-bins');
        this.numberFormatSelect = document.getElementById('vega-number-format');
        this.highlightCatSelect = document.getElementById('vega-highlight-cat');
        this.refLineSelect = document.getElementById('vega-ref-line');
        this.refValueInput = document.getElementById('vega-ref-value');
        this.aiBtn = document.getElementById('vega-ai-btn');
        this.demoBtn = document.getElementById('vega-demo-btn');

        // Chart Config Accordions & Elements
        this.dimensionsGroup = document.getElementById('vega-dimensions-group');
        this.autofitCheckbox = document.getElementById('vega-autofit');
        this.customWidthInput = document.getElementById('vega-custom-width');
        this.customHeightInput = document.getElementById('vega-custom-height');
        this.markFilledCheckbox = document.getElementById('vega-mark-filled');
        this.markOpacityInput = document.getElementById('vega-mark-opacity');
        this.markOpacityVal = document.getElementById('vega-mark-opacity-val');
        this.markShapeSelect = document.getElementById('vega-mark-shape');
        this.themeSelect = document.getElementById('vega-theme-select');
        this.labelsToggle = document.getElementById('vega-labels-toggle');
        this.tooltipToggle = document.getElementById('vega-tooltip-toggle');
        this.xScaleSelect = document.getElementById('vega-x-scale');
        this.yScaleSelect = document.getElementById('vega-y-scale');
        this.zeroToggle = document.getElementById('vega-zero-toggle');
        this.sortOrderSelect = document.getElementById('vega-sort-order');
        this.xTitleInput = document.getElementById('vega-x-title');
        this.yTitleInput = document.getElementById('vega-y-title');
        this.domainMinInput = document.getElementById('vega-domain-min');
        this.domainMaxInput = document.getElementById('vega-domain-max');
        this.facetColSelect = document.getElementById('vega-facet-col');

        // Zoom & Export Controls
        this.zoomInBtn = document.getElementById('vega-zoom-in');
        this.zoomOutBtn = document.getElementById('vega-zoom-out');
        this.zoomResetBtn = document.getElementById('vega-zoom-reset');
        this.exportPngBtn = document.getElementById('vega-export-png-btn');
        this.exportSvgBtn = document.getElementById('vega-export-svg-btn');
        this.exportJsonBtn = document.getElementById('vega-export-json-btn');
        this.copyJsonBtn = document.getElementById('vega-copy-json-btn');

        // AI Modal
        this.aiModal = document.getElementById('vega-ai-modal');
        this.aiModalPrompt = document.getElementById('vega-ai-prompt-input');
        this.aiModalCloseBtn = document.getElementById('close-vega-ai-modal-btn');
        this.aiModalCancelBtn = document.getElementById('cancel-vega-ai-modal-btn');
        this.aiModalSubmitBtn = document.getElementById('confirm-vega-ai-modal-btn');
        this.applyChatBtn = document.getElementById('vega-apply-chat-btn');
        this.pinCanvasBtn = document.getElementById('vega-pin-canvas-btn');
        this.sourceChartId = null;
        this.onApplyToChat = options.onApplyToChat || null;
        this.getDatasetName = options.getDatasetName || null;
    }

    init() {
        this.initCodeMirror();
        this.leftSidebarToggle = bindSidebarToggle({
            sidebar: this.sidebar,
            collapseBtn: this.collapseBtn,
            storageKey: 'vega_sidebar_collapsed',
            onToggle: (collapsed) => {
                if (!collapsed && this.cm) {
                    setTimeout(() => this.cm.refresh(), 200);
                }
            }
        });
        this.controlsSidebarToggle = bindSidebarToggle({
            sidebar: this.controlsSidebar,
            collapseBtn: this.controlsCollapseBtn,
            storageKey: 'vega_controls_collapsed'
        });
        this.bindEvents();
        this.updateColumnOptions();
        this.updateControlVisibility();
    }

    /** Hide controls that have no effect on the active Vega chart preset. */
    updateControlVisibility() {
        const preset = this.presetSelect?.value || 'bar';
        const isArc = preset === 'arc' || preset === 'pie' || preset === 'donut';
        const isPoint = preset === 'point' || preset === 'circle';
        const supportsFill = new Set(['bar', 'bar-horizontal', 'bar-stacked', 'bar-normalized', 'histogram', 'point', 'circle', 'arc', 'pie', 'donut']).has(preset);
        const supportsLabels = !isArc && !new Set(['boxplot', 'heatmap', 'rect', 'rule']).has(preset);
        const supportsTopN = !new Set(['histogram', 'boxplot', 'heatmap', 'rect', 'rule']).has(preset);

        const setVisible = (el, show) => {
            if (el) el.style.display = show ? '' : 'none';
        };
        setVisible(this.markFilledCheckbox?.closest('label'), supportsFill);
        setVisible(this.markShapeSelect?.closest('.control-group'), isPoint);
        setVisible(this.labelsToggle?.closest('label'), supportsLabels);
        setVisible(document.getElementById('vega-axis-scales-group'), !isArc);
        setVisible(this.topNGroup, supportsTopN);

        const xVal = this.xCol?.value || '';
        const yVal = this.yCol?.value || '';
        const showDateUnit = this.inferType(xVal) === 'temporal'
            || (preset === 'bar-horizontal' && this.inferType(yVal) === 'temporal');
        setVisible(this.dateUnitGroup, showDateUnit);
        setVisible(this.binsGroup, preset === 'histogram');
        setVisible(this.refValueInput, (this.refLineSelect?.value || 'none') === 'custom');

        if (this.highlightCatSelect) {
            const catCol = this.colorCol?.value
                || (isArc ? (xVal || yVal) : (preset === 'bar-horizontal' ? (xVal || yVal) : xVal));
            const prevVal = this.highlightCatSelect.value || '';
            const uniqueVals = [];
            if (catCol) {
                const seen = new Set();
                const rows = this.getData() || [];
                for (let i = 0; i < rows.length && uniqueVals.length < 50; i++) {
                    const raw = rows[i]?.[catCol];
                    if (raw === null || raw === undefined) continue;
                    const s = String(raw);
                    if (s.trim() === '' || seen.has(s)) continue;
                    seen.add(s);
                    uniqueVals.push(s);
                }
            }
            this.highlightCatSelect.innerHTML = '';
            const noneOpt = document.createElement('option');
            noneOpt.value = '';
            noneOpt.textContent = 'None';
            this.highlightCatSelect.appendChild(noneOpt);
            uniqueVals.forEach(v => {
                const opt = document.createElement('option');
                opt.value = v;
                opt.textContent = v;
                this.highlightCatSelect.appendChild(opt);
            });
            this.highlightCatSelect.value = uniqueVals.includes(prevVal) ? prevVal : '';
        }
    }

    initCodeMirror() {
        if (!window.CodeMirror || !this.textEditor) return;
        try {
            this.cm = CodeMirror.fromTextArea(this.textEditor, {
                mode: { name: 'javascript', json: true },
                lineNumbers: true,
                lineWrapping: true,
                tabSize: 2,
                indentUnit: 2,
                autofocus: false,
                viewportMargin: Infinity
            });

            this.cm.on('change', () => {
                if (this.isInternalUpdating) return;
                if (this.textEditor) {
                    this.textEditor.value = this.cm.getValue();
                }
                clearTimeout(this.renderDebounceTimer);
                this.renderDebounceTimer = setTimeout(() => {
                    this.renderChart();
                    this.syncControlsFromSpec();
                }, 300);
            });
        } catch (err) {
            console.warn('Failed to initialize CodeMirror for Vega:', err);
        }
    }

    getSpecText() {
        if (this.cm) return this.cm.getValue();
        return this.textEditor ? this.textEditor.value : '';
    }

    setSpecText(text) {
        this.isInternalUpdating = true;
        if (this.textEditor) this.textEditor.value = text;
        if (this.cm && this.cm.getValue() !== text) {
            this.cm.setValue(text);
        }
        this.isInternalUpdating = false;
    }

    refreshEditor() {
        if (this.cm) {
            this.cm.refresh();
        }
    }

    bindEvents() {
        // JSON Beautifier
        if (this.formatBtn) {
            this.formatBtn.addEventListener('click', () => this.formatJson());
        }

        // Fallback Textarea Input with Debounced Rendering (if CodeMirror is absent)
        if (this.textEditor && !this.cm) {
            this.textEditor.addEventListener('input', () => {
                if (this.isInternalUpdating) return;
                clearTimeout(this.renderDebounceTimer);
                this.renderDebounceTimer = setTimeout(() => {
                    this.renderChart();
                    this.syncControlsFromSpec();
                }, 300);
            });

            // Tab Key Indentation in Textarea
            this.textEditor.addEventListener('keydown', (e) => {
                if (e.key === 'Tab') {
                    e.preventDefault();
                    const start = this.textEditor.selectionStart;
                    const end = this.textEditor.selectionEnd;
                    this.textEditor.value = this.textEditor.value.substring(0, start) + '  ' + this.textEditor.value.substring(end);
                    this.textEditor.selectionStart = this.textEditor.selectionEnd = start + 2;
                }
            });
        }

        // Control Changes trigger Spec Regeneration
        const controlInputs = [this.presetSelect, this.chartTitleInput, this.xCol, this.yCol, this.colorCol, this.aggFunc, this.topNSelect];
        controlInputs.forEach(input => {
            if (input) {
                input.addEventListener('change', () => {
                    if (this.isInternalUpdating) return;
                    if (input === this.presetSelect || input === this.xCol || input === this.yCol || input === this.colorCol) {
                        this.updateControlVisibility();
                    }
                    this.generateFromControls();
                });
            }
        });
        [this.scaleModeSelect, this.nullHandlingSelect, this.dateUnitSelect, this.maxBinsSelect, this.numberFormatSelect, this.highlightCatSelect].forEach(sel => {
            if (sel) {
                sel.addEventListener('change', () => {
                    if (!this.isInternalUpdating) this.generateFromControls();
                });
            }
        });
        if (this.refLineSelect) {
            this.refLineSelect.addEventListener('change', () => {
                if (this.isInternalUpdating) return;
                this.updateControlVisibility();
                this.generateFromControls();
            });
        }
        if (this.refValueInput) {
            this.refValueInput.addEventListener('input', () => {
                if (this.isInternalUpdating) return;
                clearTimeout(this.renderDebounceTimer);
                this.renderDebounceTimer = setTimeout(() => this.generateFromControls(), 250);
            });
            this.refValueInput.addEventListener('change', () => {
                if (!this.isInternalUpdating) this.generateFromControls();
            });
        }
        if (this.chartTitleInput) {
            this.chartTitleInput.addEventListener('input', () => {
                if (this.isInternalUpdating) return;
                clearTimeout(this.renderDebounceTimer);
                this.renderDebounceTimer = setTimeout(() => this.generateFromControls(), 300);
            });
        }

        // Dimensions Listeners (Matching Sankey Behavior)
        if (this.autofitCheckbox) {
            this.autofitCheckbox.addEventListener('change', () => {
                if (this.autofitCheckbox.checked) {
                    if (this.customWidthInput) this.customWidthInput.value = '';
                    if (this.customHeightInput) this.customHeightInput.value = '';
                }
                if (!this.isInternalUpdating) this.generateFromControls();
            });
        }
        [this.customWidthInput, this.customHeightInput].forEach(inp => {
            if (inp) {
                inp.addEventListener('focus', () => {
                    if (this.autofitCheckbox && this.autofitCheckbox.checked) {
                        this.autofitCheckbox.checked = false;
                    }
                });
                inp.addEventListener('input', () => {
                    if (this.autofitCheckbox && this.autofitCheckbox.checked) {
                        this.autofitCheckbox.checked = false;
                    }
                    if (this.isInternalUpdating) return;
                    clearTimeout(this.renderDebounceTimer);
                    this.renderDebounceTimer = setTimeout(() => this.generateFromControls(), 300);
                });
                inp.addEventListener('change', () => {
                    if (this.autofitCheckbox && this.autofitCheckbox.checked) {
                        this.autofitCheckbox.checked = false;
                    }
                    if (!this.isInternalUpdating) this.generateFromControls();
                });
            }
        });

        // Mark & Style Listeners
        if (this.markFilledCheckbox) {
            this.markFilledCheckbox.addEventListener('change', () => {
                if (!this.isInternalUpdating) this.generateFromControls();
            });
        }
        if (this.markOpacityInput) {
            this.markOpacityInput.addEventListener('input', () => {
                if (this.markOpacityVal) this.markOpacityVal.textContent = this.markOpacityInput.value;
                if (!this.isInternalUpdating) {
                    clearTimeout(this.renderDebounceTimer);
                    this.renderDebounceTimer = setTimeout(() => this.generateFromControls(), 150);
                }
            });
        }
        if (this.markShapeSelect) {
            this.markShapeSelect.addEventListener('change', () => {
                if (!this.isInternalUpdating) this.generateFromControls();
            });
        }
        if (this.themeSelect) {
            this.themeSelect.addEventListener('change', () => {
                if (!this.isInternalUpdating) this.renderChart();
            });
        }
        if (this.labelsToggle) {
            this.labelsToggle.addEventListener('change', () => {
                if (!this.isInternalUpdating) this.generateFromControls();
            });
        }
        if (this.tooltipToggle) {
            this.tooltipToggle.addEventListener('change', () => {
                if (!this.isInternalUpdating) this.generateFromControls();
            });
        }

        // Axis, Scales & Facet Listeners
        [this.xScaleSelect, this.yScaleSelect, this.sortOrderSelect, this.facetColSelect].forEach(sel => {
            if (sel) {
                sel.addEventListener('change', () => {
                    if (!this.isInternalUpdating) this.generateFromControls();
                });
            }
        });
        if (this.zeroToggle) {
            this.zeroToggle.addEventListener('change', () => {
                if (!this.isInternalUpdating) this.generateFromControls();
            });
        }
        [this.xTitleInput, this.yTitleInput, this.domainMinInput, this.domainMaxInput].forEach(inp => {
            if (inp) {
                inp.addEventListener('input', () => {
                    if (this.isInternalUpdating) return;
                    clearTimeout(this.renderDebounceTimer);
                    this.renderDebounceTimer = setTimeout(() => this.generateFromControls(), 300);
                });
            }
        });

        // Demo & AI Buttons
        if (this.demoBtn) {
            this.demoBtn.addEventListener('click', () => this.loadSensibleDefaults());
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

        if (this.applyChatBtn) {
            this.applyChatBtn.addEventListener('click', () => {
                const spec = this.getSpecText()?.trim();
                if (!spec) return;
                if (typeof this.onApplyToChat === 'function') {
                    this.onApplyToChat({ spec, sourceChartId: this.sourceChartId });
                }
            });
        }

        if (this.pinCanvasBtn) {
            this.pinCanvasBtn.addEventListener('click', () => {
                let currentSpec = null;
                const raw = this.getSpecText()?.trim();
                if (raw) {
                    try {
                        currentSpec = JSON.parse(raw);
                    } catch (e) {
                        currentSpec = null;
                    }
                }
                if (!currentSpec) return;

                currentSpec = JSON.parse(JSON.stringify(currentSpec));
                const hasInlineValues = Array.isArray(currentSpec.data?.values) && currentSpec.data.values.length > 0;
                const title = this.chartTitleInput?.value?.trim() || (typeof currentSpec.title === 'string' ? currentSpec.title : null) || 'Vega-Lite Chart';
                const currentDatasetName = (typeof this.getDatasetName === 'function' ? this.getDatasetName() : null) || window.currentDatasetName || 'dataset.csv';
                const payload = hasInlineValues ? { spec: currentSpec } : { spec: currentSpec, dataRef: 'active-dataset' };

                window.dispatchEvent(new CustomEvent('dataviz:pin-card', {
                    detail: {
                        type: 'vega',
                        title: title || 'Vega-Lite Chart',
                        payload,
                        source: { origin: 'vega', datasetName: currentDatasetName, timestamp: Date.now() }
                    }
                }));
            });
        }

        // Zoom Controls
        if (this.zoomInBtn) this.zoomInBtn.addEventListener('click', () => this.setZoom(this.zoomLevel + 0.15));
        if (this.zoomOutBtn) this.zoomOutBtn.addEventListener('click', () => this.setZoom(this.zoomLevel - 0.15));
        if (this.zoomResetBtn) this.zoomResetBtn.addEventListener('click', () => this.setZoom(1.0));

        // Export Controls
        if (this.exportPngBtn) this.exportPngBtn.addEventListener('click', () => this.exportPng());
        if (this.exportSvgBtn) this.exportSvgBtn.addEventListener('click', () => this.exportSvg());
        if (this.exportJsonBtn) this.exportJsonBtn.addEventListener('click', () => this.exportJson());
        if (this.copyJsonBtn) this.copyJsonBtn.addEventListener('click', () => this.copyJson());

        // Abort previous global listeners if bindEvents is called again
        this._abortController?.abort();
        this._abortController = new AbortController();
        const { signal } = this._abortController;

        // Keyboard Shortcut: Ctrl/Cmd + B collapses left spec sidebar
        window.addEventListener('keydown', (e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b' && !this.container?.classList.contains('hidden')) {
                e.preventDefault();
                const isCollapsed = this.sidebar?.classList.contains('collapsed');
                this.toggleLeftSidebar(!isCollapsed);
            }
        }, { signal });

        // Window resize re-renders chart if autofit is enabled
        window.addEventListener('resize', () => {
            if (!this.container?.classList.contains('hidden') && this.autofitCheckbox?.checked) {
                clearTimeout(this.renderDebounceTimer);
                this.renderDebounceTimer = setTimeout(() => this.renderChart(), 200);
            }
        }, { signal });
    }

    teardown() {
        this._abortController?.abort();
        this._abortController = null;
        clearTimeout(this.renderDebounceTimer);
        this.renderDebounceTimer = null;
        this._renderSeq++;
        if (this.vegaView?.finalize) {
            try { this.vegaView.finalize(); } catch (_) {}
        }
        this.vegaView = null;
    }

    destroy() {
        this.teardown();
    }

    initCollapseState() {
        if (localStorage.getItem('vega_sidebar_collapsed') === 'true') {
            this.toggleLeftSidebar(true);
        }
        if (localStorage.getItem('vega_controls_collapsed') === 'true') {
            this.toggleRightSidebar(true);
        }
    }

    setSidebarCollapsed(collapse) {
        this.leftSidebarToggle?.setCollapsed(collapse);
        if (!collapse && this.cm) {
            setTimeout(() => this.cm.refresh(), 200);
        }
    }

    setControlsCollapsed(collapse) {
        this.controlsSidebarToggle?.setCollapsed(collapse);
    }

    toggleLeftSidebar(collapse) {
        this.setSidebarCollapsed(collapse);
    }

    toggleRightSidebar(collapse) {
        this.setControlsCollapsed(collapse);
    }

    setZoom(level) {
        this.zoomLevel = Math.max(0.3, Math.min(3.0, level));
        if (this.renderOutput) {
            this.renderOutput.style.transform = `scale(${this.zoomLevel})`;
        }
    }

    updateColumnOptions() {
        const data = this.getData() || [];
        const hasData = data.length > 0;
        const columns = hasData ? Object.keys(data[0] || {}) : [];
        const initialCols = hasData ? getInitialViewColumns(data) : { categoricalCol: '', numericCol: '' };
        populateColumnSelects([
            { select: this.xCol, defaultVal: initialCols.categoricalCol },
            { select: this.yCol, defaultVal: initialCols.numericCol },
            { select: this.colorCol, includeNone: true },
            { select: this.facetColSelect, includeNone: true }
        ], columns);
        this.updateControlVisibility();
    }

    loadSensibleDefaults() {
        const data = this.getData() || [];
        if (!data || data.length === 0) return;

        this.updateColumnOptions();
        const initialCols = getInitialViewColumns(data);
        const catCol = initialCols.categoricalCol;
        const numCol = initialCols.numericCol;

        if (this.presetSelect) this.presetSelect.value = 'bar';
        if (this.chartTitleInput) this.chartTitleInput.value = '';
        if (this.xCol && catCol) this.xCol.value = catCol;
        if (this.yCol && numCol) this.yCol.value = numCol;
        if (this.colorCol) this.colorCol.value = '';
        if (this.aggFunc) this.aggFunc.value = initialCols.numericCols.includes(numCol) ? 'sum' : 'none';

        this.generateFromControls();
    }

    /**
     * Determines whether column values are quantitative, temporal, or nominal.
     */
    inferType(colName) {
        if (!colName) return 'nominal';
        const data = this.getData() || [];
        const limit = Math.min(50, data.length);
        let sawValue = false;
        let allNumeric = true;
        let allTemporal = true;

        for (let i = 0; i < limit; i++) {
            const val = data[i][colName];
            if (val === null || val === undefined || val === '') continue;
            sawValue = true;
            if (typeof val === 'number') {
                if (!Number.isFinite(val)) allNumeric = false;
                allTemporal = false;
                continue;
            }
            if (typeof val === 'boolean') return 'nominal';
            if (typeof val === 'string') {
                const trimmed = val.trim();
                if (!trimmed) continue;
                // Leading-zero codes (e.g. ZIP codes, IDs like "00123") stay nominal
                if (/^[+-]?0\d+$/.test(trimmed)) return 'nominal';
                if (parseNumericValue(trimmed) === null) allNumeric = false;
                if (!/^\d{4}-\d{2}-\d{2}/.test(trimmed)) allTemporal = false;
                if (!allNumeric && !allTemporal) return 'nominal';
            } else {
                return 'nominal';
            }
        }
        if (!sawValue) return 'nominal';
        if (allNumeric) return 'quantitative';
        if (allTemporal) return 'temporal';
        return 'nominal';
    }

    /**
     * Translates active controls into a Vega-Lite v5 specification using non-destructive patching.
     */
    generateFromControls() {
        const preset = this.presetSelect?.value || 'bar';
        const isArc = preset === 'arc' || preset === 'pie' || preset === 'donut';
        const isHorizontalBar = preset === 'bar-horizontal';
        const isStackedBar = preset === 'bar-stacked';
        const isNormalizedBar = preset === 'bar-normalized';
        const isHistogram = preset === 'histogram';
        const isHeatmap = preset === 'heatmap';
        const markType = isArc
            ? 'arc'
            : (isHorizontalBar || isStackedBar || isNormalizedBar || isHistogram)
                ? 'bar'
                : isHeatmap
                    ? 'rect'
                    : preset;

        const title = this.chartTitleInput?.value?.trim() || '';
        const xField = this.xCol?.value || '';
        const yField = this.yCol?.value || '';
        const colorField = this.colorCol?.value || '';
        const agg = this.aggFunc?.value || 'none';
        const topNRaw = this.topNSelect?.value || 'all';
        const topNLimit = topNRaw === 'all' ? 0 : (parseInt(topNRaw, 10) || 0);

        // Config options
        const isAutofit = this.autofitCheckbox ? this.autofitCheckbox.checked : true;
        const customW = parseInt(this.customWidthInput?.value, 10);
        const customH = parseInt(this.customHeightInput?.value, 10);
        const isFilled = this.markFilledCheckbox ? this.markFilledCheckbox.checked : true;
        const opacityVal = parseFloat(this.markOpacityInput?.value || '0.85');
        const shapeVal = this.markShapeSelect?.value || 'circle';
        const showLabels = this.labelsToggle ? this.labelsToggle.checked : false;
        const showTooltips = this.tooltipToggle ? this.tooltipToggle.checked : true;
        const xScale = this.xScaleSelect?.value || 'linear';
        const yScale = this.yScaleSelect?.value || 'linear';
        const startZero = this.zeroToggle ? this.zeroToggle.checked : true;
        const sortOrder = this.sortOrderSelect?.value || 'default';
        const xTitle = this.xTitleInput?.value?.trim() || '';
        const yTitle = this.yTitleInput?.value?.trim() || '';
        const domainMin = parseFloat(this.domainMinInput?.value);
        const domainMax = parseFloat(this.domainMaxInput?.value);
        const facetCol = this.facetColSelect?.value || '';
        const scaleMode = this.scaleModeSelect?.value || 'abs';
        const nullMode = this.nullHandlingSelect?.value || 'hide';
        const dateUnit = this.dateUnitSelect?.value || 'none';
        const maxBinsRaw = this.maxBinsSelect?.value || 'auto';
        const numberFormat = this.numberFormatSelect?.value || 'auto';
        const highlightCat = this.highlightCatSelect?.value || '';
        const refLine = this.refLineSelect?.value || 'none';
        const refVal = parseFloat(this.refValueInput?.value);

        const applyDomainBounds = (scaleObj) => {
            const hasMin = !isNaN(domainMin);
            const hasMax = !isNaN(domainMax);
            if (hasMin && hasMax && domainMax > domainMin) {
                scaleObj.domain = [domainMin, domainMax];
            } else if (hasMin) {
                scaleObj.domainMin = domainMin;
            } else if (hasMax) {
                scaleObj.domainMax = domainMax;
            }
        };

        // Surgical patch: try reading existing spec to preserve custom transforms/unmapped properties
        let spec = {};
        const existingText = this.getSpecText()?.trim();
        if (existingText) {
            try {
                spec = JSON.parse(existingText);
            } catch (e) {
                spec = {};
            }
        }

        spec.$schema = spec.$schema || "https://vega.github.io/schema/vega-lite/v5.json";
        if (title) {
            spec.title = title;
            spec.description = title;
        } else {
            delete spec.title;
            delete spec.description;
        }

        // Dimensions (attached to unitSpec when faceted for VL v5 compliance)
        const targetDims = {};
        if (isAutofit) {
            targetDims.width = "container";
            targetDims.height = 360;
        } else {
            if (customW && customW >= 100) targetDims.width = customW;
            if (customH && customH >= 100) targetDims.height = customH;
        }
        spec.autosize = { type: "pad", contains: "padding" };

        // Mark definition (only apply filled to marks that support fill)
        const FILLABLE_MARKS = new Set(['bar', 'point', 'circle', 'square', 'arc']);
        const markDef = {
            type: markType,
            opacity: isNaN(opacityVal) ? 0.85 : opacityVal
        };
        if (FILLABLE_MARKS.has(markType)) {
            markDef.filled = isFilled;
        }
        if (isArc) {
            markDef.innerRadius = preset === 'pie' ? 0 : 30;
        }
        if (markType === 'point' || markType === 'circle') {
            markDef.shape = shapeVal;
        }

        // Helper to apply aggregation consistently (count works on any type)
        const applyAgg = (encObj, fieldType) => {
            if (agg === 'count') {
                encObj.aggregate = 'count';
                encObj.type = 'quantitative';
                return 'count';
            }
            if (agg !== 'none' && fieldType === 'quantitative') {
                encObj.aggregate = agg;
                return agg;
            }
            return null;
        };

        // Encodings
        const encoding = {};
        let appliedMetricField = null;
        let appliedMetricAgg = null;
        let appliedMetricType = null;

        if (isArc) {
            const thetaField = yField || xField;
            const thetaType = this.inferType(thetaField);
            const colorKey = colorField || xField || yField;
            const thetaEnc = thetaField ? { field: thetaField, type: thetaType } : { aggregate: 'count', type: 'quantitative' };

            if (agg === 'count' || (thetaField && thetaType !== 'quantitative' && agg === 'none')) {
                thetaEnc.aggregate = 'count';
                thetaEnc.type = 'quantitative';
                appliedMetricAgg = 'count';
            } else if (thetaField && agg !== 'none' && thetaType === 'quantitative') {
                thetaEnc.aggregate = agg;
                appliedMetricAgg = agg;
            }
            encoding.theta = thetaEnc;
            appliedMetricField = thetaField;
            appliedMetricType = thetaEnc.type;

            if (colorKey) {
                const colorEnc = { field: colorKey, type: 'nominal' };
                if (sortOrder !== 'default') colorEnc.sort = sortOrder;
                encoding.color = colorEnc;
            }

            if (showTooltips) {
                const tooltipFields = [];
                if (colorKey) tooltipFields.push({ field: colorKey, type: this.inferType(colorKey) });
                if (thetaField && (thetaField !== colorKey || appliedMetricAgg)) {
                    const tipTheta = { field: thetaField, type: thetaEnc.type };
                    if (appliedMetricAgg) tipTheta.aggregate = appliedMetricAgg;
                    tooltipFields.push(tipTheta);
                }
                if (tooltipFields.length > 0) encoding.tooltip = tooltipFields;
            }
        } else if (isHistogram) {
            const binField = xField || yField;
            if (binField) {
                const binCfg = maxBinsRaw !== 'auto' ? { maxbins: Number(maxBinsRaw) } : true;
                const xEnc = { field: binField, bin: binCfg, type: 'quantitative' };
                if (xTitle) xEnc.title = xTitle;
                encoding.x = xEnc;
            }
            const yEnc = { aggregate: 'count', type: 'quantitative' };
            if (yTitle) yEnc.title = yTitle;
            const ySc = {};
            if (yScale !== 'linear' && yScale !== 'default') ySc.type = yScale;
            if (!startZero) ySc.zero = false;
            applyDomainBounds(ySc);
            if (Object.keys(ySc).length > 0) yEnc.scale = ySc;
            encoding.y = yEnc;
            appliedMetricField = binField;
            appliedMetricAgg = 'count';
            appliedMetricType = 'quantitative';
        } else if (isHeatmap) {
            if (xField) {
                const xEnc = { field: xField, type: this.inferType(xField) };
                if (xTitle) xEnc.title = xTitle;
                if (sortOrder !== 'default') xEnc.sort = sortOrder;
                encoding.x = xEnc;
            }
            if (yField) {
                const yEnc = { field: yField, type: this.inferType(yField) };
                if (yTitle) yEnc.title = yTitle;
                encoding.y = yEnc;
            }
            const heatMetric = colorField || '';
            const heatAgg = agg === 'none' ? (heatMetric ? 'mean' : 'count') : agg;
            encoding.color = (heatAgg === 'count' || !heatMetric)
                ? { aggregate: 'count', type: 'quantitative' }
                : { field: heatMetric, aggregate: heatAgg, type: 'quantitative' };
        } else if (markType === 'boxplot') {
            if (xField) encoding.x = { field: xField, type: this.inferType(xField) };
            if (yField) encoding.y = { field: yField, type: 'quantitative' };
        } else if (isHorizontalBar) {
            const catField = xField || yField;
            const valField = (yField && yField !== xField) ? yField : '';
            if (catField) {
                const yEnc = { field: catField, type: this.inferType(catField) };
                if (yTitle) yEnc.title = yTitle;
                if (sortOrder !== 'default') yEnc.sort = sortOrder;
                encoding.y = yEnc;
            }
            if (valField) {
                const xType = this.inferType(valField);
                const xEnc = { field: valField, type: xType };
                appliedMetricAgg = applyAgg(xEnc, xType);
                appliedMetricField = valField;
                appliedMetricType = xEnc.type;
                const xSc = {};
                if (xScale !== 'linear' && xScale !== 'default') xSc.type = xScale;
                if (!startZero && xEnc.type === 'quantitative') xSc.zero = false;
                applyDomainBounds(xSc);
                if (Object.keys(xSc).length > 0) xEnc.scale = xSc;
                if (xTitle) xEnc.title = xTitle;
                encoding.x = xEnc;
            } else if (agg === 'count' && catField) {
                encoding.x = { aggregate: 'count', type: 'quantitative' };
                appliedMetricField = catField;
                appliedMetricAgg = 'count';
                appliedMetricType = 'quantitative';
            }
        } else {
            if (xField) {
                const xType = this.inferType(xField);
                const xEnc = { field: xField, type: xType };
                const xAgg = applyAgg(xEnc, xType);
                if (xAgg && !yField) {
                    appliedMetricField = xField;
                    appliedMetricAgg = xAgg;
                    appliedMetricType = xEnc.type;
                }

                const xSc = {};
                if (xScale !== 'linear' && xScale !== 'default') xSc.type = xScale;
                if (!startZero && xEnc.type === 'quantitative') xSc.zero = false;
                if (Object.keys(xSc).length > 0) xEnc.scale = xSc;

                if (xTitle) xEnc.title = xTitle;
                if (sortOrder !== 'default') xEnc.sort = sortOrder;
                encoding.x = xEnc;
            }

            if (yField) {
                const yType = this.inferType(yField);
                const yEnc = { field: yField, type: yType };
                appliedMetricAgg = applyAgg(yEnc, yType);
                appliedMetricField = yField;
                appliedMetricType = yEnc.type;

                if (isNormalizedBar) {
                    yEnc.stack = 'normalize';
                } else if (isStackedBar) {
                    yEnc.stack = 'zero';
                }

                const ySc = {};
                if (yScale !== 'linear' && yScale !== 'default') ySc.type = yScale;
                if (!startZero && yEnc.type === 'quantitative') ySc.zero = false;
                applyDomainBounds(ySc);
                if (Object.keys(ySc).length > 0) yEnc.scale = ySc;

                if (yTitle) yEnc.title = yTitle;
                encoding.y = yEnc;
            }
        }

        if (colorField && !isArc && !isHeatmap) {
            encoding.color = { field: colorField, type: this.inferType(colorField) };
        }

        // Date granularity (Feature 2)
        if (dateUnit !== 'none') {
            if (encoding.x?.type === 'temporal') {
                encoding.x.timeUnit = dateUnit;
            } else if (encoding.y?.type === 'temporal') {
                encoding.y.timeUnit = dateUnit;
            }
        }

        // Vega-Lite v5 auto-transforms (strip prior auto-generated transforms for idempotency)
        const AUTO_TRANSFORM_AS = new Set([
            '__top_n_group',
            '__null_cat',
            '__null_val',
            '__date_bucket',
            '__agg_val',
            '__pct_total',
            '__pct_val',
            '__base_val',
            '__index_val'
        ]);
        const isAutoNullFilter = (t) =>
            t && typeof t.filter === 'string' && t.filter.startsWith('isValid(datum[') && t.filter.includes('!== null');
        const existingTransforms = Array.isArray(spec.transform)
            ? spec.transform.filter(t => {
                if (!t) return false;
                if (t.as && AUTO_TRANSFORM_AS.has(t.as)) return false;
                if (Array.isArray(t.aggregate) && t.aggregate.some(a => AUTO_TRANSFORM_AS.has(a?.as))) return false;
                if (Array.isArray(t.joinaggregate) && t.joinaggregate.some(a => AUTO_TRANSFORM_AS.has(a?.as))) return false;
                if (Array.isArray(t.window) && t.window.some(a => AUTO_TRANSFORM_AS.has(a?.as))) return false;
                if (isAutoNullFilter(t)) return false;
                return true;
            })
            : [];

        const remapEncodingField = (fromField, toField, keepTitle = true) => {
            if (!fromField || !toField || fromField === toField) return;
            ['x', 'y', 'theta', 'color'].forEach(ch => {
                if (encoding[ch] && encoding[ch].field === fromField) {
                    encoding[ch].field = toField;
                    if (keepTitle && !encoding[ch].title) encoding[ch].title = fromField;
                }
            });
            if (appliedMetricField === fromField) appliedMetricField = toField;
        };

        // Null / empty handling (Feature 7)
        const nullCatField = isArc
            ? (colorField || xField || yField)
            : isHorizontalBar
                ? (xField || yField)
                : xField;
        const nullValField = isArc
            ? (yField || xField)
            : isHorizontalBar
                ? ((yField && yField !== xField) ? yField : '')
                : yField;
        if (nullMode === 'hide') {
            const fieldsToFilter = [...new Set([xField, yField].filter(Boolean))];
            fieldsToFilter.forEach(f => {
                const k = JSON.stringify(f);
                existingTransforms.push({
                    filter: `isValid(datum[${k}]) && datum[${k}] !== null && datum[${k}] !== ''`
                });
            });
        } else if (nullMode === 'label' && nullCatField && this.inferType(nullCatField) !== 'quantitative') {
            const k = JSON.stringify(nullCatField);
            existingTransforms.push({
                calculate: `isValid(datum[${k}]) && datum[${k}] !== null && toString(datum[${k}]) !== '' ? datum[${k}] : '(Empty)'`,
                as: '__null_cat'
            });
            remapEncodingField(nullCatField, '__null_cat', true);
        } else if (nullMode === 'zero' && nullValField && this.inferType(nullValField) === 'quantitative') {
            const k = JSON.stringify(nullValField);
            existingTransforms.push({
                calculate: `isValid(datum[${k}]) && datum[${k}] !== null && datum[${k}] !== '' && isFinite(+datum[${k}]) ? +datum[${k}] : 0`,
                as: '__null_val'
            });
            remapEncodingField(nullValField, '__null_val', true);
        }

        // Vega-Lite v5 Top-N bucketing (groups overflow categories into "Other")
        const bucketCatField = isArc
            ? (colorField || xField || yField)
            : isHorizontalBar
                ? (xField || yField)
                : xField;
        const bucketValField = isArc ? (yField || xField) : yField;
        const canBucketTopN = topNLimit > 0 && bucketCatField && !isHistogram && !isHeatmap && markType !== 'boxplot' && markType !== 'rect' && markType !== 'rule' && this.inferType(bucketCatField) === 'nominal';
        let activeBucketField = null;
        if (canBucketTopN) {
            const rows = this.getData() || [];
            const sourceBucketField = (nullMode === 'label' && bucketCatField === nullCatField) ? '__null_cat' : bucketCatField;
            const totals = new Map();
            rows.forEach(r => {
                const rawK = r[bucketCatField];
                const isBlank = rawK === null || rawK === undefined || String(rawK).trim() === '';
                if (isBlank && nullMode !== 'label') return;
                const key = isBlank ? '(Empty)' : String(rawK);
                const inc = (agg === 'count' || !bucketValField || this.inferType(bucketValField) !== 'quantitative')
                    ? 1
                    : (parseNumericValue(r[bucketValField]) ?? 0);
                totals.set(key, (totals.get(key) || 0) + inc);
            });
            if (totals.size > topNLimit) {
                const topNames = [...totals.entries()]
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, topNLimit)
                    .map(([k]) => k);
                const safeExprList = JSON.stringify(topNames);
                const safeFieldKey = JSON.stringify(sourceBucketField);
                existingTransforms.push({
                    calculate: `indexof(${safeExprList}, toString(datum[${safeFieldKey}])) >= 0 ? toString(datum[${safeFieldKey}]) : 'Other'`,
                    as: '__top_n_group'
                });
                activeBucketField = sourceBucketField;
            }
        }
        if (activeBucketField) {
            if (isArc && encoding.color && encoding.color.field === activeBucketField) {
                encoding.color.field = '__top_n_group';
                if (!encoding.color.title) encoding.color.title = bucketCatField;
            } else if (isHorizontalBar && encoding.y && encoding.y.field === activeBucketField) {
                encoding.y.field = '__top_n_group';
                if (!encoding.y.title) encoding.y.title = bucketCatField;
            } else if (encoding.x && encoding.x.field === activeBucketField) {
                encoding.x.field = '__top_n_group';
                if (!encoding.x.title) encoding.x.title = bucketCatField;
            }
        }

        // Scale mode: Percent-of-Total / Index=100 (Feature 1)
        const metricChannel = isArc ? 'theta' : (isHorizontalBar ? 'x' : 'y');
        const metricEnc = encoding[metricChannel];
        let appliedScalePct = false;
        let appliedScaleIndex = false;
        if (scaleMode !== 'abs' && !isHistogram && !isHeatmap && markType !== 'boxplot' && metricEnc && metricEnc.type === 'quantitative') {
            const origTitle = metricEnc.title || appliedMetricField || (appliedMetricAgg === 'count' ? 'Count' : 'Value');
            if (scaleMode === 'pct') {
                if ((isStackedBar || isNormalizedBar) && !isArc) {
                    metricEnc.stack = 'normalize';
                    appliedScalePct = true;
                } else {
                    const groupFields = [];
                    if (!isArc) {
                        const catEnc = isHorizontalBar ? encoding.y : encoding.x;
                        if (catEnc?.field) {
                            if (catEnc.timeUnit) {
                                existingTransforms.push({ timeUnit: catEnc.timeUnit, field: catEnc.field, as: '__date_bucket' });
                                catEnc.field = '__date_bucket';
                                delete catEnc.timeUnit;
                            }
                            groupFields.push(catEnc.field);
                        }
                    }
                    if (encoding.color?.field && !groupFields.includes(encoding.color.field)) {
                        groupFields.push(encoding.color.field);
                    }
                    if (facetCol && !groupFields.includes(facetCol)) {
                        groupFields.push(facetCol);
                    }
                    if (appliedMetricAgg) {
                        existingTransforms.push({
                            aggregate: [
                                appliedMetricAgg === 'count'
                                    ? { op: 'count', as: '__agg_val' }
                                    : { op: appliedMetricAgg, field: appliedMetricField, as: '__agg_val' }
                            ],
                            groupby: groupFields
                        });
                        existingTransforms.push({ joinaggregate: [{ op: 'sum', field: '__agg_val', as: '__pct_total' }] });
                        existingTransforms.push({ calculate: 'datum.__pct_total ? datum.__agg_val / datum.__pct_total : 0', as: '__pct_val' });
                    } else if (appliedMetricField) {
                        const mk = JSON.stringify(appliedMetricField);
                        existingTransforms.push({ joinaggregate: [{ op: 'sum', field: appliedMetricField, as: '__pct_total' }] });
                        existingTransforms.push({ calculate: `datum.__pct_total ? datum[${mk}] / datum.__pct_total : 0`, as: '__pct_val' });
                    }
                    metricEnc.field = '__pct_val';
                    delete metricEnc.aggregate;
                    if (!metricEnc.title) metricEnc.title = `${origTitle} (%)`;
                    appliedMetricField = '__pct_val';
                    appliedMetricAgg = null;
                    appliedMetricType = 'quantitative';
                    appliedScalePct = true;
                }
            } else if (scaleMode === 'index' && !isArc) {
                const catEnc = isHorizontalBar ? encoding.y : encoding.x;
                if (catEnc?.field) {
                    if (catEnc.timeUnit) {
                        existingTransforms.push({ timeUnit: catEnc.timeUnit, field: catEnc.field, as: '__date_bucket' });
                        catEnc.field = '__date_bucket';
                        delete catEnc.timeUnit;
                    }
                    const indexSortField = catEnc.field;
                    const groupFields = [indexSortField];
                    const winGroup = [];
                    if (encoding.color?.field && !groupFields.includes(encoding.color.field)) {
                        groupFields.push(encoding.color.field);
                        winGroup.push(encoding.color.field);
                    }
                    if (facetCol && !groupFields.includes(facetCol)) {
                        groupFields.push(facetCol);
                        winGroup.push(facetCol);
                    }
                    if (appliedMetricAgg) {
                        existingTransforms.push({
                            aggregate: [
                                appliedMetricAgg === 'count'
                                    ? { op: 'count', as: '__agg_val' }
                                    : { op: appliedMetricAgg, field: appliedMetricField, as: '__agg_val' }
                            ],
                            groupby: groupFields
                        });
                        const winObj = {
                            window: [{ op: 'first_value', field: '__agg_val', as: '__base_val' }],
                            sort: [{ field: indexSortField, order: 'ascending' }],
                            frame: [null, null]
                        };
                        if (winGroup.length > 0) winObj.groupby = winGroup;
                        existingTransforms.push(winObj);
                        existingTransforms.push({ calculate: 'datum.__base_val ? (datum.__agg_val / datum.__base_val) * 100 : 100', as: '__index_val' });
                    } else if (appliedMetricField) {
                        const mk = JSON.stringify(appliedMetricField);
                        const winObj = {
                            window: [{ op: 'first_value', field: appliedMetricField, as: '__base_val' }],
                            sort: [{ field: indexSortField, order: 'ascending' }],
                            frame: [null, null]
                        };
                        if (winGroup.length > 0) winObj.groupby = winGroup;
                        existingTransforms.push(winObj);
                        existingTransforms.push({ calculate: `datum.__base_val ? (datum[${mk}] / datum.__base_val) * 100 : 100`, as: '__index_val' });
                    }
                    metricEnc.field = '__index_val';
                    delete metricEnc.aggregate;
                    if (!metricEnc.title) metricEnc.title = `${origTitle} (Index=100)`;
                    appliedMetricField = '__index_val';
                    appliedMetricAgg = null;
                    appliedMetricType = 'quantitative';
                    appliedScaleIndex = true;
                }
            }
        }

        if (existingTransforms.length > 0) {
            spec.transform = existingTransforms;
        } else {
            delete spec.transform;
        }

        // Number format preset (Feature 6)
        const effectiveFormat = numberFormat !== 'auto'
            ? numberFormat
            : (appliedScalePct ? '.1%' : (appliedScaleIndex ? ',.1f' : ''));
        if (effectiveFormat && !isArc) {
            const fmtAxisEnc = isHorizontalBar ? encoding.x : encoding.y;
            if (fmtAxisEnc && fmtAxisEnc.type === 'quantitative') {
                fmtAxisEnc.axis = { ...(fmtAxisEnc.axis || {}), format: effectiveFormat };
            }
        }

        // Highlight one category (Feature 5)
        if (highlightCat && !isHeatmap) {
            const hlField = encoding.color?.field
                || (isArc ? (colorField || xField || yField) : (isHorizontalBar ? encoding.y?.field : encoding.x?.field));
            if (hlField) {
                const safeHlField = JSON.stringify(hlField);
                const safeHlVal = JSON.stringify(highlightCat);
                encoding.color = {
                    condition: {
                        test: `toString(datum[${safeHlField}]) === ${safeHlVal}`,
                        value: '#D55E00'
                    },
                    value: '#999999'
                };
            }
        }

        // Rebuild tooltips after transforms & formatting so fields/formats stay accurate
        if (showTooltips && !isArc) {
            const tooltipFields = [];
            if (encoding.x?.field) {
                const tipX = { field: encoding.x.field, type: encoding.x.type };
                if (encoding.x.title) tipX.title = encoding.x.title;
                if (encoding.x.aggregate) tipX.aggregate = encoding.x.aggregate;
                if (encoding.x.bin) tipX.bin = encoding.x.bin;
                if (encoding.x.timeUnit) tipX.timeUnit = encoding.x.timeUnit;
                if (effectiveFormat && tipX.type === 'quantitative' && isHorizontalBar) tipX.format = effectiveFormat;
                tooltipFields.push(tipX);
            }
            if (encoding.y?.field && encoding.y.field !== encoding.x?.field) {
                const tipY = { field: encoding.y.field, type: encoding.y.type };
                if (encoding.y.title) tipY.title = encoding.y.title;
                if (encoding.y.aggregate) tipY.aggregate = encoding.y.aggregate;
                if (encoding.y.timeUnit) tipY.timeUnit = encoding.y.timeUnit;
                if (effectiveFormat && tipY.type === 'quantitative' && !isHorizontalBar) tipY.format = effectiveFormat;
                tooltipFields.push(tipY);
            } else if (!encoding.y?.field && encoding.y?.aggregate) {
                const tipY = { aggregate: encoding.y.aggregate, type: 'quantitative' };
                if (effectiveFormat) tipY.format = effectiveFormat;
                tooltipFields.push(tipY);
            }
            if (encoding.color?.field && encoding.color.field !== encoding.x?.field && encoding.color.field !== encoding.y?.field) {
                const tipC = { field: encoding.color.field, type: encoding.color.type };
                if (encoding.color.title) tipC.title = encoding.color.title;
                if (encoding.color.aggregate) tipC.aggregate = encoding.color.aggregate;
                tooltipFields.push(tipC);
            }
            if (tooltipFields.length > 0) encoding.tooltip = tooltipFields;
        } else if (showTooltips && isArc && Array.isArray(encoding.tooltip)) {
            encoding.tooltip = encoding.tooltip.map(t => {
                if (activeBucketField && t.field === activeBucketField) {
                    return { ...t, field: '__top_n_group', title: t.title || bucketCatField };
                }
                if (appliedScalePct && t.type === 'quantitative') {
                    return { ...t, field: '__pct_val', format: effectiveFormat || '.1%', aggregate: undefined };
                }
                if (effectiveFormat && t.type === 'quantitative') {
                    return { ...t, format: effectiveFormat };
                }
                return t;
            });
        }

        // Data Labels (Multi-layer compilation; skip arc/boxplot/heatmap)
        const layers = [];
        let unitSpec;
        if (showLabels && !isArc && markType !== 'boxplot' && !isHeatmap && (xField || yField)) {
            const metricField = appliedMetricField || yField || xField;
            const metricType = appliedMetricType || this.inferType(metricField);
            const escapedDatumKey = (appliedMetricAgg === 'count'
                ? '__count'
                : (appliedMetricAgg && metricField ? `${appliedMetricAgg}_${metricField}` : metricField)
            ).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

            const textMark = {
                type: 'text',
                align: isHorizontalBar ? 'left' : 'center',
                baseline: isHorizontalBar ? 'middle' : 'bottom',
                fontSize: 11
            };
            if (isHorizontalBar) {
                textMark.dx = { expr: `datum['${escapedDatumKey}'] < 0 ? -18 : 6` };
            } else {
                textMark.dy = { expr: `datum['${escapedDatumKey}'] < 0 ? 12 : -6` };
            }

            const textEnc = {
                x: encoding.x ? { ...encoding.x } : undefined,
                y: encoding.y ? { ...encoding.y } : undefined,
                text: appliedMetricAgg === 'count'
                    ? { aggregate: 'count', type: 'quantitative' }
                    : { field: metricField, type: metricType }
            };
            if (appliedMetricAgg && appliedMetricAgg !== 'count') {
                textEnc.text.aggregate = appliedMetricAgg;
            }
            if (effectiveFormat) {
                textEnc.text.format = effectiveFormat;
            }
            // Keep label stacking aligned with stacked bar/area series
            if (encoding.color && (isStackedBar || isNormalizedBar || markType === 'bar' || markType === 'area')) {
                textEnc.color = { ...encoding.color };
            }
            delete textEnc.tooltip;

            layers.push({ mark: markDef, encoding: encoding });
            layers.push({ mark: textMark, encoding: textEnc });
        }

        // Reference line layer (Feature 4)
        if (refLine !== 'none' && !isArc && !isHeatmap && markType !== 'boxplot') {
            const refAxis = isHorizontalBar ? 'x' : 'y';
            let refEncoding = null;
            if (refLine === 'custom' && !isNaN(refVal)) {
                refEncoding = { [refAxis]: { datum: refVal } };
            } else if ((refLine === 'mean' || refLine === 'median') && encoding[refAxis]?.field) {
                refEncoding = { [refAxis]: { aggregate: refLine, field: encoding[refAxis].field } };
            }
            if (refEncoding) {
                if (layers.length === 0) {
                    layers.push({ mark: markDef, encoding: encoding });
                }
                layers.push({
                    mark: { type: 'rule', strokeDash: [4, 4], color: '#64748B', size: 1.5 },
                    encoding: refEncoding
                });
            }
        }

        unitSpec = layers.length > 0
            ? { layer: layers }
            : { mark: markDef, encoding: encoding };

        // Vega-Lite v5 faceting requires mark/encoding/layer inside spec.spec
        delete spec.mark;
        delete spec.encoding;
        delete spec.layer;
        if (facetCol) {
            delete spec.width;
            delete spec.height;
            spec.facet = { field: facetCol, type: this.inferType(facetCol), columns: 2 };
            spec.spec = { ...targetDims, ...unitSpec };
        } else {
            delete spec.facet;
            delete spec.spec;
            if (targetDims.width !== undefined) spec.width = targetDims.width;
            if (targetDims.height !== undefined) spec.height = targetDims.height;
            Object.assign(spec, unitSpec);
        }

        const formatted = formatVegaSpec(spec);
        this.setSpecText(formatted);
        this.renderChart(spec);
    }

    /**
     * Inspects active spec and synchronizes matching BASE & Chart Config controls.
     */
    syncControlsFromSpec() {
        const text = this.getSpecText()?.trim();
        if (!text) return;
        try {
            const spec = JSON.parse(text);
            this.isInternalUpdating = true;

            // Dimensions
            if (spec.width === 'container' || (!spec.width && !spec.height)) {
                if (this.autofitCheckbox) this.autofitCheckbox.checked = true;
                if (this.customWidthInput) this.customWidthInput.value = '';
                if (this.customHeightInput) this.customHeightInput.value = '';
            } else {
                if (this.autofitCheckbox) this.autofitCheckbox.checked = false;
                if (this.customWidthInput) {
                    this.customWidthInput.value = typeof spec.width === 'number' ? spec.width : '';
                }
                if (this.customHeightInput) {
                    this.customHeightInput.value = typeof spec.height === 'number' ? spec.height : '';
                }
            }

            // Inspect mark and encoding (unwrap spec.spec if faceted, then first layer if layered)
            const innerSpec = spec.spec || spec;
            const targetSpec = (Array.isArray(innerSpec.layer) && innerSpec.layer.length > 0) ? innerSpec.layer[0] : innerSpec;
            const markObj = typeof targetSpec.mark === 'string' ? { type: targetSpec.mark } : (targetSpec.mark || {});
            const markType = markObj.type;

            if (markType && this.presetSelect) {
                const option = Array.from(this.presetSelect.options).find(o => o.value === markType);
                if (option) this.presetSelect.value = markType;
            }

            if (this.markFilledCheckbox) {
                this.markFilledCheckbox.checked = markObj.filled !== false;
            }
            if (this.markOpacityInput && markObj.opacity !== undefined) {
                this.markOpacityInput.value = markObj.opacity;
                if (this.markOpacityVal) this.markOpacityVal.textContent = markObj.opacity;
            }
            if (this.markShapeSelect && markObj.shape) {
                this.markShapeSelect.value = markObj.shape;
            }

            // Data labels detection (second layer with mark.type === 'text')
            const hasDataLabels = Array.isArray(innerSpec.layer) && innerSpec.layer.some(l => {
                const t = typeof l.mark === 'string' ? l.mark : l.mark?.type;
                return t === 'text';
            });
            if (this.labelsToggle) {
                this.labelsToggle.checked = hasDataLabels;
            }

            // Title
            if (spec.title && this.chartTitleInput) {
                this.chartTitleInput.value = typeof spec.title === 'string' ? spec.title : (spec.title.text || '');
            } else if (!spec.title && this.chartTitleInput) {
                this.chartTitleInput.value = '';
            }

            // Encodings (clear omitted fields instead of leaving stale selections)
            const enc = targetSpec.encoding || {};
            if (this.xCol) this.xCol.value = enc.x?.field || '';
            if (this.yCol) this.yCol.value = enc.y?.field || '';
            if (this.colorCol) this.colorCol.value = enc.color?.field || '';

            // Aggregation
            const agg = enc.y?.aggregate || enc.x?.aggregate || enc.theta?.aggregate;
            if (agg && this.aggFunc) {
                const opt = Array.from(this.aggFunc.options).find(o => o.value === agg);
                if (opt) this.aggFunc.value = agg;
            } else if (this.aggFunc) {
                this.aggFunc.value = 'none';
            }

            // Scales & Axis (avoid forcing 'linear' on nominal/temporal fields)
            if (this.xScaleSelect) {
                if (enc.x?.scale?.type) {
                    this.xScaleSelect.value = enc.x.scale.type;
                } else if (enc.x?.type === 'quantitative') {
                    this.xScaleSelect.value = 'linear';
                }
            }
            if (this.yScaleSelect) {
                if (enc.y?.scale?.type) {
                    this.yScaleSelect.value = enc.y.scale.type;
                } else if (enc.y?.type === 'quantitative') {
                    this.yScaleSelect.value = 'linear';
                }
            }
            if (this.zeroToggle) {
                const zeroDisabled = enc.y?.scale?.zero === false || enc.x?.scale?.zero === false;
                this.zeroToggle.checked = !zeroDisabled;
            }
            if (this.sortOrderSelect) {
                const sortVal = typeof enc.x?.sort === 'string'
                    ? enc.x.sort
                    : (typeof enc.y?.sort === 'string' ? enc.y.sort : (typeof enc.color?.sort === 'string' ? enc.color.sort : 'default'));
                this.sortOrderSelect.value = sortVal;
            }
            if (this.xTitleInput) this.xTitleInput.value = enc.x?.title || '';
            if (this.yTitleInput) this.yTitleInput.value = enc.y?.title || '';
            const boundScale = enc.y?.scale?.domain || enc.y?.scale?.domainMin !== undefined || enc.y?.scale?.domainMax !== undefined
                ? enc.y.scale
                : enc.x?.scale;
            if (this.domainMinInput && Array.isArray(boundScale?.domain)) {
                this.domainMinInput.value = boundScale.domain[0] ?? '';
                if (this.domainMaxInput) this.domainMaxInput.value = boundScale.domain[1] ?? '';
            } else if (this.domainMinInput) {
                this.domainMinInput.value = boundScale?.domainMin ?? '';
                if (this.domainMaxInput) this.domainMaxInput.value = boundScale?.domainMax ?? '';
            }

            // Tooltips
            if (this.tooltipToggle) {
                this.tooltipToggle.checked = enc.tooltip !== undefined && enc.tooltip !== null;
            }

            // Facet
            if (this.facetColSelect) {
                this.facetColSelect.value = spec.facet?.field || '';
            }
        } catch (e) {
            // Non-fatal if spec is currently being typed
        } finally {
            this.isInternalUpdating = false;
        }
    }

    /**
     * Compiles and renders the Vega-Lite specification via vegaEmbed.
     */
    async renderChart(specObj = null) {
        if (!this.renderOutput) return;

        if (!window.vegaEmbed || !window.vega) {
            setTimeout(() => {
                if (window.vegaEmbed && window.vega) {
                    this.renderChart(specObj);
                } else {
                    this.showError('Vega libraries are still loading or unavailable. Please check your network connection.');
                }
            }, 300);
            return;
        }

        let spec = specObj;
        if (!spec) {
            const raw = this.getSpecText()?.trim();
            if (!raw) return;
            try {
                spec = JSON.parse(raw);
            } catch (err) {
                this.showError(`JSON Syntax Error: ${err.message}`);
                return;
            }
        }

        // Deep clone spec to inject workspace dataset without bloating editor JSON
        const runtimeSpec = JSON.parse(JSON.stringify(spec));
        if (!runtimeSpec.data || !runtimeSpec.data.values || runtimeSpec.data.values.length === 0) {
            const data = this.getData() || [];
            runtimeSpec.data = { values: data };
        }

        // Resolve container width to concrete pixel width to avoid 0-width flex collapse
        const wrapperW = this.canvasWrapper?.clientWidth || this.renderOutput?.parentElement?.clientWidth || 750;
        const availableW = Math.max(320, wrapperW - 80);

        if (runtimeSpec.width === 'container' || !runtimeSpec.width) {
            runtimeSpec.width = availableW;
        } else if (typeof runtimeSpec.width === 'number') {
            runtimeSpec.width = Math.max(100, runtimeSpec.width);
        }

        const wrapperH = this.canvasWrapper?.clientHeight || this.renderOutput?.parentElement?.clientHeight || 0;
        if (runtimeSpec.height === 'container' || !runtimeSpec.height) {
            runtimeSpec.height = wrapperH > 200 ? Math.max(300, wrapperH - 100) : 420;
        } else if (typeof runtimeSpec.height === 'number') {
            runtimeSpec.height = Math.max(100, runtimeSpec.height);
        }

        runtimeSpec.autosize = { type: 'pad', contains: 'padding' };

        // Apply selected Vega theme tokens (append only when spec omits explicit overrides)
        const themeKey = this.themeSelect?.value || 'default';
        const activeTheme = VEGA_THEMES[themeKey] || CHART_CONFIG;
        runtimeSpec.background = runtimeSpec.background || activeTheme.background;
        runtimeSpec.config = runtimeSpec.config || {};
        if (!runtimeSpec.config.axis) runtimeSpec.config.axis = { ...activeTheme.axis };
        if (!runtimeSpec.config.legend) runtimeSpec.config.legend = { ...activeTheme.legend };
        if (!runtimeSpec.config.title) runtimeSpec.config.title = { ...activeTheme.title };
        if (!runtimeSpec.config.range) runtimeSpec.config.range = { ...activeTheme.range };
        if (!runtimeSpec.config.view) runtimeSpec.config.view = { ...(activeTheme.view || { stroke: '#E2E8F0' }) };
        // Single-series bars/points default to theme primary color unless author set a color or explicitly disabled fill
        const _inner = runtimeSpec.spec || runtimeSpec;
        const _firstMark = Array.isArray(_inner.layer) ? _inner.layer[0]?.mark : _inner.mark;
        const _isUnfilled = typeof _firstMark === 'object' && _firstMark?.filled === false;
        const _hasColor = _inner.encoding?.color || (_inner.layer || []).some(l => l.encoding?.color);
        const _primaryFill = activeTheme.range?.category?.[0] || '#0072B2';
        if (!_hasColor && !_isUnfilled && !runtimeSpec.config.bar) runtimeSpec.config.bar = { fill: _primaryFill };
        if (!_hasColor && !_isUnfilled && !runtimeSpec.config.point) runtimeSpec.config.point = { fill: _primaryFill };

        const seq = ++this._renderSeq;
        try {
            this.clearError();
            if (this.vegaView && typeof this.vegaView.finalize === 'function') {
                this.vegaView.finalize();
                this.vegaView = null;
            }
            const res = await window.vegaEmbed(this.renderOutput, runtimeSpec, {
                actions: false,
                renderer: 'svg',
                mode: 'vega-lite',
                vega: window.vega,
                vegaLite: window.vl || window.vegaLite
            });
            if (seq !== this._renderSeq) {
                res.view?.finalize?.();
                return;
            }
            this.vegaView = res.view;
            this.setZoom(this.zoomLevel);
        } catch (err) {
            if (seq !== this._renderSeq) return;
            console.warn('VegaEmbed compilation error:', err);
            this.showError(`Vega Error: ${err.message || String(err)}`);
        }
    }

    setSourceChartId(chartId) {
        this.sourceChartId = chartId;
        if (this.applyChatBtn) {
            this.applyChatBtn.innerHTML = chartId
                ? '<i class="fa-solid fa-arrows-rotate"></i><span>Update in Chat</span>'
                : '<i class="fa-solid fa-paper-plane"></i><span>Send to Chat</span>';
            this.applyChatBtn.title = chartId ? 'Update this chart in the originating chat card' : 'Send this chart to chat as a new card';
        }
    }

    loadSpec(spec, sourceChartId = null) {
        if (!spec) return;
        this.setSourceChartId(sourceChartId);
        const text = formatVegaSpec(spec);
        this.setSpecText(text);
        this.syncControlsFromSpec();
        this.renderChart();
    }

    formatJson() {
        const raw = this.getSpecText()?.trim();
        if (!raw) return;
        try {
            const formatted = formatVegaSpec(raw);
            this.setSpecText(formatted);
            this.clearError();
        } catch (err) {
            this.showError(`Cannot format spec: ${err.message}`);
        }
    }

    showError(msg) {
        if (this.errorNotice) {
            this.errorNotice.textContent = msg;
            this.errorNotice.classList.remove('hidden');
        }
    }

    clearError() {
        if (this.errorNotice) {
            this.errorNotice.textContent = '';
            this.errorNotice.classList.add('hidden');
        }
    }

    async generateWithAI(customPrompt = '') {
        const data = this.getData() || [];
        if (!data || data.length === 0) {
            this.showError('Please load a dataset or demo data first.');
            return;
        }

        const mark = this.presetSelect?.value || 'bar';
        const cols = Object.keys(data[0] || {}).filter(c => !isInternalColumn(c));

        let systemPrompt = `Create a clean, syntactically valid Vega-Lite v5 specification JSON for this dataset.\n`;
        systemPrompt += `Columns: ${cols.join(', ')}\n`;
        systemPrompt += `Preferred mark type: ${mark}\n`;
        if (customPrompt) systemPrompt += `User Instructions: ${customPrompt}\n`;
        systemPrompt += `IMPORTANT: Output ONLY the valid Vega-Lite specification JSON enclosed in \`\`\`vega-lite ... \`\`\` code fence. Do NOT embed full data rows; use "data": { "name": "source" } or omit data so the client injects the dataset. Do NOT include conversational commentary outside the fence.`;

        try {
            await withButtonSpinner(this.aiBtn, async () => {
                const specJson = await fetchAiDiagram({
                    systemPrompt,
                    sampleData: data,
                    codeRegex: /```(?:vega-lite|vega|json)?\s*([\s\S]*?)\s*```/i
                });

                if (specJson && (specJson.startsWith('{') || specJson.includes('"mark"'))) {
                    this.loadSpec(specJson);
                } else {
                    this.showError('AI did not return a valid Vega-Lite specification code block.');
                }
            });
        } catch (err) {
            console.error('Vega AI error:', err);
            this.showError(`AI generation failed: ${err.message}`);
            if (err?.code === 'LLM_AUTH_ERROR') {
                this.onAuthError?.(err);
            }
        }
    }

    async exportPng() {
        if (!this.vegaView) return;
        try {
            const url = await this.vegaView.toImageURL('png', 2);
            const a = document.createElement('a');
            a.href = url;
            a.download = `vega-chart-${Date.now()}.png`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
        } catch (err) {
            alert(`Failed to export PNG: ${err.message}`);
        }
    }

    async exportSvg() {
        if (!this.vegaView) return;
        try {
            const svgStr = await this.vegaView.toSVG();
            const blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `vega-chart-${Date.now()}.svg`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        } catch (err) {
            alert(`Failed to export SVG: ${err.message}`);
        }
    }

    exportJson() {
        const text = this.getSpecText() || '{}';
        const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `vega-spec-${Date.now()}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    copyJson() {
        copyToClipboard(this.getSpecText() || '', this.copyJsonBtn);
    }

    exportState() {
        return {
            spec: this.getSpecText(),
            preset: this.presetSelect?.value || 'bar',
            title: this.chartTitleInput?.value || '',
            xCol: this.xCol?.value || '',
            yCol: this.yCol?.value || '',
            colorCol: this.colorCol?.value || '',
            aggFunc: this.aggFunc?.value || 'none',
            zoomLevel: this.zoomLevel || 1.0,
            leftCollapsed: this.sidebar?.classList.contains('collapsed') ?? true,
            rightCollapsed: this.controlsSidebar?.classList.contains('collapsed') ?? false,
            // Config options
            isAutofit: this.autofitCheckbox ? this.autofitCheckbox.checked : true,
            customWidth: this.customWidthInput?.value || '',
            customHeight: this.customHeightInput?.value || '',
            isFilled: this.markFilledCheckbox ? this.markFilledCheckbox.checked : true,
            opacity: this.markOpacityInput?.value || '0.85',
            shape: this.markShapeSelect?.value || 'circle',
            theme: this.themeSelect?.value || 'default',
            topN: this.topNSelect?.value || 'all',
            showLabels: this.labelsToggle ? this.labelsToggle.checked : false,
            showTooltips: this.tooltipToggle ? this.tooltipToggle.checked : true,
            xScale: this.xScaleSelect?.value || 'linear',
            yScale: this.yScaleSelect?.value || 'linear',
            startZero: this.zeroToggle ? this.zeroToggle.checked : true,
            sortOrder: this.sortOrderSelect?.value || 'default',
            xTitle: this.xTitleInput?.value || '',
            yTitle: this.yTitleInput?.value || '',
            domainMin: this.domainMinInput?.value || '',
            domainMax: this.domainMaxInput?.value || '',
            facetCol: this.facetColSelect?.value || '',
            scaleMode: this.scaleModeSelect?.value || 'abs',
            nullHandling: this.nullHandlingSelect?.value || 'hide',
            dateUnit: this.dateUnitSelect?.value || 'none',
            maxBins: this.maxBinsSelect?.value || 'auto',
            numberFormat: this.numberFormatSelect?.value || 'auto',
            highlightCat: this.highlightCatSelect?.value || '',
            refLine: this.refLineSelect?.value || 'none',
            refValue: this.refValueInput?.value || ''
        };
    }

    reset() {
        this.sourceChartId = null;
        if (this.vegaView && typeof this.vegaView.finalize === 'function') {
            this.vegaView.finalize();
            this.vegaView = null;
        }
        if (this.textEditor) this.textEditor.value = '';
        if (this.renderOutput) this.renderOutput.innerHTML = '';
        this.clearError();
    }

    importState(state) {
        if (!state) return;
        this.sourceChartId = null;
        this.updateColumnOptions();
        if (state.preset !== undefined && this.presetSelect) this.presetSelect.value = state.preset;
        if (state.title !== undefined && this.chartTitleInput) this.chartTitleInput.value = state.title;
        if (state.xCol !== undefined && this.xCol) this.xCol.value = state.xCol;
        if (state.yCol !== undefined && this.yCol) this.yCol.value = state.yCol;
        if (state.colorCol !== undefined && this.colorCol) this.colorCol.value = state.colorCol;
        if (state.aggFunc !== undefined && this.aggFunc) this.aggFunc.value = state.aggFunc;
        if (typeof state.zoomLevel === 'number') this.setZoom(state.zoomLevel);

        if (state.leftCollapsed !== undefined) this.toggleLeftSidebar(state.leftCollapsed);
        if (state.rightCollapsed !== undefined) this.toggleRightSidebar(state.rightCollapsed);

        // Restore Config options (keep custom W/H editable so focus/input auto-unchecks autofit)
        if (state.isAutofit !== undefined && this.autofitCheckbox) {
            this.autofitCheckbox.checked = state.isAutofit;
        }
        if (state.customWidth !== undefined && this.customWidthInput) this.customWidthInput.value = state.customWidth;
        if (state.customHeight !== undefined && this.customHeightInput) this.customHeightInput.value = state.customHeight;
        if (state.isFilled !== undefined && this.markFilledCheckbox) this.markFilledCheckbox.checked = state.isFilled;
        if (state.opacity !== undefined && this.markOpacityInput) {
            this.markOpacityInput.value = state.opacity;
            if (this.markOpacityVal) this.markOpacityVal.textContent = state.opacity;
        }
        if (state.shape !== undefined && this.markShapeSelect) this.markShapeSelect.value = state.shape;
        if (state.theme !== undefined && this.themeSelect) this.themeSelect.value = state.theme;
        if (state.topN !== undefined && this.topNSelect) this.topNSelect.value = state.topN;
        if (state.showLabels !== undefined && this.labelsToggle) this.labelsToggle.checked = state.showLabels;
        if (state.showTooltips !== undefined && this.tooltipToggle) this.tooltipToggle.checked = state.showTooltips;
        if (state.xScale !== undefined && this.xScaleSelect) this.xScaleSelect.value = state.xScale;
        if (state.yScale !== undefined && this.yScaleSelect) this.yScaleSelect.value = state.yScale;
        if (state.startZero !== undefined && this.zeroToggle) this.zeroToggle.checked = state.startZero;
        if (state.sortOrder !== undefined && this.sortOrderSelect) this.sortOrderSelect.value = state.sortOrder;
        if (state.xTitle !== undefined && this.xTitleInput) this.xTitleInput.value = state.xTitle;
        if (state.yTitle !== undefined && this.yTitleInput) this.yTitleInput.value = state.yTitle;
        if (state.domainMin !== undefined && this.domainMinInput) this.domainMinInput.value = state.domainMin;
        if (state.domainMax !== undefined && this.domainMaxInput) this.domainMaxInput.value = state.domainMax;
        if (state.facetCol !== undefined && this.facetColSelect) this.facetColSelect.value = state.facetCol;
        if (state.scaleMode !== undefined && this.scaleModeSelect) this.scaleModeSelect.value = state.scaleMode;
        if (state.nullHandling !== undefined && this.nullHandlingSelect) this.nullHandlingSelect.value = state.nullHandling;
        if (state.dateUnit !== undefined && this.dateUnitSelect) this.dateUnitSelect.value = state.dateUnit;
        if (state.maxBins !== undefined && this.maxBinsSelect) this.maxBinsSelect.value = state.maxBins;
        if (state.numberFormat !== undefined && this.numberFormatSelect) this.numberFormatSelect.value = state.numberFormat;
        if (state.refLine !== undefined && this.refLineSelect) this.refLineSelect.value = state.refLine;
        if (state.refValue !== undefined && this.refValueInput) this.refValueInput.value = state.refValue;

        this.updateControlVisibility();
        if (state.highlightCat !== undefined && this.highlightCatSelect) {
            if (state.highlightCat && !Array.from(this.highlightCatSelect.options).some(o => o.value === state.highlightCat)) {
                const opt = document.createElement('option');
                opt.value = state.highlightCat;
                opt.textContent = state.highlightCat;
                this.highlightCatSelect.appendChild(opt);
            }
            this.highlightCatSelect.value = state.highlightCat;
        }
        if (state.spec) {
            this.setSpecText(state.spec);
            this.renderChart();
        } else {
            this.generateFromControls();
        }
    }
}
