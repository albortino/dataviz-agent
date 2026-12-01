/**
 * Main Application Orchestrator
 * Coordinates top-level navigation, data loading (CSV / demo data),
 * modal dialogs, and delegates visualization controls to modular sub-managers:
 *  - Data Transform & Analysis: ./js/data-transform.js
 *  - Mermaid Diagrams: ./js/mermaid.js
 *  - Sankey Visualizations: ./js/sankey.js
 *  - SandDance 3D Unit Vis: ./js/sanddance.js
 *  - AI ReAct Agent: ./js/agent.js
 *  - Provider Settings: ./js/settings.js
 */

import { detectType, parseValue, processFullCSV } from './js/data-transform.js';
import { duckdbEngine, tableToObjects } from './js/duckdb-engine.js';
import { LineUpManager } from './js/lineup.js';
import { MermaidManager } from './js/mermaid.js';
import { SankeyManager } from './js/sankey.js';
import { VegaManager } from './js/vega.js';
import { SandDanceManager } from './js/sanddance.js';
import { GraphicWalkerManager } from './js/graphic-walker.js';
import { AgentManager } from './js/agent.js?v=20261020_v6';
import { SettingsManager } from './js/settings.js';
import { CanvasManager } from './js/canvas.js';
import { exportSession, validateDatasetForSession, restoreSessionState } from './js/session.js';
import { AutoExploreController } from './js/auto-explore.js';
import {
    hydrateViewLink,
    buildViewLinkSnapshotCard,
    validateViewLink,
    countViewLinksReferencingColumn,
    rewriteViewLinkColumn,
    summarizeLineupDump,
    summarizeExplorerState
} from './js/deep-link.js';
import { DataViewManager } from './js/data-view-table.js';
import { CohortDriverEngine } from './js/cohort-driver.js';
import { JupyterBridge } from './js/jupyter-bridge.js';
import { ReportExporter } from './js/report-exporter.js';
import { TutorialOverlay } from './js/tutorial.js';

const isInternalColumn = c => c === 'GL_ORDINAL' || c === '_unit_id' || (typeof c === 'string' && c.startsWith('__'));

window.duckdbEngine = duckdbEngine;

