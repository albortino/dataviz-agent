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

import { detectType, detectColumnType, parseValue, processFullCSV, isExcelFile, readExcelWorkbook, excelWorkbookToCsvFile } from './js/data-transform.js';
import { duckdbEngine } from './js/duckdb-engine.js';
import { LineUpManager, summarizeLineupDump } from './js/lineup.js';
import { MermaidManager } from './js/mermaid.js';
import { SankeyManager } from './js/sankey.js';
import { VegaManager } from './js/vega.js';
import { SandDanceManager } from './js/sanddance.js';
import { GraphicWalkerManager, summarizeExplorerState } from './js/graphic-walker.js';
import { AgentManager } from './js/agent.js';
import { SettingsManager, getLlmConfig } from './js/settings.js';
import { CanvasManager } from './js/canvas.js';
import { exportSession, validateDatasetForSession, restoreSessionState } from './js/session.js';
import { AutoExploreController } from './js/auto-explore.js';
import {
    hydrateViewLink,
    buildViewLinkSnapshotCard,
    validateCardColumns,
    countCardsReferencingColumn,
    rewriteCanvasColumn
} from './js/deep-link.js';
import { DataViewManager } from './js/data-view-table.js';
import { ReportExporter } from './js/report-exporter.js';
import { TutorialOverlay } from './js/tutorial.js';
import { escapeHtml, isInternalColumn, showToast, syncStudioChrome } from './js/studio-utils.js';
import { createWorkbenchState } from './js/workbench-state.js';
import { setStorageNamespace, setPersistenceMode } from './js/storage-db.js';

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
    const workspaceDropdownBtn = document.getElementById('workspace-dropdown-btn');
    const workspaceMenuTutorialBtn = document.getElementById('workspace-menu-tutorial-btn');

    const setDataButton = document.getElementById('set-data-btn');
    const dummyDataButton = document.getElementById('dummy-data-btn');
    const resetButton = document.getElementById('reset-btn');
    const exportSessionBtn = document.getElementById('export-session-btn');
    const exportReportBtn = document.getElementById('export-report-btn');
    const emptyLoadSessionBtn = document.getElementById('empty-load-session-btn');

    // Dataset name tracking (surfaced in Data dropdown "Active Dataset")
    const updateDatasetIndicator = (name, rowCount = 0) => {
        window.currentDatasetName = name;
        if (dataActiveDatasetText) {
            if (name) {
                dataActiveDatasetText.textContent = `${name} (${rowCount ? rowCount.toLocaleString() : '0'} rows)`;
            } else {
                dataActiveDatasetText.textContent = 'No dataset loaded';
            }
        }
    };

    // Session Panel Controls (inside Inspector Drawer)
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

    // Reset / Replace Dataset Confirmation Modal
    const resetConfirmModal = document.getElementById('reset-confirm-modal');
    const confirmResetBtn = document.getElementById('confirm-reset-btn');
    const cancelResetConfirmBtn = document.getElementById('cancel-reset-confirm-btn');
    const closeResetConfirmModalBtn = document.getElementById('close-reset-confirm-modal-btn');

    let pendingFile = null;
    let workbenchState = null;

    // Parse embed / host integration options from global config or query params.
    const urlParams = new URLSearchParams(window.location.search || '');
    const rawHostOpts = window.__DATAVIZ_HOST_OPTIONS__ || {};
    const isEmbedded = Boolean(rawHostOpts.embed || urlParams.get('embed') === '1');
    const hostManageHistory = rawHostOpts.manageHistory !== undefined ? Boolean(rawHostOpts.manageHistory) : !isEmbedded;
    const hostEnableTutorial = rawHostOpts.enableTutorial !== undefined ? Boolean(rawHostOpts.enableTutorial) : !isEmbedded;
    const hostEnableGlobalPaste = rawHostOpts.enableGlobalPaste !== undefined ? Boolean(rawHostOpts.enableGlobalPaste) : !isEmbedded;
    const hostApiBaseUrl = (rawHostOpts.apiBaseUrl || urlParams.get('api_base') || '').replace(/\/$/, '');
    const hostNamespace = rawHostOpts.storageNamespace ?? urlParams.get('ns') ?? '';
    const hostPersistence = rawHostOpts.persistence || urlParams.get('persistence') || 'browser';
    let hostReadOnly = Boolean(rawHostOpts.readOnly || urlParams.get('readonly') === '1');

    if (hostNamespace) setStorageNamespace(hostNamespace);
    if (hostPersistence === 'memory') setPersistenceMode('memory');

    const hostEventTarget = new EventTarget();
    const emitHostEvent = (name, detail = {}) => {
        hostEventTarget.dispatchEvent(new CustomEvent(name, { detail }));
        if (window.parent && window.parent !== window) {
            try {
                window.parent.postMessage({ type: 'dataviz:event', event: name, detail }, window.location.origin);
            } catch {
                // Ignore cross-origin postMessage restrictions
            }
        }
    };
    const markHostDirty = (source, detail = {}) => emitHostEvent('dirty', { source, ...detail });

    const getData = () => (workbenchState ? workbenchState.getSnapshot() : []);
    const getDatasetName = () => (workbenchState ? workbenchState.getDatasetName() : null);
    const getLiveColumns = () => (workbenchState ? workbenchState.getLiveColumns() : []);

    // Instantiate Sub-Managers
    const lineupMgr = new LineUpManager({
        getData,
        getDatasetName
    });

    const mermaidMgr = new MermaidManager({
        getData,
        getDatasetName,
        onAuthError: () => inspectorDrawer?.open('model'),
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
        onAuthError: () => inspectorDrawer?.open('model'),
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
        getData,
        getDatasetName
    });

    let inspectorDrawer = null;

    const agentMgr = new AgentManager({
        getData,
        getDatasetName,
        onOpenInspector: (tab) => inspectorDrawer?.open(tab),
        onCloseInspector: () => inspectorDrawer?.close(),
        onApplyColumn: (colName, expr) => workbenchState.commitColumnExpression(colName, expr),
        onOpenMermaid: (code, chartId) => {
            mermaidMgr.loadDiagram(code, chartId);
            showMermaid();
        },
        onOpenVega: (spec, chartId) => {
            vegaMgr.loadSpec(spec, chartId);
            showVega();
        }
    });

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
                const data = getData();
                const cols = getLiveColumns();
                const sample = data?.[0] || {};
                return cols.map(name => ({ name, type: detectType(sample[name]) }));
            })(),
            switchToView: activateViewByName,
            lineupMgr,
            restoreLineup: restoreLineupWithDump,
            explorerMgr: graphicWalkerMgr,
            showToast: (msg, actionOrVariant) => showToast(msg, actionOrVariant),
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
        apiBaseUrl: hostApiBaseUrl,
        onSettingsSaved: () => {
            agentMgr.syncLocalStatus(settingsMgr.serverSettings);
        },
        onClose: () => inspectorDrawer?.close()
    });

    const canvasMgr = new CanvasManager({
        container: canvasContainer,
        getData,
        readOnly: hostReadOnly,
        onDirty: (detail) => markHostDirty('canvas', detail),
        onToast: (msg, actionOrVariant) => showToast(msg, actionOrVariant),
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

    workbenchState = createWorkbenchState({
        duckdbEngine,
        onColumnsRenamed: (renames) => {
            if (!Array.isArray(renames) || renames.length === 0) return;
            for (const { oldName, newName } of renames) {
                rewriteCanvasColumn(canvasMgr, oldName, newName);
            }
        },
        onSchemaUpdated: (detail) => {
            if (detail?.mutationType === 'replace') return;
            const data = getData();
            if (lineupMgr) {
                lineupMgr.render(data);
            }
            if (graphicWalkerMgr && graphicWalkerMgr.hasRenderedData) {
                graphicWalkerMgr.render(data);
            }
            sanddanceMgr?.updateOptions?.();
            sankeyMgr?.updateColumnOptions?.();
            mermaidMgr?.updateColumnOptions?.();
            vegaMgr?.updateColumnOptions?.();
            agentMgr?.renderPreviewTable?.(data.slice(0, 5));
            canvasMgr.refreshCardBadges?.(getLiveColumns(), validateCardColumns);
            updateDatasetIndicator(getDatasetName(), data.length);
        }
    });

    const autoExploreCtrl = new AutoExploreController({
        statusPillEl: autoExploreStatusPill,
        getData,
        getSchema: () => {
            const data = getData();
            const cols = getLiveColumns();
            const sample = data?.[0] || {};
            return cols.map(name => ({ name, type: detectType(sample[name]) }));
        },
        getCanvasManager: () => canvasMgr,
        getAgentConfig: () => {
            const llm = getLlmConfig(settingsMgr.serverSettings || {});
            const hasServerKey = !llm.directBrowser && Boolean(
                settingsMgr.serverSettings?.has_server_key || agentMgr.usesServerKey || agentMgr.agentAvailable
            );
            const hasKey = typeof agentMgr.hasAvailableLlm === 'function'
                ? agentMgr.hasAvailableLlm()
                : Boolean(llm.apiKey || llm.baseUrl.includes('localhost') || llm.baseUrl.includes('127.0.0.1') || hasServerKey);
            return {
                hasKey,
                directBrowser: llm.directBrowser,
                apiKey: llm.apiKey,
                baseUrl: llm.baseUrl,
                model: llm.model,
                apiVersion: llm.apiVersion,
                duckdbEngine: window.duckdbEngine || duckdbEngine
            };
        },
        switchToView: activateViewByName,
        openSettingsModal: () => inspectorDrawer?.open('model'),
        showToast: (msg, action) => showToast(msg, action),
        onOpenViewLink: openViewLinkCard,
        isCopilotBusy: () => Boolean(agentMgr.isChatBusy)
    });
    agentMgr.getCanvasManager = () => canvasMgr;
    agentMgr.onSwitchToCanvas = () => activateViewByName('canvas');
    agentMgr.isAutoExploreRunning = () => autoExploreCtrl.running;
    agentMgr.onStartAutoExplore = (focusPrompt = '') => {
        const hasLlm = typeof agentMgr.hasAvailableLlm === 'function'
            ? agentMgr.hasAvailableLlm()
            : Boolean(agentMgr.hasBrowserApiKey?.() || settingsMgr.serverSettings?.has_server_key);
        if (!hasLlm) {
            showToast('Configure an API key in Settings to use Explore modes', {
                label: 'Configure key',
                onClick: () => inspectorDrawer?.open('model')
            });
            return;
        }
        autoExploreCtrl.startRun(focusPrompt);
    };
    const tutorialOverlay = new TutorialOverlay();
    if (!hostEnableTutorial) tutorialOverlay.disabled = true;
    // Initialize modules
    lineupMgr.init();
    mermaidMgr.init();
    sankeyMgr.init();
    vegaMgr.init();
    sanddanceMgr.init();
    graphicWalkerMgr.init();
    const agentInitPromise = agentMgr.init().catch(err => console.warn('Agent init error:', err));
    const dataViewMgr = new DataViewManager({
        workbenchState,
        onCountColumnRefs: (colName) => countCardsReferencingColumn(canvasMgr, colName),
        onAuthError: () => inspectorDrawer?.open('model')
    });
    dataViewMgr.init();
    const bootReadyPromise = Promise.all([agentInitPromise, settingsMgr.init()]).then(() => {
        agentMgr.syncLocalStatus(settingsMgr.serverSettings);
        emitHostEvent('ready', { embedded: isEmbedded, readOnly: hostReadOnly });
    });
    if (hostEnableTutorial) {
        tutorialOverlay.maybeStartForFirstVisit();
    }

    window.addEventListener('dataviz:storage-version-error', () => {
        showToast('Storage updated in another tab. Reload to sync chat history.', 'warning');
    });

    const reportExporter = new ReportExporter(duckdbEngine, {
        getCanvasItems: () => (canvasMgr && typeof canvasMgr.exportState === 'function' ? (canvasMgr.exportState()?.cards || []) : [])
    });

    if (exportReportBtn) {
        exportReportBtn.addEventListener('click', async () => {
            try {
                await reportExporter.downloadReport({
                    datasetName: getDatasetName()
                });
            } catch (err) {
                console.error('Failed to export analytical report:', err);
                alert(`Failed to export report: ${err.message}`);
            }
        });
    }

    // Loading State Toggle
    const dataLoadingOverlay = document.getElementById('data-loading-overlay');
    const nextPaint = () => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
    const toggleLoading = (show) => {
        if (dataLoadingOverlay) dataLoadingOverlay.classList.toggle('hidden', !show);
        if (dummyDataButton) dummyDataButton.disabled = show;
        if (resetButton) resetButton.disabled = show;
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
        dataViewMgr.disable();
        updateDatasetIndicator(null);

        if (sanddanceMgr.toolbar) sanddanceMgr.toolbar.classList.add('hidden');
        hideBackToCanvasPill();
        syncChrome();
    }

    let currentActiveView = 'lineup';
    let lastWorkspaceView = 'lineup';

    const studioPanels = {
        vega: {
            hasSpec: true,
            hasControls: true,
            specEl: vegaContainer?.querySelector('.syntax-sidebar'),
            controlsEl: vegaContainer?.querySelector('.controls-sidebar'),
            setSpecCollapsed: (collapsed) => vegaMgr?.setSidebarCollapsed?.(collapsed),
            setControlsCollapsed: (collapsed) => vegaMgr?.setControlsCollapsed?.(collapsed)
        },
        sankey: {
            hasSpec: true,
            hasControls: true,
            specEl: sankeyContainer?.querySelector('.syntax-sidebar'),
            controlsEl: sankeyContainer?.querySelector('.controls-sidebar'),
            setSpecCollapsed: (collapsed) => sankeyMgr?.setSidebarCollapsed?.(collapsed),
            setControlsCollapsed: (collapsed) => sankeyMgr?.setControlsCollapsed?.(collapsed)
        },
        mermaid: {
            hasSpec: true,
            hasControls: true,
            specEl: mermaidContainer?.querySelector('.syntax-sidebar'),
            controlsEl: mermaidContainer?.querySelector('.controls-sidebar'),
            setSpecCollapsed: (collapsed) => mermaidMgr?.setSidebarCollapsed?.(collapsed),
            setControlsCollapsed: (collapsed) => mermaidMgr?.setControlsCollapsed?.(collapsed)
        },
        sanddance: {
            hasSpec: false,
            hasControls: true,
            controlsEl: sanddanceMgr?.toolbar,
            setControlsCollapsed: (collapsed) => sanddanceMgr?.setToolbarCollapsed?.(collapsed)
        },
        lineup: { canPin: true },
        'graphic-walker': { canPin: true },
        graphicwalker: { canPin: true },
        canvas: {}
    };

    function syncChrome() {
        syncStudioChrome({
            activeView: currentActiveView,
            hasData: getData().length > 0,
            panels: studioPanels,
            headerSpecBtn: headerSpecToggleBtn,
            headerControlsBtn: headerControlsToggleBtn,
            headerControlsLabel,
            pinBtn: pinViewToCanvasBtn
        });
    }

    function setActiveView(targetContainer, targetButton) {
        if (emptyStateContainer) emptyStateContainer.classList.add('hidden');
        if (welcomeReturnBtn) welcomeReturnBtn.classList.add('hidden');
        if (hostManageHistory && window.location.pathname === '/welcome') {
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
        syncChrome();

        // Free SVG DOM memory when leaving Sankey view
        if (targetContainer !== sankeyContainer && sankeyMgr) {
            sankeyMgr.teardown();
        }
        window.dispatchEvent(new Event('resize'));
    }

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
            welcomeReturnBtn.classList.toggle('hidden', getData().length === 0);
        }
        if (hostManageHistory && pushHistory && window.location.pathname !== '/welcome') {
            window.history.pushState({ view: 'welcome' }, '', '/welcome');
        }
    }

    function leaveWelcomeView({ pushHistory = true, targetView = null } = {}) {
        if (hostManageHistory && pushHistory && window.location.pathname === '/welcome') {
            window.history.pushState({ view: 'workspace' }, '', '/');
        }
        if (getData().length > 0) {
            if (welcomeReturnBtn) welcomeReturnBtn.classList.add('hidden');
            activateViewByName(targetView || lastWorkspaceView || 'lineup');
        } else {
            showEmptyState();
        }
    }

    function showLineup() {
        const data = getData();
        if (data.length === 0) return;
        currentActiveView = 'lineup';
        lastWorkspaceView = 'lineup';
        setActiveView(lineupContainer, showLineupBtn);
        if (sanddanceMgr.toolbar) sanddanceMgr.toolbar.classList.add('hidden');
        if (!lineupMgr.getInstance() && window.LineUpJS && lineupRoot) {
            lineupMgr.render(data);
        } else {
            lineupMgr.update();
            lineupMgr.adjustColumnWidths();
        }
    }

    function showGraphicWalker() {
        const data = getData();
        if (data.length === 0) return;
        currentActiveView = 'graphic-walker';
        lastWorkspaceView = 'graphic-walker';
        setActiveView(graphicwalkerContainer, showGraphicwalkerBtn);
        if (sanddanceMgr.toolbar) sanddanceMgr.toolbar.classList.add('hidden');
        setTimeout(() => {
            graphicWalkerMgr.render(getData());
        }, 60);
    }

    function showSanddance() {
        if (getData().length === 0) return;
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
        if (getData().length === 0) return;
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
        if (getData().length === 0) return;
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
        if (getData().length === 0) return;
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
        if (getData().length === 0) return;
        toggleAgent(true);
    }

    function showCanvas() {
        if (getData().length === 0) return;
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
        const data = getData();
        if (!window.LineUpJS || !lineupRoot || data.length === 0) return;
        lineupMgr.restore(dump, data);
    }

    // Brand / Welcome route navigation
    if (headerBrandBtn) {
        headerBrandBtn.addEventListener('click', () => {
            openWelcomeView({ pushHistory: hostManageHistory });
        });
    }
    if (welcomeReturnBtn) {
        welcomeReturnBtn.addEventListener('click', () => {
            leaveWelcomeView({ pushHistory: hostManageHistory });
        });
    }
    if (hostManageHistory) {
        window.addEventListener('popstate', () => {
            if (window.location.pathname === '/welcome') {
                openWelcomeView({ pushHistory: false });
            } else if (getData().length > 0) {
                leaveWelcomeView({ pushHistory: false });
            } else {
                showEmptyState();
            }
        });
    }

    // View switcher button clicks
    if (showLineupBtn) showLineupBtn.addEventListener('click', () => { if (getData().length > 0) showLineup(); });
    if (showGraphicwalkerBtn) showGraphicwalkerBtn.addEventListener('click', () => { if (getData().length > 0) showGraphicWalker(); });
    if (showCanvasBtn) showCanvasBtn.addEventListener('click', () => { if (getData().length > 0) showCanvas(); });
    if (plotsPrimaryBtn) {
        plotsPrimaryBtn.addEventListener('click', () => {
            if (getData().length === 0) return;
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
            if (getData().length > 0) showVega();
            closeAllDropdowns();
        });
    }
    if (plotsItemSankey) {
        plotsItemSankey.addEventListener('click', (e) => {
            e.stopPropagation();
            if (getData().length > 0) showSankey();
            closeAllDropdowns();
        });
    }
    if (plotsItemMermaid) {
        plotsItemMermaid.addEventListener('click', (e) => {
            e.stopPropagation();
            if (getData().length > 0) showMermaid();
            closeAllDropdowns();
        });
    }
    if (plotsItemSanddance) {
        plotsItemSanddance.addEventListener('click', (e) => {
            e.stopPropagation();
            if (getData().length > 0) showSanddance();
            closeAllDropdowns();
        });
    }
    if (showAgentBtn) {
        showAgentBtn.addEventListener('click', () => {
            if (getData().length > 0) {
                toggleAgent();
            }
        });
    }

    // Header Sidebar Toggles
    if (headerSpecToggleBtn) {
        headerSpecToggleBtn.addEventListener('click', () => {
            const panel = studioPanels[currentActiveView];
            if (!panel?.specEl || !panel.setSpecCollapsed) return;
            panel.setSpecCollapsed(!panel.specEl.classList.contains('collapsed'));
            syncChrome();
        });
    }

    if (headerControlsToggleBtn) {
        headerControlsToggleBtn.addEventListener('click', () => {
            const panel = studioPanels[currentActiveView];
            if (!panel?.controlsEl || !panel.setControlsCollapsed) return;
            panel.setControlsCollapsed(!panel.controlsEl.classList.contains('collapsed'));
            syncChrome();
        });
    }

    window.addEventListener('sidebar-collapsed-change', () => {
        syncChrome();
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

    // --- CSV & Excel Import Modal & Parsing ---
    const openImportModal = async (file, opts = {}) => {
        if (!file) return;
        if (isExcelFile(file) && !opts.excelWorkbook) {
            toggleLoading(true);
            await nextPaint();
            try {
                const { workbook, sheetNames } = await readExcelWorkbook(file);
                if (!sheetNames || sheetNames.length === 0) {
                    alert('The Excel workbook contains no sheets.');
                    return;
                }
                const selectedSheet = sheetNames[0];
                const csvFile = excelWorkbookToCsvFile(workbook, selectedSheet, file.name);
                toggleLoading(false);
                await openImportModal(csvFile, {
                    excelWorkbook: workbook,
                    selectedSheet,
                    originalName: file.name
                });
                return;
            } catch (err) {
                console.error('Error reading Excel workbook:', err);
                alert(`Could not read Excel file: ${err.message || err}`);
                return;
            } finally {
                toggleLoading(false);
            }
        }

        pendingFile = file;
        const excelWorkbook = opts.excelWorkbook || null;
        const sheetNames = excelWorkbook?.SheetNames || [];
        const selectedSheet = opts.selectedSheet || sheetNames[0] || '';
        const originalName = opts.originalName || file.name;

        Papa.parse(file, {
            header: true,
            preview: 50,
            skipEmptyLines: true,
            complete: (results) => {
                const columns = results.meta.fields || [];
                const previewRows = results.data || [];

                const sheetRowHtml = sheetNames.length > 1
                    ? `<div class="config-row">
                          <label for="excel-sheet-select">Sheet</label>
                          <select id="excel-sheet-select" class="control-select">
                              ${sheetNames.map(name => `<option value="${escapeHtml(name)}" ${name === selectedSheet ? 'selected' : ''}>${escapeHtml(name)}</option>`).join('')}
                          </select>
                      </div>`
                    : '';

                let html = `
                  <div class="import-config-section">
                      ${sheetRowHtml}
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

                const colValuesMap = {};
                columns.forEach((col, idx) => {
                    const colValues = previewRows.map(r => r?.[col]);
                    colValuesMap[col] = colValues;
                    const detected = detectColumnType(colValues, 'auto');
                    const checkId = `col-check-${idx}`;
                    const firstNonEmpty = colValues.find(v => v !== undefined && v !== null && String(v).trim() !== '');
                    const sampleVal = firstNonEmpty !== undefined ? String(firstNonEmpty) : 'empty';
                    const safeCol = escapeHtml(col);
                    const safeSample = escapeHtml(sampleVal);
                    html += `
                      <div class="column-config" data-column="${safeCol}">
                          <input type="checkbox" id="${checkId}" class="col-select-check" data-column="${safeCol}" checked title="Include this column">
                          <label for="${checkId}" class="column-config-label" title="${safeCol}">
                              <span class="column-name">${safeCol}</span>
                              <span class="column-sample">(${safeSample})</span>
                          </label>
                          <select class="column-type-select control-select" data-column="${safeCol}">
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

                const decimalEl = document.getElementById('csv-decimal');
                if (decimalEl) {
                    decimalEl.addEventListener('change', () => {
                        const dec = decimalEl.value || 'auto';
                        modalBody.querySelectorAll('.column-type-select').forEach(sel => {
                            const col = sel.dataset.column;
                            if (col && colValuesMap[col]) {
                                sel.value = detectColumnType(colValuesMap[col], dec);
                            }
                        });
                    });
                }

                const sheetEl = document.getElementById('excel-sheet-select');
                if (sheetEl && excelWorkbook) {
                    sheetEl.addEventListener('change', async () => {
                        const nextSheet = sheetEl.value;
                        toggleLoading(true);
                        await nextPaint();
                        try {
                            const nextCsvFile = excelWorkbookToCsvFile(excelWorkbook, nextSheet, originalName);
                            toggleLoading(false);
                            await openImportModal(nextCsvFile, {
                                excelWorkbook,
                                selectedSheet: nextSheet,
                                originalName
                            });
                        } catch (err) {
                            console.error('Error switching Excel sheet:', err);
                            alert(`Could not read sheet "${nextSheet}": ${err.message || err}`);
                            toggleLoading(false);
                        }
                    });
                }

                if (importModal) importModal.classList.remove('hidden');
            }
        });
    };

    const processAndRenderData = async (data, datasetName = null, { alreadyInDuckDB = false, skipInitialRender = false } = {}) => {
        const resolvedName = datasetName || getDatasetName() || 'dataset.csv';
        await workbenchState.replaceDataset(data, { datasetName: resolvedName, alreadyInDuckDB });

        if (emptyStateContainer) emptyStateContainer.classList.add('hidden');

        allViewButtons.forEach(btn => {
            if (btn) btn.disabled = false;
        });

        if (resetButton) resetButton.disabled = false;
        if (exportSessionBtn) exportSessionBtn.disabled = false;
        if (exportReportBtn) exportReportBtn.disabled = false;
        dataViewMgr.enable();
        updateDatasetIndicator(resolvedName, data ? data.length : 0);

        sanddanceMgr.updateOptions();
        sankeyMgr.updateColumnOptions();
        mermaidMgr.updateColumnOptions();
        vegaMgr.updateColumnOptions();

        if (sankeyMgr.textEditor) {
            sankeyMgr.textEditor.value = '';
        }
        if (!skipInitialRender) {
            if (mermaidMgr.presetSelect && mermaidMgr.presetSelect.value === 'xychart') {
                mermaidMgr.generateFromData();
            }
            if (!vegaMgr.getSpecText()?.trim()) {
                vegaMgr.loadSensibleDefaults();
            }
        }

        if (data && data.length > 0) {
            agentMgr.renderPreviewTable(data.slice(0, 5));
            agentMgr.refreshCharts?.();
        }

        allViewButtons.forEach(btn => {
            if (btn) btn.disabled = false;
        });

        if (!skipInitialRender && window.LineUpJS && lineupRoot) {
            lineupMgr.render(data);
        }

        if (!skipInitialRender) {
            showLineup();
        }

        canvasMgr.refreshCardBadges?.(getLiveColumns(), validateCardColumns);
        if (!skipInitialRender) {
            autoExploreCtrl.onDatasetLoaded();
        }
        emitHostEvent('dataset-change', {
            name: resolvedName,
            rowCount: data ? data.length : 0,
            columns: getLiveColumns(),
            mutationType: 'replace'
        });
        toggleLoading(false);
    };

    const generateDummyRows = () => {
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
        return data;
    };

    const renderDummyData = () => confirmDatasetReplacement(async () => {
        toggleLoading(true);
        try {
            await processAndRenderData(generateDummyRows(), 'demo_data.csv');
        } catch (err) {
            console.error('Error loading demo data:', err);
            toggleLoading(false);
        }
    });

    const resetView = () => {
        lineupMgr.destroy();

        graphicWalkerMgr.reset();
        sanddanceMgr.reset();
        sankeyMgr.reset();
        mermaidMgr.reset();
        if (typeof vegaMgr.reset === 'function') vegaMgr.reset();
        if (canvasMgr && typeof canvasMgr.reset === 'function') {
            canvasMgr.reset();
        }

        workbenchState.clear();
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

    // Quick action buttons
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

    // Header Dropdown Menus — one shared pattern for Data and Charts.
    // Each trigger toggles its sibling .dropdown-menu via .show; the Charts
    // hub additionally marks its .dropdown-wrapper .open for split-btn styling.
    const allDropdownMenus = [dataDropdownMenu, plotsPopoverMenu];
    const allDropdownButtons = [dataDropdownBtn, plotsMenuToggleBtn];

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
            inspectorDrawer?.open('model');
        });
    }

    if (workspaceMenuTutorialBtn) {
        workspaceMenuTutorialBtn.addEventListener('click', () => {
            closeAllDropdowns();
            inspectorDrawer?.close();
            tutorialOverlay.start(0);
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

            const fileToImport = pendingFile;
            const filename = fileToImport.name || 'dataset.csv';
            pendingFile = null;
            if (importModal) importModal.classList.add('hidden');

            confirmDatasetReplacement(async () => {
                toggleLoading(true);
                await nextPaint();
                try {
                    const { rows, alreadyInDuckDB } = await processFullCSV(fileToImport, { delimiter, decimalSeparator, types, selectedColumns }, toggleLoading);
                    await processAndRenderData(rows, filename, { alreadyInDuckDB });
                } catch (error) {
                    console.error(error);
                    alert('Error processing file');
                    toggleLoading(false);
                }
            });
        });
    }

    if (dummyDataButton) dummyDataButton.addEventListener('click', renderDummyData);

    let pendingConfirmAction = null;
    const resetModalTitleEl = resetConfirmModal?.querySelector('.modal-header h2');
    const resetModalSubEl = resetConfirmModal?.querySelector('.modal-header-subtitle');
    const resetModalPromptEl = resetConfirmModal?.querySelector('.modal-body > p');
    const resetConfirmBtnLabelEl = confirmResetBtn?.querySelector('span');

    const closeResetConfirmModal = () => {
        pendingConfirmAction = null;
        if (resetConfirmModal) resetConfirmModal.classList.add('hidden');
    };

    const openConfirmModal = ({ title, subtitle, promptText, confirmLabel, onConfirm }) => {
        if (dataDropdownMenu) {
            dataDropdownMenu.classList.remove('show');
            if (dataDropdownBtn) dataDropdownBtn.setAttribute('aria-expanded', 'false');
        }
        if (resetConfirmModal) {
            if (resetModalTitleEl) resetModalTitleEl.textContent = title;
            if (resetModalSubEl) resetModalSubEl.textContent = subtitle;
            if (resetModalPromptEl) resetModalPromptEl.textContent = promptText;
            if (resetConfirmBtnLabelEl) resetConfirmBtnLabelEl.textContent = confirmLabel;
            pendingConfirmAction = onConfirm;
            resetConfirmModal.classList.remove('hidden');
        } else if (window.confirm(promptText)) {
            onConfirm();
        }
    };

    function confirmDatasetReplacement(loadAction) {
        if (canvasMgr?.cards?.size > 0) {
            openConfirmModal({
                title: 'Replace Dataset',
                subtitle: 'Loading a new dataset clears Insight Canvas',
                promptText: 'Replace the active dataset? This will clear existing Canvas cards and reset current visual views:',
                confirmLabel: 'Replace & Clear Canvas',
                onConfirm: async () => {
                    canvasMgr.reset?.();
                    await loadAction();
                }
            });
            return;
        }
        loadAction();
    }

    if (resetButton) {
        resetButton.addEventListener('click', () => {
            openConfirmModal({
                title: 'Reset Dataset',
                subtitle: 'Clear workspace and active visualizations',
                promptText: 'Are you sure you want to reset the dataset? This will discard your current working state:',
                confirmLabel: 'Reset Everything',
                onConfirm: resetView
            });
        });
    }
    if (cancelResetConfirmBtn) cancelResetConfirmBtn.addEventListener('click', closeResetConfirmModal);
    if (closeResetConfirmModalBtn) closeResetConfirmModalBtn.addEventListener('click', closeResetConfirmModal);
    if (confirmResetBtn) {
        confirmResetBtn.addEventListener('click', async () => {
            const action = pendingConfirmAction || resetView;
            closeResetConfirmModal();
            await action();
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

    // Global paste handler to import tabular data directly with Ctrl+V / Cmd+V (standalone mode)
    if (hostEnableGlobalPaste) {
        window.addEventListener('paste', (event) => {
            if (hostReadOnly) return;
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
    }

    // Generic Markdown Viewer Modal / Container Loader
    const loadMarkdownIntoBody = async (modalBody, endpoint, label) => {
        if (!modalBody) return;
        modalBody.innerHTML = `
            <div style="display: flex; align-items: center; justify-content: center; padding: 2rem; color: #64748b;">
                <i class="fa-solid fa-spinner fa-spin" style="margin-right: 8px;"></i> Loading ${escapeHtml(label)}...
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
                modalBody.innerHTML = `<pre style="white-space: pre-wrap; font-family: monospace;">${escapeHtml(rawMarkdown)}</pre>`;
            }
        } catch (err) {
            console.error(`Failed to load ${endpoint}:`, err);
            modalBody.innerHTML = `
                <div style="color: #ef4444; padding: 1rem;">
                    <p><b>Error loading content:</b> ${escapeHtml(err.message || String(err))}</p>
                </div>`;
        }
    };

    const setupMarkdownModal = (modalId, bodyId, okBtnId, endpoint, label) => {
        const modal = document.getElementById(modalId);
        const modalBody = document.getElementById(bodyId);
        const okBtn = document.getElementById(okBtnId);
        if (okBtn) okBtn.addEventListener('click', () => modal && modal.classList.add('hidden'));
        return async () => {
            if (!modal) return;
            modal.classList.remove('hidden');
            await loadMarkdownIntoBody(modalBody, endpoint, label);
        };
    };

    // Privacy Policy & Imprint Modals
    const privacyLink = document.getElementById('footer-privacy-link');
    const privacyDivider = document.getElementById('footer-privacy-divider');
    const openPrivacyModal = setupMarkdownModal('privacy-modal', 'privacy-modal-body', 'ok-privacy-modal-btn', '/privacy', 'Datenschutzerklärung');
    if (privacyLink) {
        privacyLink.addEventListener('click', (e) => {
            e.preventDefault();
            openPrivacyModal();
        });
    }

    const imprintLink = document.getElementById('footer-imprint-link');
    const imprintDivider = document.getElementById('footer-imprint-divider');
    const openImprintModal = setupMarkdownModal('imprint-modal', 'imprint-modal-body', 'ok-imprint-modal-btn', '/imprint', 'Imprint');
    if (imprintLink) {
        imprintLink.addEventListener('click', (e) => {
            e.preventDefault();
            openImprintModal();
        });
    }

    // Unified 4-Tab Inspector Drawer (Session | Model | Skills | Docs)
    function setupInspectorDrawer() {
        const drawer = document.getElementById('inspector-drawer');
        const closeBtn = document.getElementById('close-inspector-drawer-btn');
        const okDocsBtn = document.getElementById('ok-docs-modal-btn');
        const iconEl = document.getElementById('inspector-drawer-icon');
        const titleEl = document.getElementById('inspector-drawer-title');
        const subtitleEl = document.getElementById('inspector-drawer-subtitle');
        const docsBody = document.getElementById('docs-modal-body');
        const tabMeta = {
            session: { icon: 'fa-solid fa-clock-rotate-left text-primary-icon-md', title: 'Manage Session', subtitle: 'Export, verify, and restore saved workspace state' },
            model: { icon: 'fa-solid fa-brain text-primary-icon-md', title: 'AI Model Settings', subtitle: 'Configure LLM provider and API access' },
            skills: { icon: 'fa-solid fa-layer-group text-primary-icon-md', title: 'Agent Skills', subtitle: 'Active analysis modules for AI responses' },
            docs: { icon: 'fa-solid fa-book-open text-primary-icon-md', title: 'Documentation', subtitle: 'Features, chart guides, and keyboard tips' }
        };
        let activeTab = 'model';
        let docsLoaded = false;

        const activateTab = (tabName) => {
            const target = tabMeta[tabName] ? tabName : 'model';
            activeTab = target;
            if (!drawer) return;

            drawer.querySelectorAll('.inspector-nav-tab[data-tab]').forEach(btn => {
                btn.classList.toggle('active', btn.dataset.tab === target);
            });
            drawer.querySelectorAll('.inspector-panel[data-panel]').forEach(panel => {
                panel.classList.toggle('hidden', panel.dataset.panel !== target);
            });

            const meta = tabMeta[target];
            if (iconEl) iconEl.className = meta.icon;
            if (titleEl) titleEl.textContent = meta.title;
            if (subtitleEl) subtitleEl.textContent = meta.subtitle;

            const mc = drawer.querySelector('.modal-content');
            if (mc) mc.scrollTop = 0;
            const activePanelBody = drawer.querySelector(`.inspector-panel[data-panel="${target}"] .modal-body`);
            if (activePanelBody) activePanelBody.scrollTop = 0;

            if (target === 'model') settingsMgr.loadSavedSettings();
            else if (target === 'skills') agentMgr.prepareSkillsPanel();
            else if (target === 'session') resetSessionPanelState();
            else if (target === 'docs' && !docsLoaded) {
                docsLoaded = true;
                loadMarkdownIntoBody(docsBody, '/readme', 'documentation');
            }
        };

        const open = (tabName = 'model') => {
            if (!drawer) return;
            drawer.classList.remove('hidden');
            activateTab(tabName);
        };

        const close = () => {
            if (drawer) drawer.classList.add('hidden');
            resetSessionPanelState();
        };

        if (drawer) {
            drawer.querySelectorAll('.inspector-nav-tab[data-tab]').forEach(tab => {
                tab.addEventListener('click', () => activateTab(tab.dataset.tab));
            });
        }
        if (closeBtn) closeBtn.addEventListener('click', close);
        if (okDocsBtn) okDocsBtn.addEventListener('click', close);

        return { open, close, getActiveTab: () => activeTab };
    }

    // Drawer backdrop click & Escape key handling
    document.querySelectorAll('.modal').forEach(m => {
        m.addEventListener('click', (e) => {
            if (e.target === m) {
                if (m === resetConfirmModal) closeResetConfirmModal();
                else if (m.id === 'inspector-drawer') inspectorDrawer?.close();
                else m.classList.add('hidden');
            }
        });
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            closeResetConfirmModal();
            inspectorDrawer?.close();
            document.querySelectorAll('.modal:not(.hidden)').forEach(m => m.classList.add('hidden'));
        }
    });

    document.querySelectorAll('.modal-close-btn, [data-close-drawer]').forEach(btn => {
        btn.addEventListener('click', () => {
            const modal = btn.closest('.modal');
            if (!modal) return;
            if (modal === resetConfirmModal) closeResetConfirmModal();
            else if (modal.id === 'inspector-drawer') inspectorDrawer?.close();
            else modal.classList.add('hidden');
        });
    });

    inspectorDrawer = setupInspectorDrawer();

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
    let sessionCandidateInDuckDB = false;

    function resetSessionPanelState() {
        loadedSessionObj = null;
        sessionCandidateData = null;
        sessionCandidateInDuckDB = false;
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
            const missing = (validation.missingColumns || []).map(c => escapeHtml(c)).join(', ');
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
        // Clear any staged dataset upload from a previously selected session file.
        sessionCandidateData = null;
        sessionCandidateInDuckDB = false;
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
                                Target View: <strong>${escapeHtml(view)}</strong> | Required Columns: <strong>${expCols}</strong> | Saved Rows: <strong>${expRows.toLocaleString()}</strong>
                            </div>
                        </div>
                        <i class="fa-solid fa-circle-check" style="color: #10b981; font-size: 1.2rem;"></i>
                    `;
                    sessionFileInfo.classList.remove('hidden');
                }

                if (sessionDatasetStep) sessionDatasetStep.classList.remove('hidden');

                // Check if current workspace data satisfies session
                const activeData = getData();
                if (activeData && activeData.length > 0) {
                    const validation = validateDatasetForSession(loadedSessionObj, activeData);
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
                            <div>Please upload the CSV dataset with columns: <code>${escapeHtml(cleanCols.slice(0, 6).join(', '))}${cleanCols.length > 6 ? '...' : ''}</code></div>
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
        await nextPaint();
        try {
            let targetFile = file;
            if (isExcelFile(file)) {
                const { workbook, sheetNames } = await readExcelWorkbook(file);
                if (!sheetNames || sheetNames.length === 0) {
                    alert('Uploaded Excel file contains no sheets.');
                    return;
                }
                targetFile = excelWorkbookToCsvFile(workbook, sheetNames[0], file.name);
            }
            const { rows, alreadyInDuckDB } = await processFullCSV(targetFile, { delimiter: '', decimalSeparator: 'auto' }, toggleLoading);
            if (!rows || rows.length === 0) {
                alert('Uploaded dataset is empty or unparseable.');
                toggleLoading(false);
                return;
            }
            sessionCandidateData = rows;
            sessionCandidateInDuckDB = alreadyInDuckDB;
            const validation = validateDatasetForSession(loadedSessionObj, rows);
            renderDatasetValidationResult(validation);
        } catch (err) {
            console.error('Error parsing candidate dataset:', err);
            alert('Failed to parse dataset CSV: ' + err.message);
        } finally {
            toggleLoading(false);
        }
    }

    const buildCurrentSessionObject = () => serializeSession({
        currentData: getData(),
        datasetName: getDatasetName(),
        activeView: currentActiveView,
        activePlotType: typeof lastPlotEngine !== 'undefined' ? lastPlotEngine : null,
        agentOpen: Boolean(agentContainer && !agentContainer.classList.contains('hidden')),
        managers: {
            lineup: lineupMgr,
            graphicWalker: graphicWalkerMgr,
            sanddance: sanddanceMgr,
            sankey: sankeyMgr,
            mermaid: mermaidMgr,
            vega: vegaMgr,
            agent: agentMgr,
            canvas: canvasMgr
        },
        lineupInstance: lineupMgr.getInstance()
    });

    const triggerExportSession = () => {
        try {
            exportSession({
                currentData: getData(),
                datasetName: getDatasetName(),
                activeView: currentActiveView,
                agentOpen: Boolean(agentContainer && !agentContainer.classList.contains('hidden')),
                managers: {
                    lineup: lineupMgr,
                    graphicWalker: graphicWalkerMgr,
                    sanddance: sanddanceMgr,
                    sankey: sankeyMgr,
                    mermaid: mermaidMgr,
                    vega: vegaMgr,
                    agent: agentMgr,
                    canvas: canvasMgr
                },
                lineupInstance: lineupMgr.getInstance()
            });
        } catch (err) {
            showToast(err.message || 'Failed to export session.', 'error');
        }
    };

    if (exportSessionBtn) {
        exportSessionBtn.addEventListener('click', triggerExportSession);
    }

    if (emptyLoadSessionBtn) emptyLoadSessionBtn.addEventListener('click', () => inspectorDrawer?.open('session'));
    if (cancelSessionBtn) cancelSessionBtn.addEventListener('click', () => inspectorDrawer?.close());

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
        applySessionBtn.addEventListener('click', async () => {
            if (!loadedSessionObj) return;
            toggleLoading(true);
            try {
                if (sessionCandidateData && sessionCandidateData.length > 0) {
                    const sessionDatasetName = loadedSessionObj?.datasetSchema?.name || 'session_data.csv';
                    await processAndRenderData(sessionCandidateData, sessionDatasetName, {
                        alreadyInDuckDB: sessionCandidateInDuckDB,
                        skipInitialRender: true
                    });
                }
                const restoreResult = await restoreSessionState(loadedSessionObj, {
                    resetMissingTools: true,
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
                agentMgr.refreshCharts?.();
                canvasMgr.refreshCardBadges?.(getLiveColumns(), validateCardColumns);
                if (restoreResult && !restoreResult.ok) {
                    const failedTools = restoreResult.errors.map(e => e.tool).join(', ');
                    showToast(`Session restored with errors in: ${failedTools}`, 'warning');
                    emitHostEvent('error', { phase: 'restore', errors: restoreResult.errors });
                }
                inspectorDrawer?.close();
            } catch (err) {
                console.error('Error restoring session state:', err);
                showToast('Failed to restore session: ' + (err.message || err), 'error');
                emitHostEvent('error', { phase: 'restore', error: String(err?.message || err) });
            } finally {
                toggleLoading(false);
            }
        });
    }

    // Header Pin View to Canvas & Back-to-Canvas buttons
    if (pinViewToCanvasBtn) {
        pinViewToCanvasBtn.addEventListener('click', () => {
            const data = getData();
            if (data.length === 0) return;
            const liveCols = getLiveColumns();
            const datasetName = getDatasetName();
            const isTable = currentActiveView === 'lineup';
            const isExplorer = currentActiveView === 'graphic-walker' || currentActiveView === 'graphicwalker';
            if (!isTable && !isExplorer) return;

            const state = isTable
                ? (typeof lineupMgr.dumpState === 'function'
                    ? lineupMgr.dumpState()
                    : (lineupMgr.getInstance()?.dump?.() || null))
                : graphicWalkerMgr.exportState();

            const chips = isTable
                ? summarizeLineupDump(state, liveCols)
                : summarizeExplorerState(state, liveCols);
            const previewCols = liveCols.slice(0, 4);
            const visibleTable = isTable
                ? (typeof lineupMgr.getVisibleRows === 'function'
                    ? lineupMgr.getVisibleRows(5)
                    : { rows: data.slice(0, 5), totalVisible: data.length, totalRows: data.length })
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
                : `Visual Explorer snapshot (${data.length.toLocaleString()} rows).`;

            const cardDetail = buildViewLinkSnapshotCard({
                targetView: isTable ? 'table' : 'explorer',
                title: datasetName
                    ? `${datasetName} — ${isTable ? 'Table' : 'Explorer'}`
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
                    datasetName: datasetName || 'Dataset'
                };
                canvasMgr.addCard(cardDetail, { silent: true });
                showToast(`${isTable ? 'Table' : 'Explorer'} view pinned to Canvas`, {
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

    function applyReadOnlyMode(flag) {
        hostReadOnly = Boolean(flag);
        document.body.classList.toggle('is-readonly', hostReadOnly);
        canvasMgr.setReadOnly?.(hostReadOnly);
        [setDataButton, dummyDataButton, resetButton, pinViewToCanvasBtn].forEach(btn => {
            if (btn) btn.disabled = hostReadOnly;
        });
        if (hostReadOnly) {
            dataViewMgr.disable?.();
        } else if (getData().length > 0) {
            dataViewMgr.enable?.();
        }
    }

    // First-class host integration seam (eliminates DOM file-input/blob monkey-patching in wrappers).
    const datavizHost = {
        whenReady: () => bootReadyPromise,
        async loadDataset(rows, { name = 'dataset.csv', resetTools = false, initialView = 'lineup', alreadyInDuckDB = false, skipInitialRender = false } = {}) {
            await bootReadyPromise;
            if (!Array.isArray(rows) || rows.length === 0) {
                throw new Error('Dataset must be a non-empty array of row objects.');
            }
            if (resetTools) {
                lineupMgr.destroy();
                graphicWalkerMgr.reset();
                sanddanceMgr.reset();
                sankeyMgr.reset();
                mermaidMgr.reset();
                vegaMgr.reset?.();
                canvasMgr.reset?.();
            }
            await processAndRenderData(rows, name, { alreadyInDuckDB, skipInitialRender });
            if (!skipInitialRender && initialView) {
                activateViewByName(initialView);
            }
            if (hostReadOnly) applyReadOnlyMode(true);
            return { name, rowCount: rows.length, columns: getLiveColumns() };
        },
        async loadCsvText(csvText, { name = 'dataset.csv', resetTools = false, initialView = 'lineup', skipInitialRender = false } = {}) {
            await bootReadyPromise;
            const file = new File([csvText], name, { type: 'text/csv' });
            const { rows, alreadyInDuckDB } = await processFullCSV(file, { delimiter: '', decimalSeparator: 'auto' }, toggleLoading);
            return this.loadDataset(rows, { name, resetTools, initialView, alreadyInDuckDB, skipInitialRender });
        },
        exportSession() {
            return buildCurrentSessionObject();
        },
        validateSession(session, rows = null) {
            return validateDatasetForSession(session, rows || getData());
        },
        async restoreSession(session, { rows = null, csvText = null, datasetName = null, resetMissingTools = true } = {}) {
            await bootReadyPromise;
            if (csvText) {
                const name = datasetName || session?.datasetSchema?.name || 'dataset.csv';
                await this.loadCsvText(csvText, { name, skipInitialRender: true });
            } else if (rows) {
                const name = datasetName || session?.datasetSchema?.name || 'dataset.csv';
                await this.loadDataset(rows, { name, skipInitialRender: true });
            }
            const result = await restoreSessionState(session, {
                resetMissingTools,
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
            agentMgr.refreshCharts?.();
            canvasMgr.refreshCardBadges?.(getLiveColumns(), validateCardColumns);
            if (session?.agentOpen) toggleAgent(true);
            if (hostReadOnly) applyReadOnlyMode(true);
            return result;
        },
        getCanvasState() {
            return canvasMgr.exportState();
        },
        setCanvasState(canvasState, { activate = false } = {}) {
            canvasMgr.importState(canvasState || { version: 1, viewport: { panX: 0, panY: 0, zoom: 1.0 }, cards: [] });
            canvasMgr.refreshCardBadges?.(getLiveColumns(), validateCardColumns);
            if (activate) activateViewByName('canvas');
            return { ok: true };
        },
        async setActiveView(viewName) {
            activateViewByName(viewName);
            emitHostEvent('view-change', { view: viewName });
        },
        setReadOnly(flag) {
            applyReadOnlyMode(flag);
        },
        async reset() {
            resetView();
            if (window.duckdbEngine) {
                await window.duckdbEngine.clear().catch(() => { });
            }
        },
        on(eventName, handler) {
            const listener = (e) => handler(e.detail);
            hostEventTarget.addEventListener(eventName, listener);
            return () => hostEventTarget.removeEventListener(eventName, listener);
        }
    };
    window.datavizHost = datavizHost;

    // Same-origin postMessage command handler for iframe wrappers.
    window.addEventListener('message', async (event) => {
        if (event.origin !== window.location.origin) return;
        const msg = event.data;
        if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string' || !msg.type.startsWith('dataviz:')) return;
        if (msg.type === 'dataviz:event' || msg.type === 'dataviz:response') return;
        const reply = (ok, data, error = null) => {
            if (event.source && typeof event.source.postMessage === 'function') {
                event.source.postMessage({ type: 'dataviz:response', requestId: msg.requestId, ok, data, error }, event.origin);
            }
        };
        try {
            switch (msg.type) {
                case 'dataviz:load-csv':
                    reply(true, await datavizHost.loadCsvText(msg.csvText, msg.options || {}));
                    break;
                case 'dataviz:restore-session':
                    reply(true, await datavizHost.restoreSession(msg.session, msg.options || {}));
                    break;
                case 'dataviz:export-session':
                    reply(true, datavizHost.exportSession());
                    break;
                case 'dataviz:get-canvas':
                    reply(true, datavizHost.getCanvasState());
                    break;
                case 'dataviz:set-canvas':
                    reply(true, datavizHost.setCanvasState(msg.canvasState, msg.options || {}));
                    break;
                case 'dataviz:set-readonly':
                    datavizHost.setReadOnly(msg.readOnly);
                    reply(true, { readOnly: hostReadOnly });
                    break;
                case 'dataviz:set-view':
                    await datavizHost.setActiveView(msg.view);
                    reply(true, { view: msg.view });
                    break;
                case 'dataviz:reset':
                    await datavizHost.reset();
                    reply(true, { ok: true });
                    break;
                default:
                    reply(false, null, `Unknown command: ${msg.type}`);
            }
        } catch (err) {
            reply(false, null, String(err?.message || err));
        }
    });

    // Initial state
    resetView();
    if (hostReadOnly) applyReadOnlyMode(true);
});