document.addEventListener('DOMContentLoaded', () => {
    // Navigation & Container Elements
    const headerBrandBtn = document.getElementById('header-brand');
    const welcomeReturnBtn = document.getElementById('welcome-return-btn');
    const showLineupBtn = document.getElementById('show-lineup-btn');
    const showGraphicwalkerBtn = document.getElementById('show-graphicwalker-btn');
    const plotsSplitHub = document.getElementById('plots-split-hub');
    const plotsPrimaryBtn = document.getElementById('plots-primary-btn');
    const plotsPrimaryIcon = document.getElementById('plots-primary-icon');
    const plotsPrimaryLabel = document.getElementById('plots-primary-label');
    const plotsMenuToggleBtn = document.getElementById('plots-menu-toggle-btn');
    const plotsPopoverMenu = document.getElementById('plots-popover-menu');
    const plotsItemVega = document.getElementById('plots-item-vega');
    const plotsItemSankey = document.getElementById('plots-item-sankey');
    const plotsItemMermaid = document.getElementById('plots-item-mermaid');
    const plotsItemSanddance = document.getElementById('plots-item-sanddance');
    const showAgentBtn = document.getElementById('show-agent-btn');
    const showCanvasBtn = document.getElementById('show-canvas-btn');
    const headerSpecToggleBtn = document.getElementById('header-spec-toggle-btn');
    const headerControlsToggleBtn = document.getElementById('header-controls-toggle-btn');
    const headerControlsLabel = document.getElementById('header-controls-label');
    const visualViewButtons = [showLineupBtn, showGraphicwalkerBtn, plotsPrimaryBtn, showCanvasBtn];
    // Note: plotsMenuToggleBtn is intentionally NOT in allViewButtons. Disabled
    // buttons never fire click events, so including the Charts engine picker
    // would make the dropdown unopenable. The picker stays enabled so users
    // can always switch engines; engine items no-op until data is loaded.
    const allViewButtons = [showLineupBtn, showGraphicwalkerBtn, plotsPrimaryBtn, showCanvasBtn, showAgentBtn, headerControlsToggleBtn, headerSpecToggleBtn];

    // Tool View Containers
    const lineupContainer = document.getElementById('lineup-container');
    const graphicwalkerContainer = document.getElementById('graphic-walker-container');
    const sanddanceContainer = document.getElementById('sanddance-container');
    const mermaidContainer = document.getElementById('mermaid-container');
    const sankeyContainer = document.getElementById('sankey-container');
    const vegaContainer = document.getElementById('vega-container');
    const canvasContainer = document.getElementById('canvas-container');
    const agentContainer = document.getElementById('agent-container');
    const copilotDragHandle = document.getElementById('copilot-drag-handle');
    const visualContainers = [lineupContainer, graphicwalkerContainer, sanddanceContainer, mermaidContainer, sankeyContainer, vegaContainer, canvasContainer];
    const allContainers = [...visualContainers, agentContainer];

    const emptyStateContainer = document.getElementById('empty-state-container');
    const emptySetDataBtn = document.getElementById('empty-set-data-btn');
    const emptyUploadBtn = document.getElementById('empty-upload-btn');
    const emptyClipboardBtn = document.getElementById('empty-clipboard-btn');
    const emptyDemoBtn = document.getElementById('empty-demo-btn');

    const lineupRoot = document.getElementById('lineup-root');
    const autoExploreStatusPill = document.getElementById('auto-explore-status-pill');
    const pinViewToCanvasBtn = document.getElementById('pin-view-to-canvas-btn');
    const backToCanvasBtn = document.getElementById('back-to-canvas-btn');

    // Top Controls & Categorized Dropdowns
    const fileInput = document.getElementById('csv-file-input');
    const dataDropdownBtn = document.getElementById('data-dropdown-btn');
    const dataDropdownMenu = document.getElementById('data-dropdown-menu');
    const dataActiveDatasetText = document.getElementById('data-active-dataset-text');
    const workspaceDropdownBtn = document.getElementById('workspace-dropdown-btn') || document.getElementById('session-dropdown-btn');
    const workspaceDropdownMenu = document.getElementById('workspace-dropdown-menu') || document.getElementById('session-dropdown-menu');
    const workspaceMenuModelBtn = document.getElementById('workspace-menu-model-btn');
    const workspaceMenuSkillsBtn = document.getElementById('workspace-menu-skills-btn');
    const workspaceMenuTutorialBtn = document.getElementById('workspace-menu-tutorial-btn');
    const workspaceMenuDocsBtn = document.getElementById('workspace-menu-docs-btn');

    const setDataButton = document.getElementById('set-data-btn');
    const uploadButton = document.getElementById('upload-btn');
    const clipboardButton = document.getElementById('clipboard-btn');
    const dummyDataButton = document.getElementById('dummy-data-btn');
    const resetButton = document.getElementById('reset-btn');
    const exportSessionBtn = document.getElementById('export-session-btn');
    const exportReportBtn = document.getElementById('export-report-btn');
    const copilotFloatingToggle = document.getElementById('copilot-floating-toggle');
    const copilotFloatingHud = document.getElementById('copilot-floating-hud');
    const loadSessionBtn = document.getElementById('load-session-btn');
    const emptyLoadSessionBtn = document.getElementById('empty-load-session-btn');
    const settingsExportSessionBtn = document.getElementById('settings-export-session-btn');

    // Dataset name tracking (surfaced in Data dropdown "Active Dataset")
    let currentDatasetName = null;

    const updateDatasetIndicator = (name, rowCount = 0) => {
        currentDatasetName = name;
        window.currentDatasetName = name;
        // Header chip removed by design: dataset identity lives in the
        // Data dropdown ("Active Dataset") only, keeping the header quiet.
        if (dataActiveDatasetText) {
            if (name) {
                dataActiveDatasetText.textContent = `${name} (${rowCount ? rowCount.toLocaleString() : '0'} rows)`;
            } else {
                dataActiveDatasetText.textContent = 'No dataset loaded';
            }
        }
    };

    // Session Modal Controls
    const sessionModal = document.getElementById('session-modal');
    const sessionFileDropzone = document.getElementById('session-file-dropzone');
    const sessionFileInput = document.getElementById('session-file-input');
    const sessionFileInfo = document.getElementById('session-file-info');
    const sessionDatasetStep = document.getElementById('session-dataset-step');
    const sessionDatasetStatus = document.getElementById('session-dataset-status');
    const sessionDatasetUploadPrompt = document.getElementById('session-dataset-upload-prompt');
    const sessionDataDropzone = document.getElementById('session-data-dropzone');
    const sessionDataInput = document.getElementById('session-data-input');
    const cancelSessionBtn = document.getElementById('cancel-session-btn');
    const applySessionBtn = document.getElementById('apply-session-btn');

    // Load Data Modal Controls
    const setDataModal = document.getElementById('set-data-modal');
    const closeSetDataModalBtn = document.getElementById('close-set-data-modal-btn');
    const cancelSetDataBtn = document.getElementById('cancel-set-data-btn');
    const setDataTabUpload = document.getElementById('set-data-tab-upload');
    const setDataTabPaste = document.getElementById('set-data-tab-paste');
    const setDataPaneUpload = document.getElementById('set-data-pane-upload');
    const setDataPanePaste = document.getElementById('set-data-pane-paste');
    const setDataDropzone = document.getElementById('set-data-dropzone');
    const setDataPasteTextarea = document.getElementById('set-data-paste-textarea');
    const setDataClipboardBtn = document.getElementById('set-data-clipboard-btn');
    const confirmSetDataPasteBtn = document.getElementById('confirm-set-data-paste-btn');

    // Import Configuration Modal
    const importModal = document.getElementById('import-modal');
    const modalBody = document.getElementById('modal-body');
    const confirmImportBtn = document.getElementById('confirm-import-btn');
    const cancelImportBtn = document.getElementById('cancel-import-btn');

    // Reset Dataset Confirmation Modal
    const resetConfirmModal = document.getElementById('reset-confirm-modal');
    const confirmResetBtn = document.getElementById('confirm-reset-btn');
    const cancelResetConfirmBtn = document.getElementById('cancel-reset-confirm-btn');
    const closeResetConfirmModalBtn = document.getElementById('close-reset-confirm-modal-btn');

    // Global Data State
    let currentData = [];
    window.currentData = currentData;
    let lineupInstance = null;
    let pendingFile = null;

    const getData = () => currentData;
    const getDatasetName = () => currentDatasetName;

    // Instantiate Sub-Managers
    const lineupMgr = new LineUpManager({
        getData
    });

    const mermaidMgr = new MermaidManager({
        getData,
        getDatasetName,
        onApplyToChat: ({ code, sourceChartId }) => {
            toggleAgent(true);
            if (sourceChartId) {
                const updated = agentMgr.updateChart(sourceChartId, code);
                if (!updated) agentMgr.appendUserChartMessage('mermaid', code);
            } else {
                agentMgr.appendUserChartMessage('mermaid', code);
            }
        }
    });

    const sankeyMgr = new SankeyManager({
        getData,
        getDatasetName
    });

    const vegaMgr = new VegaManager({
        getData,
        getDatasetName,
        onApplyToChat: ({ spec, sourceChartId }) => {
            toggleAgent(true);
            if (sourceChartId) {
                const updated = agentMgr.updateChart(sourceChartId, spec);
                if (!updated) agentMgr.appendUserChartMessage('vega', spec);
            } else {
                agentMgr.appendUserChartMessage('vega', spec);
            }
        }
    });

    const sanddanceMgr = new SandDanceManager({
        getData
    });

    const graphicWalkerMgr = new GraphicWalkerManager({
        getData
    });

    const agentMgr = new AgentManager({
        getData,
        getDatasetName,
        onOpenMermaid: (code, chartId) => {
            mermaidMgr.loadDiagram(code, chartId);
            showMermaid();
        },
        onOpenVega: (spec, chartId) => {
            vegaMgr.loadSpec(spec, chartId);
            showVega();
        }
    });

    const getLiveColumns = () => {
        if (!currentData || currentData.length === 0) return [];
        return Object.keys(currentData[0]).filter(c => !isInternalColumn(c));
    };

    let workspaceToastTimeout = null;
    function showWorkspaceToast(message, actionOrVariant = null) {
        if (typeof document === 'undefined') return;
        let toast = document.getElementById('canvas-toast-msg');
        if (!toast) {
            toast = document.createElement('div');
            toast.id = 'canvas-toast-msg';
            toast.className = 'canvas-toast';
            document.body.appendChild(toast);
        }
        toast.replaceChildren();
        toast.classList.remove('toast-warning', 'toast-error');
        const icon = document.createElement('i');
        if (actionOrVariant === 'warning') {
            icon.className = 'fa-solid fa-triangle-exclamation';
            toast.classList.add('toast-warning');
        } else if (actionOrVariant === 'error') {
            icon.className = 'fa-solid fa-circle-exclamation';
            toast.classList.add('toast-error');
        } else {
            icon.className = 'fa-solid fa-thumbtack';
        }
        icon.setAttribute('aria-hidden', 'true');
        const label = document.createElement('span');
        label.textContent = message;
        toast.append(icon, label);

        const hasAction = actionOrVariant && typeof actionOrVariant === 'object'
            && actionOrVariant.label && typeof actionOrVariant.onClick === 'function';
        if (hasAction) {
            toast.classList.add('has-action');
            const actionBtn = document.createElement('button');
            actionBtn.type = 'button';
            actionBtn.className = 'canvas-toast-action';
            actionBtn.textContent = actionOrVariant.label;
            actionBtn.addEventListener('click', () => {
                toast.classList.remove('visible');
                actionOrVariant.onClick();
            });
            toast.appendChild(actionBtn);
        } else {
            toast.classList.remove('has-action');
        }

        toast.classList.add('visible');
        clearTimeout(workspaceToastTimeout);
        workspaceToastTimeout = setTimeout(() => {
            toast.classList.remove('visible');
        }, hasAction ? 4500 : 2800);
    }

    function showBackToCanvasPill() {
        if (backToCanvasBtn) backToCanvasBtn.classList.remove('hidden');
    }

    function hideBackToCanvasPill() {
        if (backToCanvasBtn) backToCanvasBtn.classList.add('hidden');
    }

    function openViewLinkCard(card) {
        return hydrateViewLink(card, {
            liveColumns: getLiveColumns(),
            datasetSchema: (() => {
                const cols = getLiveColumns();
                const sample = currentData?.[0] || {};
                return cols.map(name => ({ name, type: detectType(sample[name]) }));
            })(),
            switchToView: activateViewByName,
            lineupMgr,
            restoreLineup: restoreLineupWithDump,
            explorerMgr: graphicWalkerMgr,
            showToast: (msg, actionOrVariant) => showWorkspaceToast(msg, actionOrVariant),
            onHydrated: (hydratedArg) => {
                const view = typeof hydratedArg === 'string'
                    ? hydratedArg
                    : (hydratedArg?.payload?.targetView || card?.payload?.targetView);
                if (view === 'table' || view === 'lineup' || view === 'explorer' || view === 'graphic-walker' || view === 'graphicwalker') {
                    showBackToCanvasPill();
                }
            }
        });
    }

    const settingsMgr = new SettingsManager({
        onSettingsSaved: () => {
            agentMgr.checkAvailability();
            autoExploreCtrl.refreshStrip();
        }
    });

    const canvasMgr = new CanvasManager({
        container: canvasContainer,
        onOpenVega: (spec, chartId) => {
            vegaMgr.loadSpec(spec, chartId);
            showVega();
        },
        onOpenMermaid: (code, chartId) => {
            mermaidMgr.loadDiagram(code, chartId);
            showMermaid();
        },
        onOpenSankey: (payload) => {
            if (payload?.state) {
                sankeyMgr.importState(payload.state);
            } else if (payload?.text && sankeyMgr.textEditor) {
                sankeyMgr.textEditor.value = payload.text;
                sankeyMgr.renderChart();
            }
            showSankey();
        },
        onOpenViewLink: openViewLinkCard
    });

    const autoExploreCtrl = new AutoExploreController({
        stripEl: null,
        statusPillEl: autoExploreStatusPill,
        getData,
        getSchema: () => {
            const cols = getLiveColumns();
            const sample = currentData?.[0] || {};
            return cols.map(name => ({ name, type: detectType(sample[name]) }));
        },
        getCanvasManager: () => canvasMgr,
        getAgentConfig: () => ({
            hasKey: typeof agentMgr.hasBrowserApiKey === 'function'
                ? agentMgr.hasBrowserApiKey()
                : Boolean((localStorage.getItem('ai_api_key') || '').trim()),
            apiKey: localStorage.getItem('ai_api_key') || '',
            baseUrl: localStorage.getItem('ai_base_url') || '',
            model: localStorage.getItem('ai_model') || '',
            apiVersion: localStorage.getItem('ai_api_version') || '',
            duckdbEngine: window.duckdbEngine || duckdbEngine
        }),
        switchToView: activateViewByName,
        openSettingsModal: () => {
            settingsMgr.loadSavedSettings();
            if (settingsMgr.settingsModal) settingsMgr.settingsModal.classList.remove('hidden');
        },
        showToast: (msg, action) => showWorkspaceToast(msg, action),
        onOpenViewLink: openViewLinkCard
    });
    agentMgr.onStartAutoExplore = (focusPrompt = '') => {
        if (typeof agentMgr.hasBrowserApiKey === 'function' && !agentMgr.hasBrowserApiKey()) {
            showWorkspaceToast('Configure an API key in Settings to use Draft Story', {
                label: 'Configure key',
                onClick: () => {
                    settingsMgr.loadSavedSettings();
                    if (settingsMgr.settingsModal) settingsMgr.settingsModal.classList.remove('hidden');
                }
            });
            return;
        }
        autoExploreCtrl.startRun(focusPrompt);
    };
    const tutorialOverlay = new TutorialOverlay();
    // Initialize modules
    lineupMgr.init();
    mermaidMgr.init();
    sankeyMgr.init();
    vegaMgr.init();
    sanddanceMgr.init();
    graphicWalkerMgr.init();
    agentMgr.init();
    const dataViewMgr = new DataViewManager({
        onCountColumnRefs: (colName) => countViewLinksReferencingColumn(canvasMgr, colName),
        onColumnsRenamed: (renames) => {
            if (!Array.isArray(renames) || renames.length === 0) return;
            let updated = 0;
            for (const { oldName, newName } of renames) {
                updated += rewriteViewLinkColumn(canvasMgr, oldName, newName);
            }
            if (updated > 0) {
                canvasMgr.refreshViewLinkBadges?.(getLiveColumns(), validateViewLink);
            }
        }
    });
    dataViewMgr.init();
    settingsMgr.init().then(() => {
        agentMgr.checkAvailability();
    });
    tutorialOverlay.maybeStartForFirstVisit();

    // Central Dataset Single Source of Truth Store
    window.datasetStore = {
        async applyColumnMutation(columnName, sqlExpr) {
            if (!duckdbEngine || !duckdbEngine.isReady()) {
                throw new Error('DuckDB engine is not initialized or ready.');
            }
            await duckdbEngine.addColumnExpression(columnName, sqlExpr);
            const table = await duckdbEngine.query(`SELECT * FROM ${duckdbEngine.tableName};`);
            const updatedRecords = tableToObjects(table);
            currentData = updatedRecords;
            window.currentData = updatedRecords;
            window.globalData = updatedRecords;

            const schema = await duckdbEngine.getSchema();
            const newColumns = schema.map(c => c.name);
            const totalRows = updatedRecords.length;

            const eventDetail = { columnName, newColumns, totalRows };
            window.dispatchEvent(new CustomEvent('dataset:schema-updated', { detail: eventDetail }));
            return eventDetail;
        },
        getSnapshot() {
            return window.globalData || window.currentData || currentData || [];
        },
        subscribe(eventName, callback) {
            window.addEventListener(eventName, callback);
            return () => window.removeEventListener(eventName, callback);
        }
    };

    window.addEventListener('dataset:schema-updated', () => {
        const data = window.datasetStore.getSnapshot();
        currentData = data;
        if (lineupMgr) {
            lineupMgr.render(data);
            lineupInstance = lineupMgr.getInstance();
        }
        if (graphicWalkerMgr && graphicWalkerMgr.hasRenderedData) {
            graphicWalkerMgr.render(data);
        }
        if (sanddanceMgr && typeof sanddanceMgr.updateOptions === 'function') {
            sanddanceMgr.updateOptions();
        }
        if (sankeyMgr && typeof sankeyMgr.updateColumnOptions === 'function') {
            sankeyMgr.updateColumnOptions();
        }
        if (mermaidMgr && typeof mermaidMgr.updateColumnOptions === 'function') {
            mermaidMgr.updateColumnOptions();
        }
        if (vegaMgr && typeof vegaMgr.updateColumnOptions === 'function') {
            vegaMgr.updateColumnOptions();
        }
        if (agentMgr && typeof agentMgr.renderPreviewTable === 'function') {
            agentMgr.renderPreviewTable(data.slice(0, 5));
        }
        canvasMgr.refreshViewLinkBadges?.(getLiveColumns(), validateViewLink);
        updateDatasetIndicator(currentDatasetName, data.length);
    });

    // Workbench Copilot: In-Browser Cohort Driver, BYOC Jupyter Bridge, & Analytical Report Exporter
    const cohortDriver = new CohortDriverEngine(duckdbEngine);
    const jupyterBridge = new JupyterBridge(duckdbEngine);
    const reportExporter = new ReportExporter(duckdbEngine, {
        getCanvasItems: () => (canvasMgr && typeof canvasMgr.exportState === 'function' ? (canvasMgr.exportState()?.cards || []) : [])
    });

    if (copilotFloatingToggle && copilotFloatingHud) {
        copilotFloatingToggle.addEventListener('click', () => {
            copilotFloatingHud.classList.toggle('hidden');
        });
    }

    if (exportReportBtn) {
        exportReportBtn.addEventListener('click', async () => {
            try {
                await reportExporter.downloadReport({
                    datasetName: currentDatasetName
                });
            } catch (err) {
                console.error('Failed to export analytical report:', err);
                alert(`Failed to export report: ${err.message}`);
            }
        });
    }

    // Wire SandDance selection events to CohortDriver HUD
    window.addEventListener('sanddance:selection', async (e) => {
        const records = e.detail?.selectedRecords || [];
        const count = e.detail?.count || records.length;
        if (!count || records.length === 0) {
            if (copilotFloatingHud) copilotFloatingHud.classList.add('hidden');
            if (copilotFloatingToggle) copilotFloatingToggle.classList.add('hidden');
            return;
        }

        if (copilotFloatingToggle) copilotFloatingToggle.classList.remove('hidden');

        // Extract row identifiers or indices
        const selectedRowIds = records.map((r, idx) => {
            if (r.row_id !== undefined) return r.row_id;
            if (r._unit_id !== undefined) return r._unit_id;
            if (r.id !== undefined) return r.id;
            if (r.GL_ORDINAL !== undefined) return r.GL_ORDINAL;
            return idx;
        });

        try {
            const drivers = await cohortDriver.analyzeCohort({ selectedRowIds });
            const card = cohortDriver.renderCard(drivers, {
                onBranch: async (topDrivers) => {
                    const cohortName = `v_cohort_${Date.now()}`;
                    const whereClause = `rowid IN (${selectedRowIds.join(',')})`;
                    await duckdbEngine.createCohortView(cohortName, duckdbEngine.activeViewName || 'dataset', whereClause);
                    await duckdbEngine.switchActiveView(cohortName);
                    alert(`Branched active analysis to virtual cohort view: ${cohortName}`);
                },
                onFilter: (topDrivers) => {
                    showLineup();
                },
                onPin: (topDrivers) => {
                    const summary = topDrivers.map(d => d.summaryText).join('\n');
                    window.dispatchEvent(new CustomEvent('canvas:pin', {
                        detail: {
                            type: 'markdown',
                            title: `Cohort Drivers (${records.length} items)`,
                            payload: {
                                text: `### Top Statistical Drivers\n\n${summary}`
                            }
                        }
                    }));
                }
            });

            if (copilotFloatingHud) {
                copilotFloatingHud.innerHTML = '';
                copilotFloatingHud.appendChild(card);
                copilotFloatingHud.classList.remove('hidden');
            }
        } catch (err) {
            console.error('[CohortDriver] Statistical contrast evaluation failed:', err);
        }
    });

    // Central Dataset Single Source of Truth Store
    window.datasetStore = {
        async applyColumnMutation(columnName, sqlExpr) {
            if (!duckdbEngine || !duckdbEngine.isReady()) {
                throw new Error('DuckDB engine is not initialized or ready.');
            }
            await duckdbEngine.addColumnExpression(columnName, sqlExpr);
            const table = await duckdbEngine.query(`SELECT * FROM ${duckdbEngine.tableName};`);
            const updatedRecords = tableToObjects(table);
            currentData = updatedRecords;
            window.currentData = updatedRecords;
            window.globalData = updatedRecords;

            const schema = await duckdbEngine.getSchema();
            const newColumns = schema.map(c => c.name);
            const totalRows = updatedRecords.length;

            const eventDetail = { columnName, newColumns, totalRows };
            window.dispatchEvent(new CustomEvent('dataset:schema-updated', { detail: eventDetail }));
            return eventDetail;
        },
        getSnapshot() {
            return window.globalData || window.currentData || currentData || [];
        },
        subscribe(eventName, callback) {
            window.addEventListener(eventName, callback);
            return () => window.removeEventListener(eventName, callback);
        }
    };

    window.addEventListener('dataset:schema-updated', () => {
        const data = window.datasetStore.getSnapshot();
        if (lineupMgr) {
            lineupMgr.render(data);
            lineupInstance = lineupMgr.getInstance();
        }
        if (graphicWalkerMgr && graphicWalkerMgr.hasRenderedData) {
            graphicWalkerMgr.render(data);
        }
        if (sanddanceMgr && typeof sanddanceMgr.updateOptions === 'function') {
            sanddanceMgr.updateOptions();
        }
        if (sankeyMgr && typeof sankeyMgr.updateColumnOptions === 'function') {
            sankeyMgr.updateColumnOptions();
        }
        if (mermaidMgr && typeof mermaidMgr.updateColumnOptions === 'function') {
            mermaidMgr.updateColumnOptions();
        }
        if (vegaMgr && typeof vegaMgr.updateColumnOptions === 'function') {
            vegaMgr.updateColumnOptions();
        }
        if (agentMgr && typeof agentMgr.renderPreviewTable === 'function') {
            agentMgr.renderPreviewTable(data.slice(0, 5));
        }
        canvasMgr.refreshViewLinkBadges?.(getLiveColumns(), validateViewLink);
        updateDatasetIndicator(currentDatasetName, data.length);
    });

    // Loading State Toggle
    const toggleLoading = (show) => {
        const buttons = [uploadButton, dummyDataButton, resetButton];
        buttons.forEach(btn => {
            if (btn) btn.disabled = show;
        });
    };

    // Plots Split Hub metadata
    const plotsConfig = {
        vega: { label: 'Charts', icon: 'fa-chart-simple', elem: plotsItemVega },
        sankey: { label: 'Sankey', icon: 'fa-diagram-project', elem: plotsItemSankey },
        mermaid: { label: 'Mermaid', icon: 'fa-code-fork', elem: plotsItemMermaid },
        sanddance: { label: 'Particles', icon: 'fa-braille', elem: plotsItemSanddance }
    };
    let activePlotType = 'vega';

    function updatePlotsHubState(plotType, isPlotsActive) {
        if (plotType && plotsConfig[plotType]) {
            activePlotType = plotType;
            if (plotsPrimaryLabel) plotsPrimaryLabel.textContent = plotsConfig[plotType].label;
            if (plotsPrimaryIcon) plotsPrimaryIcon.className = `fa-solid ${plotsConfig[plotType].icon}`;
            [plotsItemVega, plotsItemSankey, plotsItemMermaid, plotsItemSanddance].forEach(item => {
                if (item) item.classList.toggle('active', item.getAttribute('data-view') === plotType);
            });
        }
        if (plotsSplitHub) {
            plotsSplitHub.classList.toggle('active-group', isPlotsActive);
        }
    }

    // --- View Switcher ---
    function showEmptyState() {
        if (emptyStateContainer) emptyStateContainer.classList.remove('hidden');
        if (welcomeReturnBtn) welcomeReturnBtn.classList.add('hidden');
        hideBackToCanvasPill();
        allContainers.forEach(c => c && c.classList.add('hidden'));

        allViewButtons.forEach(btn => {
            if (btn) {
                btn.classList.remove('active');
                btn.disabled = true;
            }
        });

        if (plotsSplitHub) {
            plotsSplitHub.classList.remove('open', 'active-group');
        }
        if (plotsPopoverMenu) {
            plotsPopoverMenu.classList.remove('show', 'fixed-popover');
            plotsPopoverMenu.style.left = '';
            plotsPopoverMenu.style.top = '';
        }
        if (plotsMenuToggleBtn) {
            plotsMenuToggleBtn.classList.remove('active');
            plotsMenuToggleBtn.setAttribute('aria-expanded', 'false');
        }

        if (resetButton) resetButton.disabled = true;
        if (exportSessionBtn) exportSessionBtn.disabled = true;
        if (exportReportBtn) exportReportBtn.disabled = true;
        if (copilotFloatingToggle) copilotFloatingToggle.classList.add('hidden');
        if (copilotFloatingHud) copilotFloatingHud.classList.add('hidden');
        if (settingsExportSessionBtn) settingsExportSessionBtn.disabled = true;
        dataViewMgr.disable();
        updateDatasetIndicator(null);

        if (sanddanceMgr.toolbar) sanddanceMgr.toolbar.classList.add('hidden');
        hideBackToCanvasPill();
        updateHeaderSidebarToggles();
    }

    function getActiveChartInfo() {
        if (vegaContainer && !vegaContainer.classList.contains('hidden')) {
            return { mgr: vegaMgr, left: vegaContainer.querySelector('.syntax-sidebar'), right: vegaContainer.querySelector('.controls-sidebar') };
        }
        if (sankeyContainer && !sankeyContainer.classList.contains('hidden')) {
            return { mgr: sankeyMgr, left: sankeyContainer.querySelector('.syntax-sidebar'), right: sankeyContainer.querySelector('.controls-sidebar') };
        }
        if (mermaidContainer && !mermaidContainer.classList.contains('hidden')) {
            return { mgr: mermaidMgr, left: mermaidContainer.querySelector('.syntax-sidebar'), right: mermaidContainer.querySelector('.controls-sidebar') };
        }
        return null;
    }

    function syncHeaderSidebarToggles() {
        if (!currentData || currentData.length === 0) {
            headerSpecToggleBtn?.classList.add('hidden');
            headerControlsToggleBtn?.classList.add('hidden');
            pinViewToCanvasBtn?.classList.add('hidden');
            return;
        }

        const canPinView = currentActiveView === 'lineup' || currentActiveView === 'graphic-walker' || currentActiveView === 'graphicwalker';
        pinViewToCanvasBtn?.classList.toggle('hidden', !canPinView);


        if (currentActiveView === 'sanddance') {
            headerSpecToggleBtn?.classList.add('hidden');
            headerControlsToggleBtn?.classList.remove('hidden');
            if (headerControlsLabel) headerControlsLabel.textContent = 'Controls';
            headerControlsToggleBtn?.setAttribute('title', 'Toggle Controls (⌘I)');
            const isOpen = sanddanceMgr.toolbar && !sanddanceMgr.toolbar.classList.contains('collapsed');
            headerControlsToggleBtn?.classList.toggle('active', !!isOpen);
            headerControlsToggleBtn?.setAttribute('aria-pressed', isOpen ? 'true' : 'false');
            return;
        }

        if (currentActiveView === 'vega' || currentActiveView === 'sankey' || currentActiveView === 'mermaid') {
            headerSpecToggleBtn?.classList.remove('hidden');
            headerControlsToggleBtn?.classList.remove('hidden');
            if (headerControlsLabel) headerControlsLabel.textContent = 'Controls';
            headerSpecToggleBtn?.setAttribute('title', 'Toggle Syntax / Code (⌘B)');
            headerControlsToggleBtn?.setAttribute('title', 'Toggle Controls (⌘I)');

            const info = getActiveChartInfo();
            const isLeftOpen = info?.left && !info.left.classList.contains('collapsed');
            const isRightOpen = info?.right && !info.right.classList.contains('collapsed');

            headerSpecToggleBtn?.classList.toggle('active', !!isLeftOpen);
            headerSpecToggleBtn?.setAttribute('aria-pressed', isLeftOpen ? 'true' : 'false');
            headerControlsToggleBtn?.classList.toggle('active', !!isRightOpen);
            headerControlsToggleBtn?.setAttribute('aria-pressed', isRightOpen ? 'true' : 'false');
            return;
        }

        // For graphic-walker or others
        headerSpecToggleBtn?.classList.add('hidden');
        headerControlsToggleBtn?.classList.add('hidden');
    }

    function updateHeaderSidebarToggles() {
        setTimeout(syncHeaderSidebarToggles, 20);
    }

    function setActiveView(targetContainer, targetButton) {
        if (emptyStateContainer) emptyStateContainer.classList.add('hidden');
        if (welcomeReturnBtn) welcomeReturnBtn.classList.add('hidden');
        if (window.location.pathname === '/welcome') {
            window.history.pushState({ view: 'workspace' }, '', '/');
        }
        if (targetContainer === canvasContainer) {
            hideBackToCanvasPill();
        }
        visualContainers.forEach(c => {
            if (c === targetContainer) {
                c.classList.remove('hidden');
            } else if (c) {
                c.classList.add('hidden');
            }
        });

        const isPlotsTarget = (targetButton === plotsPrimaryBtn);
        visualViewButtons.forEach(btn => {
            if (btn === targetButton) {
                btn.classList.add('active');
            } else if (btn) {
                btn.classList.remove('active');
            }
        });

        updatePlotsHubState(null, isPlotsTarget);
        updateHeaderSidebarToggles();

        // Free SVG DOM memory when leaving Sankey view
        if (targetContainer !== sankeyContainer && sankeyMgr) {
            sankeyMgr.teardown();
        }
        window.dispatchEvent(new Event('resize'));
    }

    let currentActiveView = 'lineup';
    let lastWorkspaceView = 'lineup';

    function openWelcomeView({ pushHistory = true } = {}) {
        if (emptyStateContainer) emptyStateContainer.classList.remove('hidden');
        visualContainers.forEach(c => c && c.classList.add('hidden'));
        if (sanddanceMgr.toolbar) sanddanceMgr.toolbar.classList.add('hidden');
        hideBackToCanvasPill();

        visualViewButtons.forEach(btn => btn && btn.classList.remove('active'));
        if (plotsSplitHub) plotsSplitHub.classList.remove('active-group');
        headerSpecToggleBtn?.classList.add('hidden');
        headerControlsToggleBtn?.classList.add('hidden');

        if (welcomeReturnBtn) {
            welcomeReturnBtn.classList.toggle('hidden', !(currentData && currentData.length > 0));
        }
        if (pushHistory && window.location.pathname !== '/welcome') {
            window.history.pushState({ view: 'welcome' }, '', '/welcome');
        }
    }

    function leaveWelcomeView({ pushHistory = true, targetView = null } = {}) {
        if (pushHistory && window.location.pathname === '/welcome') {
            window.history.pushState({ view: 'workspace' }, '', '/');
        }
        if (currentData && currentData.length > 0) {
            if (welcomeReturnBtn) welcomeReturnBtn.classList.add('hidden');
            activateViewByName(targetView || lastWorkspaceView || 'lineup');
        } else {
            showEmptyState();
        }
    }

    function showLineup() {
        if (!currentData || currentData.length === 0) return;
        currentActiveView = 'lineup';
        lastWorkspaceView = 'lineup';
        setActiveView(lineupContainer, showLineupBtn);
        if (sanddanceMgr.toolbar) sanddanceMgr.toolbar.classList.add('hidden');
        lineupMgr.update();
        lineupMgr.adjustColumnWidths();
    }

    function showGraphicWalker() {
        if (!currentData || currentData.length === 0) return;
        currentActiveView = 'graphic-walker';
        lastWorkspaceView = 'graphic-walker';
        setActiveView(graphicwalkerContainer, showGraphicwalkerBtn);
        if (sanddanceMgr.toolbar) sanddanceMgr.toolbar.classList.add('hidden');
        setTimeout(() => {
            graphicWalkerMgr.render(currentData);
        }, 60);
    }

    function showSanddance() {
        if (!currentData || currentData.length === 0) return;
        currentActiveView = 'sanddance';
        lastWorkspaceView = 'sanddance';
        updatePlotsHubState('sanddance', true);
        setActiveView(sanddanceContainer, plotsPrimaryBtn);
        if (sanddanceMgr.toolbar) sanddanceMgr.toolbar.classList.remove('hidden');
        requestAnimationFrame(() => {
            sanddanceMgr.render();
            setTimeout(() => {
                sanddanceMgr.resize();
            }, 80);
        });
    }

    function showMermaid() {
        if (!currentData || currentData.length === 0) return;
        currentActiveView = 'mermaid';
        lastWorkspaceView = 'mermaid';
        updatePlotsHubState('mermaid', true);
        setActiveView(mermaidContainer, plotsPrimaryBtn);
        if (sanddanceMgr.toolbar) sanddanceMgr.toolbar.classList.add('hidden');
        setTimeout(() => {
            mermaidMgr.updateColumnOptions();
            mermaidMgr.updateUIControls();
            mermaidMgr.renderChart();
        }, 100);
    }

    function showSankey() {
        if (!currentData || currentData.length === 0) return;
        currentActiveView = 'sankey';
        lastWorkspaceView = 'sankey';
        updatePlotsHubState('sankey', true);
        setActiveView(sankeyContainer, plotsPrimaryBtn);
        if (sanddanceMgr.toolbar) sanddanceMgr.toolbar.classList.add('hidden');
        setTimeout(() => {
            sankeyMgr.renderChart();
        }, 100);
    }

    function showVega() {
        if (!currentData || currentData.length === 0) return;
        currentActiveView = 'vega';
        lastWorkspaceView = 'vega';
        updatePlotsHubState('vega', true);
        setActiveView(vegaContainer, plotsPrimaryBtn);
        if (sanddanceMgr.toolbar) sanddanceMgr.toolbar.classList.add('hidden');
        setTimeout(() => {
            vegaMgr.initCollapseState();
            vegaMgr.updateColumnOptions();
            vegaMgr.refreshEditor();
            if (!vegaMgr.getSpecText()?.trim()) {
                vegaMgr.loadSensibleDefaults();
            } else {
                vegaMgr.renderChart();
            }
        }, 100);
    }

    function toggleAgent(forceState) {
        if (!agentContainer) return;
        const willOpen = (typeof forceState === 'boolean') ? forceState : agentContainer.classList.contains('hidden');
        if (willOpen) {
            agentContainer.classList.remove('hidden');
            if (copilotDragHandle) copilotDragHandle.classList.remove('hidden');
            if (showAgentBtn) showAgentBtn.classList.add('active');
            if (agentMgr && typeof agentMgr.checkStatusLazy === 'function') {
                agentMgr.checkStatusLazy();
            }
            setTimeout(() => { if (agentMgr && agentMgr.chatInput) agentMgr.chatInput.focus(); }, 60);
        } else {
            agentContainer.classList.add('hidden');
            if (copilotDragHandle) copilotDragHandle.classList.add('hidden');
            if (showAgentBtn) showAgentBtn.classList.remove('active');
        }
        window.dispatchEvent(new Event('resize'));
    }

    function showAgent() {
        if (!currentData || currentData.length === 0) return;
        toggleAgent(true);
    }

    function showCanvas() {
        if (!currentData || currentData.length === 0) return;
        currentActiveView = 'canvas';
        lastWorkspaceView = 'canvas';
        setActiveView(canvasContainer, showCanvasBtn);
        if (sanddanceMgr.toolbar) sanddanceMgr.toolbar.classList.add('hidden');
    }

    function activateViewByName(viewName) {
        switch (viewName) {
            case 'graphic-walker':
            case 'graphicwalker':
                showGraphicWalker();
                break;
            case 'sanddance':
                showSanddance();
                break;
            case 'mermaid':
                showMermaid();
                break;
            case 'sankey':
                showSankey();
                break;
            case 'vega':
            case 'vega-lite':
            case 'vega-online':
                showVega();
                break;
            case 'canvas':
                showCanvas();
                break;
            case 'agent':
                showAgent();
                break;
            case 'lineup':
            default:
                showLineup();
                break;
        }
    }

    function restoreLineupWithDump(dump) {
        if (!window.LineUpJS || !lineupRoot || !currentData || currentData.length === 0) return;
        lineupMgr.restore(dump, currentData);
        lineupInstance = lineupMgr.getInstance();
    }

    // Brand / Welcome route navigation
    if (headerBrandBtn) {
        headerBrandBtn.addEventListener('click', () => {
            openWelcomeView({ pushHistory: true });
        });
    }
    if (welcomeReturnBtn) {
        welcomeReturnBtn.addEventListener('click', () => {
            leaveWelcomeView({ pushHistory: true });
        });
    }
    window.addEventListener('popstate', () => {
        if (window.location.pathname === '/welcome') {
            openWelcomeView({ pushHistory: false });
        } else if (currentData && currentData.length > 0) {
            leaveWelcomeView({ pushHistory: false });
        } else {
            showEmptyState();
        }
    });

    // View switcher button clicks
    if (showLineupBtn) showLineupBtn.addEventListener('click', () => { if (currentData && currentData.length > 0) showLineup(); });
    if (showGraphicwalkerBtn) showGraphicwalkerBtn.addEventListener('click', () => { if (currentData && currentData.length > 0) showGraphicWalker(); });
    if (showCanvasBtn) showCanvasBtn.addEventListener('click', () => { if (currentData && currentData.length > 0) showCanvas(); });
    if (plotsPrimaryBtn) {
        plotsPrimaryBtn.addEventListener('click', () => {
            if (!currentData || currentData.length === 0) return;
            if (activePlotType === 'sankey') {
                showSankey();
            } else if (activePlotType === 'mermaid') {
                showMermaid();
            } else if (activePlotType === 'sanddance') {
                showSanddance();
            } else {
                showVega();
            }
        });
    }
    if (plotsItemVega) {
        plotsItemVega.addEventListener('click', (e) => {
            e.stopPropagation();
            if (currentData && currentData.length > 0) showVega();
            closeAllDropdowns();
        });
    }
    if (plotsItemSankey) {
        plotsItemSankey.addEventListener('click', (e) => {
            e.stopPropagation();
            if (currentData && currentData.length > 0) showSankey();
            closeAllDropdowns();
        });
    }
    if (plotsItemMermaid) {
        plotsItemMermaid.addEventListener('click', (e) => {
            e.stopPropagation();
            if (currentData && currentData.length > 0) showMermaid();
            closeAllDropdowns();
        });
    }
    if (plotsItemSanddance) {
        plotsItemSanddance.addEventListener('click', (e) => {
            e.stopPropagation();
            if (currentData && currentData.length > 0) showSanddance();
            closeAllDropdowns();
        });
    }
    if (showAgentBtn) {
        showAgentBtn.addEventListener('click', () => {
            if (currentData && currentData.length > 0) {
                toggleAgent();
            }
        });
    }

    // Header Sidebar Toggles
    if (headerSpecToggleBtn) {
        headerSpecToggleBtn.addEventListener('click', () => {
            const info = getActiveChartInfo();
            if (!info || !info.left) return;
            const isCollapsed = info.left.classList.contains('collapsed');
            info.mgr?.setSidebarCollapsed(!isCollapsed);
            syncHeaderSidebarToggles();
        });
    }

    if (headerControlsToggleBtn) {
        headerControlsToggleBtn.addEventListener('click', () => {
            if (currentActiveView === 'sanddance') {
                const isCollapsed = sanddanceMgr.toolbar?.classList.contains('collapsed');
                sanddanceMgr.setToolbarCollapsed(!isCollapsed);
            } else {
                const info = getActiveChartInfo();
                if (!info || !info.right) return;
                const isCollapsed = info.right.classList.contains('collapsed');
                info.mgr?.setControlsCollapsed(!isCollapsed);
            }
            syncHeaderSidebarToggles();
        });
    }

    window.addEventListener('sidebar-collapsed-change', () => {
        syncHeaderSidebarToggles();
    });

    window.addEventListener('keydown', (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
            if (headerSpecToggleBtn && !headerSpecToggleBtn.classList.contains('hidden')) {
                e.preventDefault();
                headerSpecToggleBtn.click();
            }
        } else if ((e.metaKey || e.ctrlKey) && (e.altKey || e.key.toLowerCase() === 'i')) {
            if (headerControlsToggleBtn && !headerControlsToggleBtn.classList.contains('hidden')) {
                e.preventDefault();
                headerControlsToggleBtn.click();
            }
        }
    });


    // Draggable Split-Pane Resizer for Agent
    if (copilotDragHandle && agentContainer) {
        const savedWidth = localStorage.getItem('copilot_width');
        if (savedWidth) {
            const w = parseInt(savedWidth, 10);
            if (w >= 300 && w <= Math.floor(window.innerWidth * 0.75)) {
                agentContainer.style.width = `${w}px`;
                agentContainer.style.flex = `0 0 ${w}px`;
            }
        }

        let isDragging = false;
        let startX = 0;
        let startWidth = 0;

        const onMouseMove = (e) => {
            if (!isDragging) return;
            const deltaX = startX - e.clientX;
            const targetWidth = startWidth + deltaX;
            const minWidth = 300;
            const maxWidth = Math.floor(window.innerWidth * 0.75);
            const clamped = Math.max(minWidth, Math.min(targetWidth, maxWidth));
            agentContainer.style.width = `${clamped}px`;
            agentContainer.style.flex = `0 0 ${clamped}px`;
            window.dispatchEvent(new Event('resize'));
        };

        const onMouseUp = () => {
            if (!isDragging) return;
            isDragging = false;
            copilotDragHandle.classList.remove('dragging');
            document.body.style.cursor = '';
            document.body.style.userSelect = '';
            window.removeEventListener('mousemove', onMouseMove);
            window.removeEventListener('mouseup', onMouseUp);
            localStorage.setItem('copilot_width', parseInt(agentContainer.style.width, 10));
            window.dispatchEvent(new Event('resize'));
        };

        copilotDragHandle.addEventListener('mousedown', (e) => {
            e.preventDefault();
            isDragging = true;
            startX = e.clientX;
            startWidth = agentContainer.getBoundingClientRect().width;
            copilotDragHandle.classList.add('dragging');
            document.body.style.cursor = 'col-resize';
            document.body.style.userSelect = 'none';
            window.addEventListener('mousemove', onMouseMove);
            window.addEventListener('mouseup', onMouseUp);
        });
    }

    // --- CSV Import Modal & Parsing ---
    const openImportModal = (file) => {
        pendingFile = file;
        Papa.parse(file, {
            header: true,
            preview: 5,
            skipEmptyLines: true,
            complete: (results) => {
                const columns = results.meta.fields || [];
                const sampleRow = results.data[0] || {};

                let html = `
                  <div class="import-config-section">
                      <div class="config-row">
                          <label for="csv-delimiter">Delimiter</label>
                          <select id="csv-delimiter" class="control-select">
                              <option value="">Auto-Detect</option>
                              <option value=",">Comma (,)</option>
                              <option value=";">Semicolon (;)</option>
                              <option value="\t">Tab</option>
                          </select>
                      </div>
                      <div class="config-row">
                          <label for="csv-decimal">Decimal Separator</label>
                          <select id="csv-decimal" class="control-select">
                              <option value="auto">Auto-Detect</option>
                              <option value=".">Dot (.)</option>
                              <option value=",">Comma (,)</option>
                          </select>
                      </div>
                  </div>
                  <div class="column-toolbar">
                      <h3 class="column-toolbar-title">Columns &amp; Types</h3>
                      <div class="column-toolbar-actions">
                          <button type="button" id="select-all-cols-btn" class="btn-pill">Select All</button>
                          <button type="button" id="deselect-all-cols-btn" class="btn-pill">Deselect All</button>
                      </div>
                  </div>
                  <div class="columns-list">
              `;

                columns.forEach((col, idx) => {
                    const detected = detectType(sampleRow[col]);
                    const checkId = `col-check-${idx}`;
                    const sampleVal = sampleRow[col] !== undefined && sampleRow[col] !== '' ? String(sampleRow[col]) : 'empty';
                    html += `
                      <div class="column-config" data-column="${col}">
                          <input type="checkbox" id="${checkId}" class="col-select-check" data-column="${col}" checked title="Include this column">
                          <label for="${checkId}" class="column-config-label" title="${col}">
                              <span class="column-name">${col}</span>
                              <span class="column-sample">(${sampleVal})</span>
                          </label>
                          <select class="column-type-select control-select" data-column="${col}">
                              <option value="String" ${detected === 'String' ? 'selected' : ''}>String</option>
                              <option value="Number" ${detected === 'Number' ? 'selected' : ''}>Number</option>
                              <option value="Date" ${detected === 'Date' ? 'selected' : ''}>Date</option>
                              <option value="DateTime" ${detected === 'DateTime' ? 'selected' : ''}>DateTime</option>
                              <option value="Time" ${detected === 'Time' ? 'selected' : ''}>Time</option>
                              <option value="Boolean" ${detected === 'Boolean' ? 'selected' : ''}>Boolean</option>
                          </select>
                      </div>
                  `;
                });
                html += '</div>';

                modalBody.innerHTML = html;

                const selectAllBtn = document.getElementById('select-all-cols-btn');
                const deselectAllBtn = document.getElementById('deselect-all-cols-btn');
                const checkboxes = modalBody.querySelectorAll('.col-select-check');

                checkboxes.forEach(chk => {
                    chk.addEventListener('change', () => {
                        const row = chk.closest('.column-config');
                        const sel = row.querySelector('.column-type-select');
                        if (chk.checked) {
                            row.classList.remove('deselected');
                            sel.disabled = false;
                        } else {
                            row.classList.add('deselected');
                            sel.disabled = true;
                        }
                    });
                });

                if (selectAllBtn) {
                    selectAllBtn.addEventListener('click', () => {
                        checkboxes.forEach(chk => {
                            chk.checked = true;
                            const row = chk.closest('.column-config');
                            row.classList.remove('deselected');
                            row.querySelector('.column-type-select').disabled = false;
                        });
                    });
                }

                if (deselectAllBtn) {
                    deselectAllBtn.addEventListener('click', () => {
                        checkboxes.forEach(chk => {
                            chk.checked = false;
                            const row = chk.closest('.column-config');
                            row.classList.add('deselected');
                            row.querySelector('.column-type-select').disabled = true;
                        });
                    });
                }

                if (importModal) importModal.classList.remove('hidden');
            }
        });
    };

    const processAndRenderData = (data, datasetName = null) => {
        currentData = data;
        window.currentData = data;
        window.globalData = data;
        if (datasetName) {
            currentDatasetName = datasetName;
        } else if (!currentDatasetName) {
            currentDatasetName = 'dataset.csv';
        }
        if (emptyStateContainer) emptyStateContainer.classList.add('hidden');

        allViewButtons.forEach(btn => {
            if (btn) btn.disabled = false;
        });

        if (resetButton) resetButton.disabled = false;
        if (exportSessionBtn) exportSessionBtn.disabled = false;
        if (exportReportBtn) exportReportBtn.disabled = false;
        if (settingsExportSessionBtn) settingsExportSessionBtn.disabled = false;
        dataViewMgr.enable();
        updateDatasetIndicator(currentDatasetName, data ? data.length : 0);

        sanddanceMgr.updateOptions();
        sankeyMgr.updateColumnOptions();
        mermaidMgr.updateColumnOptions();
        vegaMgr.updateColumnOptions();

        if (sankeyMgr.textEditor) {
            sankeyMgr.textEditor.value = '';
        }
        if (mermaidMgr.presetSelect && mermaidMgr.presetSelect.value === 'xychart') {
            mermaidMgr.generateFromData();
        }
        if (!vegaMgr.getSpecText()?.trim()) {
            vegaMgr.loadSensibleDefaults();
        }

        if (data && data.length > 0) {
            agentMgr.renderPreviewTable(data.slice(0, 5));
            agentMgr.refreshCharts?.();
            if (duckdbEngine) {
                if (window._duckdbLoadedFromCSV) {
                    window._duckdbLoadedFromCSV = false;
                } else {
                    duckdbEngine.loadJSON(data).catch(() => { });
                }
            }
        }

        allViewButtons.forEach(btn => {
            if (btn) btn.disabled = false;
        });

        setTimeout(() => {
            if (window.LineUpJS && lineupRoot) {
                lineupMgr.render(data);
                lineupInstance = lineupMgr.getInstance();
            }

            // Primary active landing view on data load is always Table
            showLineup();

            canvasMgr.refreshViewLinkBadges?.(getLiveColumns(), validateViewLink);
            autoExploreCtrl.onDatasetLoaded();
            toggleLoading(false);
        }, 50);
    };

    const renderDummyData = () => {
        toggleLoading(true);
        const data = [];
        const departments = ['Engineering', 'Marketing', 'Sales', 'Product', 'Support'];
        const projectTypes = ['Infrastructure', 'Growth', 'Enterprise', 'Retention', 'Mobile'];
        const regions = ['North America', 'EMEA', 'APAC', 'LATAM'];

        for (let i = 0; i < 250; i++) {
            data.push({
                department: departments[Math.floor(Math.random() * departments.length)],
                project: projectTypes[Math.floor(Math.random() * projectTypes.length)],
                region: regions[Math.floor(Math.random() * regions.length)],
                budget_k: Math.floor(Math.random() * 80) + 10,
                headcount: Math.floor(Math.random() * 15) + 1,
                active: Math.random() > 0.15
            });
        }
        processAndRenderData(data, 'demo_data.csv');
    };

    const resetView = () => {
        lineupMgr.destroy();
        lineupInstance = null;

        graphicWalkerMgr.reset();
        sanddanceMgr.reset();
        sankeyMgr.reset();
        mermaidMgr.reset();
        if (canvasMgr && typeof canvasMgr.reset === 'function') {
            canvasMgr.reset();
        }

        currentData = [];
        window.currentData = [];
        window.globalData = [];
        if (window.duckdbEngine) {
            window.duckdbEngine.clear().catch(() => { });
        }

        if (vegaMgr.textEditor) vegaMgr.textEditor.value = '';
        if (vegaMgr.renderOutput) vegaMgr.renderOutput.innerHTML = '';
        agentMgr.resetPreview();

        if (lineupRoot) lineupRoot.innerHTML = '';
        autoExploreCtrl.destroy?.();
        showEmptyState();
        toggleLoading(false);
    };

    const handleClipboardImport = async () => {
        let text = '';
        if (navigator.clipboard && navigator.clipboard.readText) {
            try {
                text = await navigator.clipboard.readText();
            } catch (err) {
                console.warn('Direct clipboard reading restricted by browser:', err);
            }
        }

        let trimmed = text ? text.trim() : '';
        if (!trimmed) {
            // Browser security restriction fallback (e.g., Safari): allow user to paste directly
            const pasted = window.prompt('Your browser restricted direct clipboard reading. Please paste (Cmd+V) your CSV data here:');
            trimmed = pasted ? pasted.trim() : '';
        }

        if (!trimmed) {
            return;
        }

        const file = new File([trimmed], 'clipboard.csv', { type: 'text/csv' });
        openImportModal(file);
    };

    // Quick action buttons
    if (emptyUploadBtn) emptyUploadBtn.addEventListener('click', () => { fileInput.click(); });
    if (emptyClipboardBtn) emptyClipboardBtn.addEventListener('click', handleClipboardImport);
    if (emptyDemoBtn) emptyDemoBtn.addEventListener('click', renderDummyData);

    // Load Data Modal Actions
    const openSetDataModal = () => {
        if (setDataModal) {
            setDataModal.classList.remove('hidden');
            // Reset to upload tab
            if (setDataTabUpload && setDataTabPaste && setDataPaneUpload && setDataPanePaste) {
                setDataTabUpload.classList.add('active');
                setDataTabPaste.classList.remove('active');
                setDataPaneUpload.classList.remove('hidden');
                setDataPanePaste.classList.add('hidden');
            }
            if (confirmSetDataPasteBtn) confirmSetDataPasteBtn.classList.add('hidden');
        }
    };

    const closeSetDataModal = () => {
        if (setDataModal) setDataModal.classList.add('hidden');
    };

    if (setDataButton) setDataButton.addEventListener('click', openSetDataModal);
    if (emptySetDataBtn) emptySetDataBtn.addEventListener('click', openSetDataModal);
    if (closeSetDataModalBtn) closeSetDataModalBtn.addEventListener('click', closeSetDataModal);
    if (cancelSetDataBtn) cancelSetDataBtn.addEventListener('click', closeSetDataModal);

    // Tab Switching in Load Data Modal
    if (setDataTabUpload) {
        setDataTabUpload.addEventListener('click', () => {
            setDataTabUpload.classList.add('active');
            if (setDataTabPaste) setDataTabPaste.classList.remove('active');
            if (setDataPaneUpload) setDataPaneUpload.classList.remove('hidden');
            if (setDataPanePaste) setDataPanePaste.classList.add('hidden');
            if (confirmSetDataPasteBtn) confirmSetDataPasteBtn.classList.add('hidden');
        });
    }

    if (setDataTabPaste) {
        setDataTabPaste.addEventListener('click', () => {
            setDataTabPaste.classList.add('active');
            if (setDataTabUpload) setDataTabUpload.classList.remove('active');
            if (setDataPanePaste) setDataPanePaste.classList.remove('hidden');
            if (setDataPaneUpload) setDataPaneUpload.classList.add('hidden');
            if (confirmSetDataPasteBtn) confirmSetDataPasteBtn.classList.remove('hidden');
            if (setDataPasteTextarea) setDataPasteTextarea.focus();
        });
    }

    // Dropzone for Load Data Modal
    if (setDataDropzone) {
        setDataDropzone.addEventListener('click', () => {
            if (fileInput) fileInput.click();
        });

        ['dragenter', 'dragover'].forEach(eventName => {
            setDataDropzone.addEventListener(eventName, (e) => {
                e.preventDefault();
                e.stopPropagation();
                setDataDropzone.classList.add('drag-over');
            });
        });

        ['dragleave', 'drop'].forEach(eventName => {
            setDataDropzone.addEventListener(eventName, (e) => {
                e.preventDefault();
                e.stopPropagation();
                setDataDropzone.classList.remove('drag-over');
            });
        });

        setDataDropzone.addEventListener('drop', (e) => {
            const dt = e.dataTransfer;
            if (dt && dt.files && dt.files.length > 0) {
                closeSetDataModal();
                openImportModal(dt.files[0]);
            }
        });
    }

    // Clipboard and paste in Load Data Modal
    if (setDataClipboardBtn) {
        setDataClipboardBtn.addEventListener('click', async () => {
            try {
                const text = await navigator.clipboard.readText();
                if (setDataPasteTextarea) {
                    setDataPasteTextarea.value = text;
                }
            } catch (err) {
                const pasted = window.prompt('Please paste your CSV data here:');
                if (pasted && setDataPasteTextarea) {
                    setDataPasteTextarea.value = pasted;
                }
            }
        });
    }

    if (confirmSetDataPasteBtn) {
        confirmSetDataPasteBtn.addEventListener('click', () => {
            const rawText = setDataPasteTextarea ? setDataPasteTextarea.value.trim() : '';
            if (!rawText) {
                alert('Please paste or enter tabular CSV text.');
                return;
            }
            closeSetDataModal();
            const file = new File([rawText], 'pasted_dataset.csv', { type: 'text/csv' });
            openImportModal(file);
        });
    }

    // Header Dropdown Menus — one shared pattern for Data, Charts, Workspace.
    // Each trigger toggles its sibling .dropdown-menu via .show; the Charts
    // hub additionally marks its .dropdown-wrapper .open for split-btn styling.
    const allDropdownMenus = [dataDropdownMenu, plotsPopoverMenu, workspaceDropdownMenu];
    const allDropdownButtons = [dataDropdownBtn, plotsMenuToggleBtn, workspaceDropdownBtn];

    function positionPlotsPopover() {
        if (!plotsPopoverMenu || !plotsSplitHub) return;
        // .header-center-nav uses transform on >768px, which traps position:fixed;
        // use normal relative positioning on desktop and fixed only on <=768px.
        if (window.innerWidth > 768) {
            plotsPopoverMenu.classList.remove('fixed-popover');
            plotsPopoverMenu.style.left = '';
            plotsPopoverMenu.style.top = '';
            return;
        }
        const rect = plotsSplitHub.getBoundingClientRect();
        plotsPopoverMenu.classList.add('fixed-popover');
        const menuWidth = plotsPopoverMenu.offsetWidth || 300;
        const left = Math.max(8, Math.min(rect.left, window.innerWidth - menuWidth - 8));
        plotsPopoverMenu.style.left = `${Math.round(left)}px`;
        plotsPopoverMenu.style.top = `${Math.round(rect.bottom + 8)}px`;
    }

    function closePlotsMenu() {
        if (plotsSplitHub) plotsSplitHub.classList.remove('open');
        if (plotsPopoverMenu) {
            plotsPopoverMenu.classList.remove('show', 'fixed-popover');
            plotsPopoverMenu.style.left = '';
            plotsPopoverMenu.style.top = '';
        }
        if (plotsMenuToggleBtn) {
            plotsMenuToggleBtn.classList.remove('active');
            plotsMenuToggleBtn.setAttribute('aria-expanded', 'false');
        }
    }

    function closeAllDropdowns() {
        allDropdownMenus.forEach(m => m && m.classList.remove('show'));
        allDropdownButtons.forEach(b => {
            if (b) {
                b.classList.remove('active');
                b.setAttribute('aria-expanded', 'false');
            }
        });
        closePlotsMenu();
    }

    function setupDropdown(triggerBtn, menuElem) {
        if (!triggerBtn || !menuElem) return;
        triggerBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const isOpen = menuElem.classList.contains('show');
            closeAllDropdowns();
            if (!isOpen) {
                menuElem.classList.add('show');
                triggerBtn.classList.add('active');
                triggerBtn.setAttribute('aria-expanded', 'true');
                if (menuElem === plotsPopoverMenu) {
                    if (plotsSplitHub) plotsSplitHub.classList.add('open');
                    positionPlotsPopover();
                }
            }
        });
    }

    setupDropdown(dataDropdownBtn, dataDropdownMenu);
    setupDropdown(plotsMenuToggleBtn, plotsPopoverMenu);

    if (workspaceDropdownBtn) {
        workspaceDropdownBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            closeAllDropdowns();
            settingsMgr.loadSavedSettings();
            if (settingsMgr.settingsModal) settingsMgr.settingsModal.classList.remove('hidden');
        });
    }

    if (workspaceMenuModelBtn) {
        workspaceMenuModelBtn.addEventListener('click', () => {
            closeAllDropdowns();
            settingsMgr.loadSavedSettings();
            if (settingsMgr.settingsModal) settingsMgr.settingsModal.classList.remove('hidden');
        });
    }
    if (workspaceMenuSkillsBtn) {
        workspaceMenuSkillsBtn.addEventListener('click', () => {
            closeAllDropdowns();
            agentMgr.openSkillsModal();
        });
    }
    if (workspaceMenuTutorialBtn) {
        workspaceMenuTutorialBtn.addEventListener('click', () => {
            closeAllDropdowns();
            tutorialOverlay.start(0);
        });
    }
    if (workspaceMenuDocsBtn) {
        workspaceMenuDocsBtn.addEventListener('click', () => {
            closeAllDropdowns();
            openDocsModal();
        });
    }

    document.addEventListener('click', (e) => {
        if (!e.target.closest('.dropdown-wrapper')) {
            closeAllDropdowns();
        }
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            closeAllDropdowns();
        }
    });

    // Close all popups when clicking any item (Charts engine items included:
    // they keep .active for selection but must not stay open)
    document.querySelectorAll('.dropdown-item').forEach(item => {
        item.addEventListener('click', () => {
            closeAllDropdowns();
        });
    });

    // Header buttons
    if (dummyDataButton) dummyDataButton.addEventListener('click', renderDummyData);
    if (uploadButton) uploadButton.addEventListener('click', () => { fileInput.click(); });
    if (clipboardButton) clipboardButton.addEventListener('click', handleClipboardImport);
    if (fileInput) {
        fileInput.addEventListener('change', (event) => {
            const file = event.target.files[0];
            if (!file) return;
            closeSetDataModal();
            openImportModal(file);
            event.target.value = '';
        });
    }

    if (cancelImportBtn) {
        cancelImportBtn.addEventListener('click', () => {
            if (importModal) importModal.classList.add('hidden');
            pendingFile = null;
        });
    }

    if (confirmImportBtn) {
        confirmImportBtn.addEventListener('click', async () => {
            if (!pendingFile) return;
            const delimiterEl = document.getElementById('csv-delimiter');
            const decimalEl = document.getElementById('csv-decimal');
            const delimiter = delimiterEl ? delimiterEl.value : '';
            const decimalSeparator = decimalEl ? decimalEl.value : 'auto';

            const checkBoxes = document.querySelectorAll('.col-select-check');
            const selectedColumns = [];
            checkBoxes.forEach(chk => {
                if (chk.checked) {
                    selectedColumns.push(chk.dataset.column);
                }
            });

            if (selectedColumns.length === 0) {
                alert('Please select at least one column to import.');
                return;
            }

            const typeSelects = document.querySelectorAll('.column-type-select');
            const types = {};
            typeSelects.forEach(sel => {
                if (selectedColumns.includes(sel.dataset.column)) {
                    types[sel.dataset.column] = sel.value;
                }
            });

            if (importModal) importModal.classList.add('hidden');
            try {
                const filename = pendingFile ? pendingFile.name : 'dataset.csv';
                const data = await processFullCSV(pendingFile, { delimiter, decimalSeparator, types, selectedColumns }, toggleLoading);
                processAndRenderData(data, filename);
            } catch (error) {
                console.error(error);
                alert('Error processing file');
                toggleLoading(false);
            }
            pendingFile = null;
        });
    }

    if (dummyDataButton) dummyDataButton.addEventListener('click', renderDummyData);

    const openResetConfirmModal = () => {
        if (dataDropdownMenu) {
            dataDropdownMenu.classList.remove('show');
            if (dataDropdownBtn) dataDropdownBtn.setAttribute('aria-expanded', 'false');
        }
        if (resetConfirmModal) {
            resetConfirmModal.classList.remove('hidden');
        } else if (window.confirm('Reset dataset? This will discard your current working state, reset all charts, and permanently remove all items from your Insight Canvas.')) {
            resetView();
        }
    };

    const closeResetConfirmModal = () => {
        if (resetConfirmModal) resetConfirmModal.classList.add('hidden');
    };

    if (resetButton) resetButton.addEventListener('click', openResetConfirmModal);
    if (cancelResetConfirmBtn) cancelResetConfirmBtn.addEventListener('click', closeResetConfirmModal);
    if (closeResetConfirmModalBtn) closeResetConfirmModalBtn.addEventListener('click', closeResetConfirmModal);
    if (confirmResetBtn) {
        confirmResetBtn.addEventListener('click', () => {
            closeResetConfirmModal();
            resetView();
        });
    }

    window.addEventListener('resize', () => {
        if (plotsPopoverMenu && plotsPopoverMenu.classList.contains('show')) {
            positionPlotsPopover();
        }
        if (sanddanceContainer && !sanddanceContainer.classList.contains('hidden')) {
            sanddanceMgr.resize();
        } else if (sankeyContainer && !sankeyContainer.classList.contains('hidden')) {
            sankeyMgr.renderChart();
        }
    });

    // Recover visualization layout on browser tab switch and window focus
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
            if (sanddanceContainer && !sanddanceContainer.classList.contains('hidden')) {
                sanddanceMgr.resize();
            }
        }
    });

    window.addEventListener('focus', () => {
        if (sanddanceContainer && !sanddanceContainer.classList.contains('hidden')) {
            sanddanceMgr.resize();
        }
    });

    // Global paste handler to import tabular data directly with Ctrl+V / Cmd+V
    window.addEventListener('paste', (event) => {
        const activeTag = document.activeElement ? document.activeElement.tagName.toLowerCase() : '';
        if (activeTag === 'input' || activeTag === 'textarea' || document.activeElement?.isContentEditable) {
            return;
        }
        const pasteData = event.clipboardData ? event.clipboardData.getData('text') : '';
        if (pasteData && pasteData.trim() && pasteData.trim().includes('\n')) {
            event.preventDefault();
            const file = new File([pasteData.trim()], 'clipboard.csv', { type: 'text/csv' });
            openImportModal(file);
        }
    });

    // Generic Markdown Viewer Modal Helper
    const setupMarkdownModal = (modalId, bodyId, okBtnId, endpoint, label) => {
        const modal = document.getElementById(modalId);
        const modalBody = document.getElementById(bodyId);
        const okBtn = document.getElementById(okBtnId);

        if (okBtn) {
            okBtn.addEventListener('click', () => modal && modal.classList.add('hidden'));
        }

        const openModal = async () => {
            if (!modal) return;
            modal.classList.remove('hidden');
            if (modalBody) {
                modalBody.innerHTML = `
                    <div style="display: flex; align-items: center; justify-content: center; padding: 2rem; color: #64748b;">
                        <i class="fa-solid fa-spinner fa-spin" style="margin-right: 8px;"></i> Loading ${label}...
                    </div>`;
                try {
                    const resp = await fetch(endpoint);
                    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                    const data = await resp.json();
                    const rawMarkdown = data.content || `# No ${label} content found.`;
                    if (window.marked && window.DOMPurify) {
                        const sanitized = rawMarkdown.replace(/(^|[\s\(\[\{])~([0-9\$\€\£\.\,\+\-])/g, '$1≈$2');
                        const parsedHtml = DOMPurify.sanitize(marked.parse(sanitized, { breaks: true, gfm: true }));
                        modalBody.innerHTML = `<div class="docs-markdown-view">${parsedHtml}</div>`;
                    } else {
                        modalBody.innerHTML = `<pre style="white-space: pre-wrap; font-family: monospace;">${rawMarkdown}</pre>`;
                    }
                } catch (err) {
                    console.error(`Failed to load ${endpoint}:`, err);
                    modalBody.innerHTML = `
                        <div style="color: #ef4444; padding: 1rem;">
                            <p><b>Error loading content:</b> ${err.message || String(err)}</p>
                        </div>`;
                }
            }
        };

        return openModal;
    };

    // Docs / README Markdown Viewer Modal Logic
    const helpButton = document.getElementById('help-btn');
    const openDocsModal = setupMarkdownModal('docs-modal', 'docs-modal-body', 'ok-docs-modal-btn', '/readme', 'documentation');
    if (helpButton) helpButton.addEventListener('click', openDocsModal);

    // Privacy Policy Modal & Footer Link
    const privacyLink = document.getElementById('footer-privacy-link');
    const privacyDivider = document.getElementById('footer-privacy-divider');
    const openPrivacyModal = setupMarkdownModal('privacy-modal', 'privacy-modal-body', 'ok-privacy-modal-btn', '/privacy', 'Datenschutzerklärung');
    if (privacyLink) {
        privacyLink.addEventListener('click', (e) => {
            e.preventDefault();
            openPrivacyModal();
        });
    }

    // Imprint Modal & Footer Link
    const imprintLink = document.getElementById('footer-imprint-link');
    const imprintDivider = document.getElementById('footer-imprint-divider');
    const openImprintModal = setupMarkdownModal('imprint-modal', 'imprint-modal-body', 'ok-imprint-modal-btn', '/imprint', 'Imprint');
    if (imprintLink) {
        imprintLink.addEventListener('click', (e) => {
            e.preventDefault();
            openImprintModal();
        });
    }

    // Drawer backdrop click & Escape key handling for slide-out inspector drawers
    document.querySelectorAll('.modal').forEach(m => {
        m.addEventListener('click', (e) => {
            if (e.target === m) {
                m.classList.add('hidden');
            }
        });
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            document.querySelectorAll('.modal:not(.hidden)').forEach(m => m.classList.add('hidden'));
        }
    });

    // Close button wiring for all inspector drawers and modals
    document.querySelectorAll('.modal-close-btn, [data-close-drawer]').forEach(btn => {
        btn.addEventListener('click', () => {
            const modal = btn.closest('.modal');
            if (modal) modal.classList.add('hidden');
        });
    });

    // Unified Inspector Drawer Tab Bar Navigation
    const inspectorDrawerIds = ['set-data-modal', 'session-modal', 'settings-modal', 'agent-skills-modal', 'docs-modal'];
    document.querySelectorAll('.inspector-nav-tab').forEach(tab => {
        tab.addEventListener('click', () => {
            const targetId = tab.getAttribute('data-inspector');
            if (!targetId) return;

            // Close all other inspector drawers
            inspectorDrawerIds.forEach(id => {
                if (id !== targetId) {
                    const el = document.getElementById(id);
                    if (el) el.classList.add('hidden');
                }
            });

            // Open target drawer via its specific handler
            if (targetId === 'set-data-modal') {
                openSetDataModal();
            } else if (targetId === 'session-modal') {
                openSessionModal();
            } else if (targetId === 'settings-modal') {
                settingsMgr.loadSavedSettings();
                if (settingsMgr.settingsModal) settingsMgr.settingsModal.classList.remove('hidden');
            } else if (targetId === 'agent-skills-modal') {
                agentMgr.openSkillsModal();
            } else if (targetId === 'docs-modal') {
                openDocsModal();
            }

            const targetModal = document.getElementById(targetId);
            if (targetModal) {
                const mc = targetModal.querySelector('.modal-content');
                if (mc) mc.scrollTop = 0;
                const mb = targetModal.querySelector('.modal-body');
                if (mb) mb.scrollTop = 0;
            }
        });
    });

    // Dynamic Footer Visibility for Privacy & Imprint
    const initFooterComplianceLinks = async () => {
        try {
            const [privResp, impResp] = await Promise.all([
                fetch('/privacy').then(r => r.ok ? r.json() : { available: false }).catch(() => ({ available: false })),
                fetch('/imprint').then(r => r.ok ? r.json() : { available: false }).catch(() => ({ available: false }))
            ]);

            if (privResp && privResp.available) {
                if (privacyLink) privacyLink.classList.remove('hidden');
                if (privacyDivider) privacyDivider.classList.remove('hidden');
            }
            if (impResp && impResp.available) {
                if (imprintLink) imprintLink.classList.remove('hidden');
                if (imprintDivider) imprintDivider.classList.remove('hidden');
            }
        } catch (e) {
            console.warn("Could not check footer compliance links:", e);
        }
    };
    initFooterComplianceLinks();

    // --- Session Export & Restore Logic ---
    let loadedSessionObj = null;
    let sessionCandidateData = null;

    function openSessionModal() {
        loadedSessionObj = null;
        sessionCandidateData = null;
        if (sessionFileInput) sessionFileInput.value = '';
        if (sessionDataInput) sessionDataInput.value = '';
        if (sessionFileInfo) {
            sessionFileInfo.classList.add('hidden');
            sessionFileInfo.innerHTML = '';
        }
        if (sessionDatasetStep) sessionDatasetStep.classList.add('hidden');
        if (sessionDatasetStatus) sessionDatasetStatus.innerHTML = '';
        if (sessionDatasetUploadPrompt) sessionDatasetUploadPrompt.classList.add('hidden');
        if (applySessionBtn) applySessionBtn.disabled = true;
        if (sessionModal) sessionModal.classList.remove('hidden');
    }

    function closeSessionModal() {
        if (sessionModal) sessionModal.classList.add('hidden');
        loadedSessionObj = null;
        sessionCandidateData = null;
    }

    function renderDatasetValidationResult(validation) {
        if (!sessionDatasetStatus) return;
        if (validation.valid) {
            sessionDatasetStatus.className = 'session-status-card valid';
            let rowNotice = '';
            if (validation.rowCountDiff > 0) {
                rowNotice = `<div style="margin-top: 4px; color: #b45309;"><i class="fa-solid fa-triangle-exclamation"></i> Row count notice: dataset has ${validation.actualRowCount.toLocaleString()} rows (saved with ${validation.expectedRowCount.toLocaleString()}).</div>`;
            }
            sessionDatasetStatus.innerHTML = `
                <div class="session-status-header">
                    <i class="fa-solid fa-circle-check"></i>
                    <span>Dataset Matches Session Schema</span>
                </div>
                <div>All required columns match (${validation.actualRowCount.toLocaleString()} rows ready).</div>
                ${rowNotice}
            `;
            if (sessionDatasetUploadPrompt) sessionDatasetUploadPrompt.classList.add('hidden');
            if (applySessionBtn) applySessionBtn.disabled = false;
        } else {
            sessionDatasetStatus.className = 'session-status-card invalid';
            const missing = (validation.missingColumns || []).join(', ');
            sessionDatasetStatus.innerHTML = `
                <div class="session-status-header">
                    <i class="fa-solid fa-circle-xmark"></i>
                    <span>Dataset Schema Mismatch</span>
                </div>
                <div>Missing columns required by session: <strong style="color: #dc2626;">${missing || 'Unknown'}</strong></div>
            `;
            if (sessionDatasetUploadPrompt) sessionDatasetUploadPrompt.classList.remove('hidden');
            if (applySessionBtn) applySessionBtn.disabled = true;
        }
    }

    function handleSessionFile(file) {
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (e) => {
            try {
                const session = JSON.parse(e.target.result);
                if (!session || session.format !== 'dataviz-agent-session') {
                    alert('Invalid session file format. Expected "dataviz-agent-session".');
                    return;
                }
                loadedSessionObj = session;

                if (sessionFileInfo) {
                    const cleanCols = (session.datasetSchema?.columns || []).filter(c => !isInternalColumn(c));
                    const expCols = cleanCols.length;
                    const expRows = session.datasetSchema?.rowCount || 0;
                    const view = session.activeView || 'lineup';
                    sessionFileInfo.innerHTML = `
                        <div>
                            <strong>Session Loaded</strong>
                            <div style="font-size: 0.75rem; color: var(--c-muted); margin-top: 2px;">
                                Target View: <strong>${view}</strong> | Required Columns: <strong>${expCols}</strong> | Saved Rows: <strong>${expRows.toLocaleString()}</strong>
                            </div>
                        </div>
                        <i class="fa-solid fa-circle-check" style="color: #10b981; font-size: 1.2rem;"></i>
                    `;
                    sessionFileInfo.classList.remove('hidden');
                }

                if (sessionDatasetStep) sessionDatasetStep.classList.remove('hidden');

                // Check if current workspace data satisfies session
                if (currentData && currentData.length > 0) {
                    const validation = validateDatasetForSession(loadedSessionObj, currentData);
                    renderDatasetValidationResult(validation);
                } else {
                    if (sessionDatasetUploadPrompt) sessionDatasetUploadPrompt.classList.remove('hidden');
                    if (sessionDatasetStatus) {
                        const cleanCols = (loadedSessionObj.datasetSchema?.columns || []).filter(c => !isInternalColumn(c));
                        sessionDatasetStatus.className = 'session-status-card';
                        sessionDatasetStatus.innerHTML = `
                            <div class="session-status-header">
                                <i class="fa-solid fa-circle-info" style="color: var(--c-primary);"></i>
                                <span>Dataset Required</span>
                            </div>
                            <div>Please upload the CSV dataset with columns: <code>${cleanCols.slice(0, 6).join(', ')}${cleanCols.length > 6 ? '...' : ''}</code></div>
                        `;
                    }
                    if (applySessionBtn) applySessionBtn.disabled = true;
                }
            } catch (err) {
                console.error('Error parsing session JSON:', err);
                alert('Could not parse session JSON file.');
            }
        };
        reader.readAsText(file);
    }

    async function handleSessionDataFile(file) {
        if (!file || !loadedSessionObj) return;
        toggleLoading(true);
        try {
            const data = await processFullCSV(file, { delimiter: '', decimalSeparator: 'auto' }, toggleLoading);
            if (!data || data.length === 0) {
                alert('Uploaded dataset is empty or unparseable.');
                toggleLoading(false);
                return;
            }
            sessionCandidateData = data;
            const validation = validateDatasetForSession(loadedSessionObj, data);
            renderDatasetValidationResult(validation);
        } catch (err) {
            console.error('Error parsing candidate dataset:', err);
            alert('Failed to parse dataset CSV: ' + err.message);
        } finally {
            toggleLoading(false);
        }
    }

    const triggerExportSession = () => {
        try {
            exportSession({
                currentData,
                datasetName: currentDatasetName,
                activeView: currentActiveView,
                managers: {
                    graphicWalker: graphicWalkerMgr,
                    sanddance: sanddanceMgr,
                    sankey: sankeyMgr,
                    mermaid: mermaidMgr,
                    vega: vegaMgr,
                    agent: agentMgr,
                    canvas: canvasMgr
                },
                lineupInstance
            });
        } catch (err) {
            alert(err.message || 'Failed to export session.');
        }
    };

    if (exportSessionBtn) {
        exportSessionBtn.addEventListener('click', triggerExportSession);
    }
    if (settingsExportSessionBtn) {
        settingsExportSessionBtn.addEventListener('click', triggerExportSession);
    }
    document.querySelectorAll('.export-session-action-btn').forEach(btn => {
        btn.addEventListener('click', triggerExportSession);
    });

    if (loadSessionBtn) loadSessionBtn.addEventListener('click', openSessionModal);
    if (emptyLoadSessionBtn) emptyLoadSessionBtn.addEventListener('click', openSessionModal);
    document.querySelectorAll('.load-session-action-btn').forEach(btn => {
        btn.addEventListener('click', openSessionModal);
    });
    if (cancelSessionBtn) cancelSessionBtn.addEventListener('click', closeSessionModal);

    if (sessionFileDropzone && sessionFileInput) {
        sessionFileDropzone.addEventListener('click', () => sessionFileInput.click());
        sessionFileInput.addEventListener('change', (e) => {
            if (e.target.files && e.target.files[0]) {
                handleSessionFile(e.target.files[0]);
            }
        });
        sessionFileDropzone.addEventListener('dragover', (e) => {
            e.preventDefault();
            sessionFileDropzone.classList.add('drag-over');
        });
        sessionFileDropzone.addEventListener('dragleave', () => sessionFileDropzone.classList.remove('drag-over'));
        sessionFileDropzone.addEventListener('drop', (e) => {
            e.preventDefault();
            sessionFileDropzone.classList.remove('drag-over');
            if (e.dataTransfer.files && e.dataTransfer.files[0]) {
                handleSessionFile(e.dataTransfer.files[0]);
            }
        });
    }

    if (sessionDataDropzone && sessionDataInput) {
        sessionDataDropzone.addEventListener('click', () => sessionDataInput.click());
        sessionDataInput.addEventListener('change', (e) => {
            if (e.target.files && e.target.files[0]) {
                handleSessionDataFile(e.target.files[0]);
            }
        });
        sessionDataDropzone.addEventListener('dragover', (e) => {
            e.preventDefault();
            sessionDataDropzone.classList.add('drag-over');
        });
        sessionDataDropzone.addEventListener('dragleave', () => sessionDataDropzone.classList.remove('drag-over'));
        sessionDataDropzone.addEventListener('drop', (e) => {
            e.preventDefault();
            sessionDataDropzone.classList.remove('drag-over');
            if (e.dataTransfer.files && e.dataTransfer.files[0]) {
                handleSessionDataFile(e.dataTransfer.files[0]);
            }
        });
    }

    if (applySessionBtn) {
        applySessionBtn.addEventListener('click', () => {
            if (!loadedSessionObj) return;
            toggleLoading(true);
            try {
                if (sessionCandidateData && sessionCandidateData.length > 0) {
                    const sessionDatasetName = loadedSessionObj?.datasetSchema?.name || 'session_data.csv';
                    processAndRenderData(sessionCandidateData, sessionDatasetName);
                }
                setTimeout(() => {
                    restoreSessionState(loadedSessionObj, {
                        managers: {
                            graphicWalker: graphicWalkerMgr,
                            sanddance: sanddanceMgr,
                            sankey: sankeyMgr,
                            mermaid: mermaidMgr,
                            vega: vegaMgr,
                            agent: agentMgr,
                            canvas: canvasMgr
                        },
                        restoreLineup: restoreLineupWithDump,
                        activateView: activateViewByName
                    });
                    canvasMgr.refreshViewLinkBadges?.(getLiveColumns(), validateViewLink);
                    closeSessionModal();
                    toggleLoading(false);
                }, 150);
            } catch (err) {
                console.error('Error restoring session state:', err);
                alert('Failed to restore session: ' + err.message);
                toggleLoading(false);
            }
        });
    }

    // Header Pin View to Canvas & Back-to-Canvas buttons
    if (pinViewToCanvasBtn) {
        pinViewToCanvasBtn.addEventListener('click', () => {
            if (!currentData || currentData.length === 0) return;
            const liveCols = getLiveColumns();
            const isTable = currentActiveView === 'lineup';
            const isExplorer = currentActiveView === 'graphic-walker' || currentActiveView === 'graphicwalker';
            if (!isTable && !isExplorer) return;

            const state = isTable
                ? (typeof lineupMgr.dumpState === 'function'
                    ? lineupMgr.dumpState()
                    : (lineupInstance && typeof lineupInstance.dump === 'function' ? lineupInstance.dump() : null))
                : graphicWalkerMgr.exportState();

            const chips = isTable
                ? summarizeLineupDump(state, liveCols)
                : summarizeExplorerState(state, liveCols);
            const previewCols = liveCols.slice(0, 4);
            const visibleTable = isTable
                ? (typeof lineupMgr.getVisibleRows === 'function'
                    ? lineupMgr.getVisibleRows(5)
                    : { rows: currentData.slice(0, 5), totalVisible: currentData.length, totalRows: currentData.length })
                : null;
            const previewRows = isTable
                ? visibleTable.rows.map(row => {
                    const projected = {};
                    for (const c of previewCols) projected[c] = row?.[c];
                    return projected;
                })
                : null;

            const description = isTable
                ? (visibleTable.totalVisible < visibleTable.totalRows
                    ? `Filtered table view (${visibleTable.totalVisible.toLocaleString()} of ${visibleTable.totalRows.toLocaleString()} rows, ${liveCols.length} columns).`
                    : `Table view (${visibleTable.totalRows.toLocaleString()} rows, ${liveCols.length} columns).`)
                : `Visual Explorer snapshot (${currentData.length.toLocaleString()} rows).`;

            const cardDetail = buildViewLinkSnapshotCard({
                targetView: isTable ? 'table' : 'explorer',
                title: currentDatasetName
                    ? `${currentDatasetName} — ${isTable ? 'Table' : 'Explorer'}`
                    : (isTable ? 'Table View' : 'Explorer View'),
                description,
                chips,
                state,
                previewRows
            });

            if (cardDetail) {
                cardDetail.source = {
                    ...(cardDetail.source || {}),
                    origin: 'user',
                    datasetName: currentDatasetName || 'Dataset'
                };
                canvasMgr.addCard(cardDetail, { silent: true });
                showWorkspaceToast(`${isTable ? 'Table' : 'Explorer'} view pinned to Canvas`, {
                    label: 'View on Canvas',
                    onClick: () => showCanvas()
                });
            }
        });
    }

    if (backToCanvasBtn) {
        backToCanvasBtn.addEventListener('click', () => {
            hideBackToCanvasPill();
            showCanvas();
        });
    }

    if (lineupRoot) {
        ['click', 'change', 'keydown'].forEach(evt => {
            lineupRoot.addEventListener(evt, () => {
                autoExploreCtrl.markTableInteraction();
            }, { passive: true });
        });
    }

    // Initial state
    resetView();
});
