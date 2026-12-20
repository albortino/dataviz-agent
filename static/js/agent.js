/**
 * Agent Manager Module
 * Handles AI Data Agent communication, local chat persistence, markdown rendering,
 * chart/diagram integration, preview table updates, and fast-path client analytical tools.
 */

import { AGENT_SKILLS_STORAGE_KEY, fetchAgentSkills, getActiveSkills, setActiveSkills, renderSkillsModal } from './agent-skills.js';
import { validateBrowserDirectConnection, runBrowserDirectAgent, executeBrowserTool } from './browser-agent.js';
import { readAgentCanvasMemory, createCanvasToolHandlers } from './auto-explore.js';
import { getLlmConfig } from './settings.js';
import { copyToClipboard, escapeHtml, extractCodeFence, extractStandaloneSvg, isInternalColumn } from './studio-utils.js';
import {
    saveChatHistory as dbSaveChatHistory,
    getChatHistory as dbGetChatHistory,
    listChatHistories,
    deleteChatHistory,
    migrateLegacyChatHistory
} from './storage-db.js';

export const CHAT_STORAGE_KEY = 'ai_agent_chat_history_v1';

export const AGENT_ACTIONS = [
    { id: 'auto-explore', label: 'Auto-Explore', icon: 'fa-wand-magic-sparkles', kind: 'auto-explore', description: 'One-click analysis that writes AGENT notes and Vega charts to Canvas' },
    { id: 'guided-explore', label: 'Guided Explore', icon: 'fa-compass', kind: 'guided-explore', description: 'Hypothesis-driven back-and-forth exploration using Canvas memory' },
    { id: 'summarize', label: 'Summarize dataset', icon: 'fa-chart-pie', prompt: 'Summarize this dataset: row count, key columns, and top distributions', description: 'Overview of row count, columns, and key distributions' },
    { id: 'audit', label: 'Data quality audit', icon: 'fa-magnifying-glass-chart', prompt: 'Audit this data: check for missing values, unexpected outliers, or skewed distributions', description: 'Check for missing values, outliers, and skewed distributions' },
    { id: 'recommend-charts', label: 'Recommend best charts', icon: 'fa-chart-line', prompt: 'Recommend the top 3 most insightful visualizations for this dataset', description: 'Suggest the top 3 visualizations for this dataset' }
];

const THINKING_STATUS_MESSAGES = [
    'Reviewing your question...',
    'Reading dataset schema...',
    'Checking Canvas working memory...',
    'Forming hypotheses...',
    'Planning next SQL check...',
    'Evaluating key columns...',
    'Checking distributions...',
    'Looking for notable segments...',
    'Weighing possible explanations...',
    'Checking for data anomalies...',
    'Deciding which chart fits best...',
    'Verifying numbers...',
    'Cross-checking earlier notes...',
    'Thinking through edge cases...',
    'Synthesizing findings...',
    'Keeping response concise...',
    'Preparing Canvas updates...',
    'Checking if more detail is needed...',
    'Refining takeaway...',
    'Almost ready...'
];

const TOOL_STATUS_LABELS = {
    execute_sql: 'Running SQL query',
    audit_dataset: 'Auditing data quality',
    summarize_dataset: 'Summarizing dataset',
    get_statistics: 'Computing statistics',
    calculate_correlation: 'Checking correlations',
    calculate_sum: 'Summing column values',
    calculate_mean: 'Calculating average',
    list_columns: 'Listing columns',
    propose_column: 'Drafting derived column',
    create_canvas_text_card: 'Writing AGENT note on Canvas',
    create_canvas_vega_card: 'Plotting chart on Canvas',
    update_canvas_text_card: 'Updating AGENT note on Canvas'
};

function formatToolStatus(toolNames = '') {
    const names = String(toolNames).split(',').map(s => s.trim()).filter(Boolean);
    if (names.length === 0) return 'Working on next step...';
    const labels = [...new Set(names.map(n => TOOL_STATUS_LABELS[n] || `Running ${n}`))];
    return labels.join(' · ');
}

function hasInlineVegaValues(vegaSpec) {
    if (!vegaSpec) return false;
    try {
        const parsed = typeof vegaSpec === 'string' ? JSON.parse(vegaSpec) : vegaSpec;
        return Array.isArray(parsed?.data?.values) && parsed.data.values.length > 0;
    } catch {
        return false;
    }
}

const CHART_TYPES = {
    mermaid: {
        title: 'Mermaid Diagram',
        icon: 'fa-code-fork',
        cardClass: '',
        copyTitle: 'Copy Mermaid Syntax',
        openTitle: 'Open in Charts',
        render: async (targetEl, code) => {
            if (!code || !window.mermaid) return;
            const { svg } = await window.mermaid.render(`svg-${targetEl.id}`, code);
            targetEl.innerHTML = svg;
        },
        open: (mgr, code, chartId) => mgr.onOpenMermaid(code, chartId)
    },
    vega: {
        title: 'Vega Chart',
        icon: 'fa-chart-line',
        cardClass: 'chat-vega-card',
        copyTitle: 'Copy Vega-Lite JSON',
        openTitle: 'Open in Charts',
        render: async (targetEl, specString, mgr) => {
            if (!specString || !window.vegaEmbed) return;
            let spec = typeof specString === 'string' ? JSON.parse(specString) : specString;
            spec = JSON.parse(JSON.stringify(spec));

            if (!spec.data || !spec.data.values || spec.data.values.length === 0) {
                const current = mgr.getData() || [];
                const fallbackData = targetEl._cachedData || [];
                const values = current.length > 0 ? current : fallbackData;
                if (!values || values.length === 0) {
                    targetEl.innerHTML = '<div class="chat-rendering-notice"><i class="fa-solid fa-database"></i> Load dataset or demo data to view chart</div>';
                    return;
                }
                spec.data = { values };
            }

            const isCompound = Boolean(spec.hconcat || spec.vconcat || spec.concat || spec.facet || spec.repeat);
            if (!isCompound) {
                // Scale chart width to 100% of the bubble container so it never squashes
                const containerW = targetEl.clientWidth || targetEl.parentElement?.clientWidth || 360;
                const availableW = Math.max(260, Math.floor(containerW - 20));
                spec.width = availableW;
                if (Array.isArray(spec.layer)) {
                    spec.layer.forEach(l => { if (l.width) delete l.width; });
                }
                if (!spec.height || (typeof spec.height === 'number' && spec.height < 180)) {
                    spec.height = 240;
                }
                spec.autosize = { type: 'fit-x', contains: 'padding' };
            }

            const rowCount = Array.isArray(spec.data?.values) ? spec.data.values.length : 0;
            targetEl.innerHTML = '';
            await window.vegaEmbed(targetEl, spec, {
                actions: false,
                renderer: rowCount > 2000 ? 'canvas' : 'svg',
                mode: 'vega-lite'
            });
        },
        open: (mgr, spec, chartId) => mgr.onOpenVega(spec, chartId)
    }
};

export class AgentManager {
    constructor(options = {}) {
        this.getData = options.getData || (() => []);
        this.getDatasetName = options.getDatasetName || null;
        this.onOpenMermaid = options.onOpenMermaid || (() => { });
        this.onOpenVega = options.onOpenVega || (() => { });
        this.onStartAutoExplore = options.onStartAutoExplore || null;
        this.getCanvasManager = options.getCanvasManager || null;
        this.onSwitchToCanvas = options.onSwitchToCanvas || null;
        this.isAutoExploreRunning = options.isAutoExploreRunning || null;
        this.onOpenInspector = typeof options.onOpenInspector === 'function' ? options.onOpenInspector : null;
        this.onCloseInspector = typeof options.onCloseInspector === 'function' ? options.onCloseInspector : null;
        this.onApplyColumn = typeof options.onApplyColumn === 'function' ? options.onApplyColumn : null;
        this.agentAvailable = false;
        this.isChatBusy = false;
        this.guidedExploreActive = false;
        this.guidedCanvasSwitched = false;
        this.activeModel = 'Unknown';
        this._chatHistoryCache = null;
        this.currentChatId = 'default';
        try {
            this.currentChatId = localStorage.getItem('ai_agent_active_chat_id') || 'default';
        } catch (e) { }

        // DOM elements
        this.container = document.getElementById('agent-container');
        this.chatInput = document.getElementById('chat-input');
        this.sendBtn = document.getElementById('chat-send-btn');
        this.chatClearBtn = document.getElementById('chat-clear-btn');
        this.chatHistoryBtn = document.getElementById('chat-history-btn');
        this.chatHistoryPanel = document.getElementById('chat-history-panel');
        this.chatHistoryCloseBtn = document.getElementById('chat-history-close-btn');
        this.chatHistoryList = document.getElementById('chat-history-list');
        this.messagesContainer = document.getElementById('chat-messages');
        this.previewEl = document.getElementById('agent-data-preview');
        this.previewWrapper = document.getElementById('agent-preview-wrapper');
        this.previewHeaderBar = document.getElementById('agent-preview-header-bar');
        this.togglePreviewBtn = document.getElementById('agent-toggle-preview-btn');
        this.toggleIcon = document.getElementById('agent-toggle-icon');
        this.dataCountBadge = document.getElementById('agent-data-count-badge');
        this.errorMessage = '';
        this.skillsBtn = document.getElementById('agent-skills-btn');
        this.actionsBtn = document.getElementById('agent-actions-btn');
        this.actionsLabel = document.getElementById('agent-actions-label');
        this.actionsMenu = document.getElementById('agent-actions-menu');
        this.skillsLabel = document.getElementById('agent-skills-label');
        this.skillsList = document.getElementById('agent-skills-list');
        this.skillsConfirmBtn = document.getElementById('confirm-agent-skills-btn');
        this.skillsCancelBtn = document.getElementById('cancel-agent-skills-btn');
        this.allSkills = [];
    }

    async init() {
        this.bindEvents();
        this.initPreviewCollapseState();
        try {
            await migrateLegacyChatHistory();
            const stored = await dbGetChatHistory(this.currentChatId);
            if (Array.isArray(stored)) {
                this._chatHistoryCache = stored;
            } else if (this.currentChatId !== 'default') {
                const defStored = await dbGetChatHistory('default');
                if (Array.isArray(defStored)) {
                    this._chatHistoryCache = defStored;
                    this.currentChatId = 'default';
                    try {
                        localStorage.setItem('ai_agent_active_chat_id', 'default');
                    } catch (e) { }
                } else {
                    this._chatHistoryCache = [];
                }
            } else {
                this._chatHistoryCache = [];
            }
        } catch (e) {
            console.warn("Failed to migrate/load chat history from storage-db:", e);
            this._chatHistoryCache = [];
        }
        if (this.messagesContainer) {
            this.messagesContainer.innerHTML = '';
        }
        this.renderStoredMessages();
        this.syncLocalStatus();
        this.initSkills();
    }

    async initSkills() {
        this.allSkills = await fetchAgentSkills();
        this.updateSkillsLabel();
    }

    updateSkillsLabel() {
        if (!this.skillsLabel || !this.allSkills.length) return;
        const activeCount = getActiveSkills(this.allSkills).length;
        this.skillsLabel.textContent = `Skills (${activeCount})`;
    }

    prepareSkillsPanel() {
        if (!this.skillsList) return;
        renderSkillsModal(this.skillsList, this.allSkills, getActiveSkills(this.allSkills));
    }

    openSkillsModal() {
        this.prepareSkillsPanel();
        this.onOpenInspector?.('skills');
    }

    closeSkillsModal(save = false) {
        if (save && this.skillsList) {
            const activeIds = Array.from(this.skillsList.querySelectorAll('input[data-skill-id]:checked'))
                .map(input => input.dataset.skillId);
            setActiveSkills(activeIds);
        }
        this.updateSkillsLabel();
        this.onCloseInspector?.();
    }

    updateOnlineChip() {
        const chip = document.getElementById('agent-online-chip');
        if (!chip) return;
        if (this._isCheckingAvailability) {
            chip.textContent = 'Connecting...';
            chip.className = 'copilot-status-chip connecting';
            chip.title = 'Validating model connection...';
            return;
        }
        if (this.agentAvailable) {
            chip.textContent = 'Ready';
            chip.className = 'copilot-status-chip';
            chip.title = `Ready (${this.activeModel || 'LLM Agent'})`;
        } else {
            chip.textContent = 'Offline';
            chip.className = 'copilot-status-chip offline';
            chip.title = this.errorMessage || 'Agent offline';
        }
    }

    /**
     * Synchronizes readiness indicators purely from saved config and server defaults without live network pings.
     */
    syncLocalStatus(serverSettings) {
        if (serverSettings !== undefined) {
            this.serverSettings = serverSettings;
        }
        const cfg = getLlmConfig(this.serverSettings || {});
        const isLocal = cfg.baseUrl.includes('localhost') || cfg.baseUrl.includes('127.0.0.1');
        const hasServerKey = !cfg.directBrowser && Boolean(this.serverSettings?.has_server_key);
        this.isDirectBrowser = cfg.directBrowser;
        this.usesServerKey = !cfg.apiKey && hasServerKey;
        this.activeModel = cfg.model || this.serverSettings?.default_model || 'LLM Agent';
        this.agentAvailable = Boolean(cfg.apiKey || isLocal || hasServerKey);
        this.errorMessage = this.agentAvailable
            ? ''
            : 'No API Key configured. Please enter your API key in Settings.';
        this._isCheckingAvailability = false;
        this.updateOnlineChip();
        this.updateUIState();
        return this.agentAvailable;
    }

    async checkAvailability(timeout = 6000) {
        const statusMsg = document.getElementById('agent-status-msg');
        const { apiKey, baseUrl, model: userModel, apiVersion, directBrowser: isDirectBrowser } = getLlmConfig(this.serverSettings || {});
        this.isDirectBrowser = isDirectBrowser;

        this._isCheckingAvailability = true;
        this.updateOnlineChip();

        if (statusMsg) {
            statusMsg.classList.remove('agent-error-state');
            statusMsg.innerHTML = `<i class="fa-solid fa-spinner fa-spin text-primary-icon"></i> Checking API key and agent connection...`;
        }

        try {
            if (isDirectBrowser) {
                try {
                    const res = await validateBrowserDirectConnection({
                        apiKey,
                        baseUrl,
                        model: userModel,
                        apiVersion,
                        timeout
                    });
                    this.agentAvailable = Boolean(res.valid);
                    this.activeModel = res.model || userModel || 'LLM Agent';
                    this.errorMessage = res.error || '';
                    this.usesServerKey = false;
                } catch (e) {
                    this.agentAvailable = false;
                    this.errorMessage = e.message || 'Direct connection validation error';
                }
                return this.agentAvailable;
            }

            const controller = new AbortController();
            const id = setTimeout(() => controller.abort(), timeout);
            try {
                const resp = await fetch('/validate_key', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        api_key: apiKey || undefined,
                        base_url: baseUrl || undefined,
                        model: userModel || undefined,
                        api_version: apiVersion || undefined
                    }),
                    signal: controller.signal
                });
                clearTimeout(id);

                if (!resp.ok) {
                    this.agentAvailable = false;
                    this.errorMessage = `Server returned error (${resp.status})`;
                } else {
                    const data = await resp.json();
                    this.agentAvailable = Boolean(data.valid);
                    this.activeModel = data.model || userModel || 'LLM Agent';
                    this.errorMessage = data.error || '';
                    this.usesServerKey = Boolean(data.uses_server_key);
                }
            } catch (e) {
                clearTimeout(id);
                this.agentAvailable = false;
                this.errorMessage = e.name === 'AbortError'
                    ? 'API key validation timed out'
                    : (e.message || 'Cannot reach backend server');
            }
            return this.agentAvailable;
        } finally {
            this._isCheckingAvailability = false;
            this.updateOnlineChip();
            this.updateUIState();
        }
    }

    async checkStatusLazy(force = false) {
        if (force) {
            this._lastHealthCheckTime = Date.now();
            return await this.checkAvailability();
        }
        return this.syncLocalStatus();
    }

    openSettingsModal() {
        this.onOpenInspector?.('model');
    }

    buildNoApiKeyHtml() {
        return '<div class="markdown-content"><p><b>No API Key configured.</b> Please open <a href="#" id="agent-chat-settings-link" class="agent-settings-link">Settings (⚙️)</a> and enter your API key to use the AI Agent.</p></div>';
    }

    renderNoApiKeyNotice(targetEl) {
        if (!targetEl) return;
        targetEl.innerHTML = this.buildNoApiKeyHtml();
        const link = targetEl.querySelector('#agent-chat-settings-link');
        if (link) {
            link.addEventListener('click', (e) => {
                e.preventDefault();
                this.openSettingsModal();
            });
        }
    }

    /** Return true when a browser-direct API key or local endpoint URL is configured. */
    hasBrowserApiKey() {
        const cfg = getLlmConfig(this.serverSettings || {});
        let apiKey = cfg.apiKey;
        let baseUrl = cfg.baseUrl;

        if (!apiKey && typeof document !== 'undefined') {
            apiKey = (document.getElementById('ai-api-key')?.value || '').trim();
        }
        if (!baseUrl && typeof document !== 'undefined') {
            baseUrl = (
                document.getElementById('ai-adv-base-url')?.value ||
                document.getElementById('ai-base-url')?.value ||
                ''
            ).trim();
        }

        const isLocal = baseUrl.includes('localhost') || baseUrl.includes('127.0.0.1');
        return Boolean(apiKey || isLocal);
    }

    /** Return true when either a browser key, local endpoint, or server-configured key is available. */
    hasAvailableLlm() {
        if (this.hasBrowserApiKey()) return true;
        const cfg = getLlmConfig(this.serverSettings || {});
        if (cfg.directBrowser) return false;
        return Boolean(this.usesServerKey || this.agentAvailable || this.serverSettings?.has_server_key);
    }

    setChatBusy(isBusy) {
        this.isChatBusy = Boolean(isBusy);
        if (this.chatInput) this.chatInput.disabled = isBusy;
        if (this.sendBtn) this.sendBtn.disabled = isBusy;
        if (!isBusy) {
            if (this.chatInput) this.chatInput.focus();
            this.scrollChatToBottom();
        }
    }

    syncGuidedModeUI() {
        if (this.actionsBtn) {
            this.actionsBtn.classList.toggle('is-active', this.guidedExploreActive);
            this.actionsBtn.title = this.guidedExploreActive
                ? 'Guided Explore active — click to switch action or None'
                : 'Select an agent action';
            const icon = this.actionsBtn.querySelector('i:first-child');
            if (icon) {
                icon.className = this.guidedExploreActive ? 'fa-solid fa-compass' : 'fa-solid fa-bolt';
            }
        }
        if (this.actionsLabel) {
            this.actionsLabel.textContent = this.guidedExploreActive ? 'Guided Explore' : 'Actions';
        }
        this.renderActionsMenu();
    }

    renderActionsMenu() {
        if (!this.actionsMenu) return;
        const noneSelected = !this.guidedExploreActive;
        const itemsHtml = [
            `<button type="button" class="chat-action-item ${noneSelected ? 'is-selected' : ''}" role="menuitem" data-action-id="none" title="Standard Q&amp;A chat without Canvas exploration mode">
                <i class="fa-regular fa-comment action-item-icon" aria-hidden="true"></i>
                <span>None (Regular chat)</span>
                ${noneSelected ? '<i class="fa-solid fa-check action-item-check" aria-hidden="true"></i>' : ''}
            </button>`,
            '<div class="chat-action-divider" role="separator"></div>',
            ...AGENT_ACTIONS.map(a => {
                const isSelected = a.id === 'guided-explore' && this.guidedExploreActive;
                return `<button type="button" class="chat-action-item ${isSelected ? 'is-selected' : ''}" role="menuitem" data-action-id="${escapeHtml(a.id)}" title="${escapeHtml(a.description)}">
                    <i class="fa-solid ${escapeHtml(a.icon)} action-item-icon" aria-hidden="true"></i>
                    <span>${escapeHtml(a.label)}</span>
                    ${isSelected ? '<i class="fa-solid fa-check action-item-check" aria-hidden="true"></i>' : ''}
                </button>`;
            })
        ];
        this.actionsMenu.innerHTML = itemsHtml.join('');
    }

    toggleActionsMenu(forceOpen = null) {
        if (!this.actionsMenu || !this.actionsBtn) return;
        const open = forceOpen !== null ? forceOpen : this.actionsMenu.classList.contains('hidden');
        if (open) this.renderActionsMenu();
        this.actionsMenu.classList.toggle('hidden', !open);
        this.actionsBtn.setAttribute('aria-expanded', String(open));
    }

    runAgentAction(actionId) {
        if (actionId === 'none') {
            this.exitGuidedExplore();
            this.chatInput?.focus();
            return;
        }
        const action = AGENT_ACTIONS.find(a => a.id === actionId);
        if (!action) return;

        const typedPrompt = this.chatInput?.value?.trim() || '';
        if (action.kind === 'auto-explore') {
            if (this.chatInput && typedPrompt) this.chatInput.value = '';
            this.onStartAutoExplore?.(typedPrompt);
            return;
        }
        if (action.kind === 'guided-explore') {
            if (this.chatInput && typedPrompt) this.chatInput.value = '';
            this.startGuidedExplore(typedPrompt);
            return;
        }
        if (action.prompt) {
            if (this.guidedExploreActive) this.exitGuidedExplore();
            if (this.chatInput) this.chatInput.value = '';
            this.handleSend(action.prompt);
        }
    }

    exitGuidedExplore() {
        this.guidedExploreActive = false;
        this.guidedCanvasSwitched = false;
        this.syncGuidedModeUI();
    }

    appendSystemNotice(text) {
        if (!this.messagesContainer) return;
        const notice = document.createElement('div');
        notice.className = 'message agent';
        const wrap = document.createElement('div');
        wrap.className = 'markdown-content';
        const p = document.createElement('p');
        p.textContent = text;
        wrap.appendChild(p);
        notice.appendChild(wrap);
        this.messagesContainer.appendChild(notice);
        this.scrollChatToBottom();
    }

    startGuidedExplore(initialPrompt = '') {
        if (this.isChatBusy) return;
        if (this.isAutoExploreRunning?.()) {
            this.appendSystemNotice('Auto-Explore is currently running. Wait for it to finish or cancel it first.');
            return;
        }
        if (!this.hasAvailableLlm()) {
            this.openSettingsModal();
            return;
        }
        this.guidedExploreActive = true;
        this.guidedCanvasSwitched = false;
        this.syncGuidedModeUI();

        const focus = String(initialPrompt || '').trim();
        if (!focus) {
            const openingQuestion = "What would you like to analyze, or what hypothesis do you want to test? (Or reply 'explore freely' to let me propose an angle.)";
            this.appendSystemNotice(openingQuestion);
            const history = this.getChatHistory();
            history.push({ role: 'agent', content: openingQuestion, timestamp: Date.now() });
            this.saveChatHistory(history);
            this.chatInput?.focus();
            return;
        }
        this.handleSend(focus);
    }

    getWelcomeMessageHtml() {
        const modelBadge = this.activeModel || 'LLM Agent';
        const userModel = getLlmConfig(this.serverSettings || {}).model;
        const isFreeModel = userModel.toLowerCase().includes(':free') || this.activeModel?.toLowerCase().includes(':free');
        const freeModelDisclaimer = isFreeModel ? `
            <div class="chat-free-model-notice">
                <i class="fa-solid fa-circle-info" aria-hidden="true"></i>
                <span>
                    <strong>Free Model:</strong> You are using a free model via OpenRouter. Prompts and responses
                    may be <strong>logged and used for training</strong> by the model provider.
                    Do not share sensitive or personal data.
                    <a href="/privacy#4" target="_blank" rel="noopener">Privacy Policy</a>
                </span>
            </div>
        ` : '';
        return `
        <div class="agent-welcome">
            <div class="agent-welcome-header">
                <p class="agent-welcome-badge">${escapeHtml(modelBadge)}</p>
            </div>
            ${freeModelDisclaimer}
            <p class="agent-welcome-desc">
                Ask questions about your data, generate interactive charts, or inspect statistics. Click a starter or type below:
            </p>
            <div class="agent-prompt-chips">
                ${AGENT_ACTIONS.map(a => a.kind
                    ? `<button type="button" class="agent-prompt-chip agent-starter-btn" data-action="${escapeHtml(a.kind)}" title="${escapeHtml(a.description)}">
                        <i class="fa-solid ${escapeHtml(a.icon)}" aria-hidden="true"></i><span>${escapeHtml(a.label)}</span>
                    </button>`
                    : `<button type="button" class="agent-prompt-chip" data-prompt="${escapeHtml(a.prompt)}" title="${escapeHtml(a.description)}">
                        <i class="fa-solid ${escapeHtml(a.icon)}" aria-hidden="true"></i><span>${escapeHtml(a.label)}</span>
                    </button>`
                ).join('')}
            </div>
        </div>
        `;
    }

    updateUIState() {
        this.updateOnlineChip();
        const statusMsg = document.getElementById('agent-status-msg');
        if (!statusMsg) return;
        if (!this.isChatBusy) this.setChatBusy(false);

        if (!this.agentAvailable) {
            const err = escapeHtml(this.errorMessage || 'No valid API key configured or provider unreachable.');
            statusMsg.classList.add('agent-error-state');
            statusMsg.innerHTML = `<b>Agent Error:</b> ${err} <a href="#" id="agent-open-settings-link" class="agent-settings-link">Open Settings</a>`;
            const link = document.getElementById('agent-open-settings-link');
            if (link) {
                link.addEventListener('click', (e) => {
                    e.preventDefault();
                    this.openSettingsModal();
                });
            }
        } else {
            statusMsg.classList.remove('agent-error-state');
            statusMsg.innerHTML = this.getWelcomeMessageHtml();
        }
    }

    renderPreviewTable(data) {
        if (!this.previewEl) return;
        if (!data || data.length === 0) {
            this.previewEl.innerHTML = '<p class="agent-empty-hint">No data returned.</p>';
            if (this.dataCountBadge) this.dataCountBadge.textContent = '0 rows';
            return;
        }
        const keys = Object.keys(data[0]);
        if (this.dataCountBadge) {
            this.dataCountBadge.textContent = `${data.length} preview row${data.length === 1 ? '' : 's'} (${keys.length} cols)`;
        }
        let html = '<table class="agent-table"><thead><tr>';
        keys.forEach(k => html += `<th>${escapeHtml(k)}</th>`);
        html += '</tr></thead><tbody>';
        data.forEach(row => {
            html += '<tr>' + keys.map(k => `<td>${row[k] !== null && row[k] !== undefined ? escapeHtml(String(row[k])) : ''}</td>`).join('') + '</tr>';
        });
        html += '</tbody></table>';
        this.previewEl.innerHTML = html;
    }

    resetPreview() {
        if (this.previewEl) {
            this.previewEl.innerHTML = '<p style="color: #64748b; font-style: italic; font-size: 0.8rem; margin: 0.5rem 0;">Dataframe state will appear here...</p>';
        }
        if (this.dataCountBadge) {
            this.dataCountBadge.textContent = '0 rows';
        }
    }

    setPreviewCollapsed(collapsed) {
        if (!this.previewWrapper) return;
        if (collapsed) {
            this.previewWrapper.classList.add('collapsed');
            if (this.toggleIcon) this.toggleIcon.className = 'fa-solid fa-chevron-up';
            if (this.toggleLabel) this.toggleLabel.textContent = 'Expand';
            if (this.togglePreviewBtn) this.togglePreviewBtn.title = 'Expand Live Data State';
        } else {
            this.previewWrapper.classList.remove('collapsed');
            if (this.toggleIcon) this.toggleIcon.className = 'fa-solid fa-chevron-down';
            if (this.toggleLabel) this.toggleLabel.textContent = 'Collapse';
            if (this.togglePreviewBtn) this.togglePreviewBtn.title = 'Collapse Live Data State';
        }
        try {
            localStorage.setItem('agent_preview_collapsed', collapsed ? 'true' : 'false');
        } catch (e) { }
    }

    togglePreview() {
        if (!this.previewWrapper) return;
        const isCollapsed = this.previewWrapper.classList.contains('collapsed');
        this.setPreviewCollapsed(!isCollapsed);
    }

    initPreviewCollapseState() {
        try {
            const savedState = localStorage.getItem('agent_preview_collapsed');
            this.setPreviewCollapsed(savedState !== 'false');
        } catch (e) {
            this.setPreviewCollapsed(true);
        }
    }

    saveChatHistory(history) {
        this._chatHistoryCache = history;
        try {
            dbSaveChatHistory(this.currentChatId || 'default', history).catch(storageErr => {
                console.warn("Failed to save chat history to storage-db:", storageErr);
            });
        } catch (err) {
            console.error("Failed to initiate chat history save:", err);
        }
    }

    getChatHistory() {
        if (this._chatHistoryCache !== null) {
            return this._chatHistoryCache;
        }
        try {
            const raw = localStorage.getItem(CHAT_STORAGE_KEY);
            if (raw) {
                this._chatHistoryCache = JSON.parse(raw);
                return this._chatHistoryCache;
            }
        } catch (err) { }

        dbGetChatHistory(this.currentChatId || 'default').then(dbHist => {
            if (Array.isArray(dbHist) && this._chatHistoryCache === null) {
                this._chatHistoryCache = dbHist;
            }
        }).catch(() => {});

        return [];
    }

    renderMarkdownSafe(text) {
        if (!text) return '';
        try {
            if (window.marked && window.DOMPurify) {
                // Protect approximation tildes (e.g. ~32%, ~2.4M) from being parsed as strikethrough del tags
                const sanitizedText = text.replace(/(^|[\s\(\[\{])~([0-9\$\€\£\.\,\+\-])/g, '$1≈$2');
                const parsed = marked.parse(sanitizedText, { breaks: true, gfm: true });
                return DOMPurify.sanitize(parsed);
            }
        } catch (e) {
            console.warn("Markdown parse error, falling back:", e);
        }
        const div = document.createElement('div');
        div.textContent = text;
        return `<p>${div.innerHTML}</p>`;
    }

    scrollChatToBottom(smooth = true) {
        if (!this.messagesContainer) return;
        setTimeout(() => {
            this.messagesContainer.scrollTo({
                top: this.messagesContainer.scrollHeight,
                behavior: smooth ? 'smooth' : 'auto'
            });
        }, 30);
    }

    renderPlotCard(imgDataUrl, index = 1, code = '', cardId = null, metadata = null) {
        const id = cardId || `plot-card-${Date.now()}-${index}`;
        const hasCode = Boolean(code && code.trim());
        const isSampled = Boolean(metadata && metadata.isSampled);
        const totalRows = metadata && metadata.totalRows ? metadata.totalRows : 0;
        const warningHtml = isSampled ? `
          <div class="chat-sampling-warning"><i class="fa-solid fa-triangle-exclamation"></i> <strong>Sampled Data:</strong> Displaying 5,000 of ${totalRows.toLocaleString()} rows. Summary totals should be queried via aggregate SQL.</div>` : '';
        const safeId = escapeHtml(id);
        const safeImgUrl = (typeof imgDataUrl === 'string' && /^(?:data:image\/|https?:\/\/|\/)/.test(imgDataUrl.trim()))
            ? escapeHtml(imgDataUrl.trim())
            : '';
        return `
        <div class="chat-plot-card" id="${safeId}">
          <div class="chat-plot-header">
            <span><i class="fa-solid fa-chart-line text-primary-icon"></i>Matplotlib Chart ${index > 1 ? '#' + index : ''}</span>
            <div class="chat-mermaid-actions">
              <button class="button icon-button chat-pin-chart-btn" id="pin-${safeId}" title="Pin plot to Canvas">
                <i class="fa-solid fa-thumbtack"></i> Pin
              </button>
              ${hasCode ? `
              <button class="button icon-button chat-edit-code-btn" id="toggle-code-${safeId}" data-card-id="${safeId}" title="View & Edit Python Code">
                <i class="fa-solid fa-code"></i> Edit Code
              </button>` : ''}
              <a href="${safeImgUrl}" download="plot-${Date.now()}.png" class="button icon-button chat-save-btn" title="Download PNG">
                <i class="fa-solid fa-download"></i> Save
              </a>
            </div>
          </div>
          ${warningHtml}
          <div class="chat-plot-body">
            <img src="${safeImgUrl}" id="img-${safeId}" class="chat-plot-img" alt="Matplotlib generated chart" title="Click to view full image in new tab">
          </div>
          ${hasCode ? `
          <div class="chat-plot-code-tray" id="tray-${safeId}" style="display: none;">
            <div class="chat-plot-code-tray-header">
              <span class="chat-plot-code-badge"><i class="fa-brands fa-python"></i> Python Sandbox</span>
              <button class="button icon-button" id="copy-code-${safeId}" title="Copy Code"><i class="fa-regular fa-copy"></i> Copy</button>
            </div>
            <textarea class="chat-plot-code-editor" id="editor-${safeId}" spellcheck="false">${escapeHtml(code)}</textarea>
            <div class="chat-plot-code-feedback" id="feedback-${safeId}" style="display: none;"></div>
            <div class="chat-plot-code-toolbar">
              <span class="chat-plot-code-hint"><kbd>⌘</kbd>+<kbd>Enter</kbd> to run</span>
              <div class="chat-plot-code-actions">
                <button class="button button-primary chat-plot-run-btn" id="run-${safeId}">
                  <i class="fa-solid fa-play"></i> Run Code
                </button>
              </div>
            </div>
          </div>` : ''}
        </div>`;
    }

    extractCodeBlocksFromLogs(logs) {
        if (!Array.isArray(logs)) return [];
        const blocks = [];
        for (const log of logs) {
            if (typeof log === 'string' && (log.includes("execute_python_code") || log.includes("generate_python_chart"))) {
                // Match greedily to the final ')' so Python code containing parentheses isn't truncated.
                const match = log.match(/(?:execute_python_code|generate_python_chart)\((\{[\s\S]*\})\)\s*$/);
                if (match) {
                    try {
                        const parsed = JSON.parse(match[1]);
                        const code = parsed.python_code || parsed.code || parsed.script;
                        if (code) blocks.push(code);
                    } catch (e) { }
                }
            }
        }
        return blocks;
    }

    setupPlotCard(cardId, messageTimestamp, plotIndex, metadata = null) {
        const cardEl = document.getElementById(cardId);
        if (cardEl && metadata) {
            cardEl._plotMetadata = metadata;
        }
        const toggleBtn = document.getElementById(`toggle-code-${cardId}`);
        const tray = document.getElementById(`tray-${cardId}`);
        const editor = document.getElementById(`editor-${cardId}`);
        const runBtn = document.getElementById(`run-${cardId}`);
        const copyBtn = document.getElementById(`copy-code-${cardId}`);
        const feedbackEl = document.getElementById(`feedback-${cardId}`);
        const imgEl = document.getElementById(`img-${cardId}`);
        const pinBtn = document.getElementById(`pin-${cardId}`);

        if (imgEl) {
            imgEl.addEventListener('click', () => {
                if (imgEl.src) window.open(imgEl.src, '_blank', 'noopener');
            });
        }

        if (pinBtn) {
            pinBtn.onclick = () => {
                const currentDatasetName = (typeof this.getDatasetName === 'function' ? this.getDatasetName() : null) || window.currentDatasetName || 'dataset.csv';
                const currentImg = imgEl ? imgEl.src : '';
                const currentCode = editor ? editor.value : '';

                window.dispatchEvent(new CustomEvent('dataviz:pin-card', {
                    detail: {
                        type: 'plot',
                        title: `Matplotlib Chart ${plotIndex !== undefined ? '#' + (plotIndex + 1) : ''}`.trim(),
                        payload: {
                            image: currentImg,
                            dataUrl: currentImg,
                            code: currentCode
                        },
                        source: { origin: 'agent', datasetName: currentDatasetName, timestamp: Date.now() }
                    }
                }));
            };
        }

        if (!tray || !editor || !runBtn) return;

        if (toggleBtn) {
            toggleBtn.addEventListener('click', () => {
                const isOpen = tray.style.display !== 'none';
                tray.style.display = isOpen ? 'none' : 'flex';
                toggleBtn.classList.toggle('active', !isOpen);
                if (!isOpen) {
                    editor.focus();
                }
            });
        }

        if (copyBtn) {
            copyBtn.addEventListener('click', () => {
                const sqlQuery = cardEl?._plotMetadata?.sql;
                const currentCode = editor.value;
                if (sqlQuery) {
                    const selfContainedScript = `import duckdb
import pandas as pd
import seaborn as sns
import matplotlib.pyplot as plt

# Query active dataset from DuckDB
con = duckdb.connect()
# Register local data table or replace with your CSV path:
# con.register('dataset', pd.read_csv('your_dataset.csv'))
df = con.execute("""${sqlQuery}""").df()

# Plotting script
${currentCode}

plt.tight_layout()
plt.show()`;
                    copyToClipboard(selfContainedScript, copyBtn);
                } else {
                    copyToClipboard(currentCode, copyBtn);
                }
            });
        }

        editor.addEventListener('keydown', (e) => {
            if (e.key === 'Tab') {
                e.preventDefault();
                const start = editor.selectionStart;
                const end = editor.selectionEnd;
                editor.value = editor.value.substring(0, start) + "    " + editor.value.substring(end);
                editor.selectionStart = editor.selectionEnd = start + 4;
            } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                runBtn.click();
            }
        });

        runBtn.addEventListener('click', async () => {
            const currentCode = editor.value.trim();
            if (!currentCode) return;

            const originalBtnHtml = runBtn.innerHTML;
            runBtn.disabled = true;
            runBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Running...';
            if (feedbackEl) {
                feedbackEl.style.display = 'none';
                feedbackEl.className = 'chat-plot-code-feedback';
                feedbackEl.innerHTML = '';
            }

            try {
                let renderData = [];
                const boundSql = cardEl?._plotMetadata?.sql;
                if (boundSql && window.duckdbEngine && window.duckdbEngine.isReady()) {
                    const rows = await window.duckdbEngine.queryRows(boundSql);
                    if (rows && rows.length > 5000) {
                        renderData = rows.slice(0, 5000);
                        if (cardEl._plotMetadata) {
                            cardEl._plotMetadata.isSampled = true;
                            cardEl._plotMetadata.totalRows = rows.length;
                        }
                    } else {
                        renderData = rows || [];
                        if (cardEl._plotMetadata) {
                            cardEl._plotMetadata.isSampled = false;
                            cardEl._plotMetadata.totalRows = renderData.length;
                        }
                    }
                } else {
                    const data = (this.getData && this.getData()) || [];
                    renderData = data.slice(0, 1000);
                }

                const resp = await fetch('/execute_code', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        code: currentCode,
                        data: renderData
                    })
                });

                if (!resp.ok) {
                    const errData = await resp.json().catch(() => ({}));
                    throw new Error(errData.detail || `Server returned ${resp.status}`);
                }

                const result = await resp.json();
                const isError = Boolean(result.error || (result.output && (result.output.includes("Execution error:") || result.output.startsWith("Error:"))));
                const hasImages = Array.isArray(result.images) && result.images.length > 0;

                if (isError || !hasImages) {
                    const errText = result.error || result.output || 'No chart was produced by the code.';
                    feedbackEl.className = 'chat-plot-code-feedback error';
                    feedbackEl.style.display = 'block';
                    feedbackEl.innerHTML = `
                        <div class="chat-plot-code-error-box">
                          <div class="chat-plot-code-error-msg"><i class="fa-solid fa-triangle-exclamation"></i> ${escapeHtml(errText)}</div>
                          <button class="chat-plot-ask-fix-btn" id="ask-fix-${cardId}">
                            <i class="fa-solid fa-wand-magic-sparkles"></i> Ask Agent to Fix
                          </button>
                        </div>
                    `;
                    const fixBtn = document.getElementById(`ask-fix-${cardId}`);
                    if (fixBtn) {
                        fixBtn.addEventListener('click', () => {
                            this.askAgentToFix(currentCode, errText);
                        });
                    }
                } else {
                    const newImgUrl = result.images[0];
                    if (imgEl) {
                        imgEl.src = newImgUrl;
                    }
                    const downloadBtn = document.querySelector(`#${cardId} .chat-save-btn`);
                    if (downloadBtn) {
                        downloadBtn.href = newImgUrl;
                    }

                    if (cardEl && cardEl._plotMetadata) {
                        cardEl._plotMetadata.code = currentCode;
                    }

                    const lintNotes = (result.output && result.output.includes("LINT [")) ? result.output : null;
                    if (lintNotes) {
                        feedbackEl.className = 'chat-plot-code-feedback warning';
                        feedbackEl.style.display = 'block';
                        feedbackEl.innerHTML = `<div><i class="fa-solid fa-triangle-exclamation"></i> <b>Chart updated with linter notices:</b><pre class="chat-plot-code-error-msg">${escapeHtml(lintNotes)}</pre></div>`;
                    } else {
                        feedbackEl.className = 'chat-plot-code-feedback success';
                        feedbackEl.style.display = 'block';
                        feedbackEl.innerHTML = `<span><i class="fa-solid fa-check"></i> Chart updated successfully.</span>`;
                        setTimeout(() => {
                            if (feedbackEl.classList.contains('success')) {
                                feedbackEl.style.display = 'none';
                            }
                        }, 3000);
                    }

                    this.updatePlotInHistory(messageTimestamp, plotIndex, currentCode, newImgUrl);
                }
            } catch (err) {
                feedbackEl.className = 'chat-plot-code-feedback error';
                feedbackEl.style.display = 'block';
                feedbackEl.innerHTML = `
                    <div class="chat-plot-code-error-box">
                      <div class="chat-plot-code-error-msg"><i class="fa-solid fa-triangle-exclamation"></i> Execution failed: ${escapeHtml(err.message || String(err))}</div>
                      <button class="chat-plot-ask-fix-btn" id="ask-fix-${cardId}">
                        <i class="fa-solid fa-wand-magic-sparkles"></i> Ask Agent to Fix
                      </button>
                    </div>
                `;
                const fixBtn = document.getElementById(`ask-fix-${cardId}`);
                if (fixBtn) {
                    fixBtn.addEventListener('click', () => {
                        this.askAgentToFix(currentCode, err.message || String(err));
                    });
                }
            } finally {
                runBtn.disabled = false;
                runBtn.innerHTML = originalBtnHtml;
            }
        });
    }

    askAgentToFix(code, errorMsg) {
        const query = `Please fix this Python chart code which produced an error:\n\n\`\`\`python\n${code}\n\`\`\`\n\nError:\n${errorMsg}`;
        if (this.chatInput) {
            this.chatInput.value = query;
            this.handleSend();
        }
    }

    updatePlotInHistory(messageTimestamp, plotIndex, code, newImageUrl) {
        if (!messageTimestamp) return;
        try {
            const history = this.getChatHistory();
            const msg = history.find(m => m.timestamp === messageTimestamp);
            if (msg) {
                if (Array.isArray(msg.plots) && msg.plots[plotIndex]) {
                    msg.plots[plotIndex] = {
                        ...msg.plots[plotIndex],
                        image: newImageUrl,
                        code
                    };
                }
                if (Array.isArray(msg.images) && msg.images[plotIndex] !== undefined) {
                    msg.images[plotIndex] = newImageUrl;
                }
                if (Array.isArray(msg.codeBlocks)) {
                    msg.codeBlocks[plotIndex] = code;
                }
                this.saveChatHistory(history);
            }
        } catch (e) {
            console.warn("Failed to update plot in localStorage:", e);
        }
    }

    renderToolLogs(logs) {
        if (!Array.isArray(logs) || logs.length === 0) return '';
        const logItems = logs.map(l =>
            `<div class="chat-tool-log-item">${escapeHtml(l)}</div>`
        ).join('');
        return `<details class="chat-tool-logs-details"><summary class="chat-tool-logs-summary">View Tool Execution Steps (${logs.length})</summary>${logItems}</details>`;
    }

    renderChartCard(type, chartId) {
        const conf = CHART_TYPES[type];
        if (!conf) return '';
        const cardClass = conf.cardClass ? ` ${conf.cardClass}` : '';
        const bodyClass = type === 'vega' ? 'chat-vega-body' : 'chat-mermaid-body';
        return `
        <div class="chat-mermaid-card${cardClass}" id="card-${chartId}" data-chart-id="${chartId}" data-chart-type="${type}">
          <div class="chat-mermaid-header">
            <span><i class="fa-solid ${conf.icon} chat-mermaid-title-icon"></i>${conf.title}</span>
            <div class="chat-mermaid-actions">
              <button class="button icon-button chat-pin-chart-btn" id="pin-${chartId}" title="Pin to Canvas"><i class="fa-solid fa-thumbtack" aria-hidden="true"></i> Pin</button>
              <button class="button icon-button" id="copy-${chartId}" title="${conf.copyTitle}"><i class="fa-regular fa-copy"></i> Copy</button>
              <button class="button icon-button" id="open-${chartId}" title="${conf.openTitle}"><i class="fa-solid fa-arrow-up-right-from-square"></i> Open</button>
            </div>
          </div>
          <div class="${bodyClass}" id="${chartId}">
            <div class="chat-rendering-notice">Rendering ${conf.title.toLowerCase()}...</div>
          </div>
        </div>`;
    }

    mountChartCard(chartId, type, content, data = null) {
        const conf = CHART_TYPES[type];
        if (!conf || !content) return;

        const copyBtn = document.getElementById(`copy-${chartId}`);
        if (copyBtn) {
            copyBtn.onclick = () => copyToClipboard(content, copyBtn);
        }

        const openBtn = document.getElementById(`open-${chartId}`);
        if (openBtn) {
            openBtn.onclick = () => conf.open(this, content, chartId);
        }

        const pinBtn = document.getElementById(`pin-${chartId}`);
        if (pinBtn) {
            pinBtn.onclick = () => {
                const currentDatasetName = (typeof this.getDatasetName === 'function' ? this.getDatasetName() : null) || window.currentDatasetName || 'dataset.csv';

                if (type === 'vega') {
                    let specObj = content;
                    if (typeof content === 'string') {
                        try {
                            specObj = JSON.parse(content);
                        } catch (e) {
                            specObj = {};
                        }
                    }
                    const specCopy = JSON.parse(JSON.stringify(specObj || {}));
                    const hasInlineValues = Array.isArray(specCopy.data?.values) && specCopy.data.values.length > 0;
                    const title = (specCopy && typeof specCopy.title === 'string' ? specCopy.title : null) || 'Vega-Lite Chart';
                    const payload = hasInlineValues ? { spec: specCopy } : { spec: specCopy, dataRef: 'active-dataset' };

                    window.dispatchEvent(new CustomEvent('dataviz:pin-card', {
                        detail: {
                            type: 'vega',
                            title,
                            payload,
                            source: { origin: 'agent', datasetName: currentDatasetName, timestamp: Date.now() }
                        }
                    }));
                } else if (type === 'mermaid') {
                    const targetEl = document.getElementById(chartId);
                    const svgEl = targetEl ? targetEl.querySelector('svg') : null;
                    const svgString = svgEl ? extractStandaloneSvg(svgEl) : '';

                    window.dispatchEvent(new CustomEvent('dataviz:pin-card', {
                        detail: {
                            type: 'mermaid',
                            title: 'Mermaid Diagram',
                            payload: { code: content, svgString },
                            source: { origin: 'agent', datasetName: currentDatasetName, timestamp: Date.now() }
                        }
                    }));
                }
            };
        }

        setTimeout(async () => {
            const targetEl = document.getElementById(chartId);
            if (!targetEl) return;
            if (data && Array.isArray(data) && data.length > 0) {
                targetEl._cachedData = data;
            }
            try {
                await conf.render(targetEl, content, this);
            } catch (e) {
                console.warn(`${conf.title} render error:`, e);
                targetEl.innerHTML = `<div class="chat-diagram-render-error">${escapeHtml(conf.title)} rendering error: ${escapeHtml(e.message || String(e))}</div>`;
            }
            this.scrollChatToBottom();
        }, 50);
    }

    updateChart(chartId, newContent) {
        if (!chartId || !newContent) return false;
        const bodyEl = document.getElementById(chartId);
        const cardEl = document.getElementById(`card-${chartId}`) || bodyEl?.closest('.chat-mermaid-card');
        if (!bodyEl || !cardEl) return false;

        const type = cardEl.getAttribute('data-chart-type') || (chartId.includes('vega') ? 'vega' : 'mermaid');
        const activeData = (type === 'vega' && this.getData) ? (this.getData() || []).slice(0, 300) : null;
        bodyEl.innerHTML = `<div class="chat-rendering-notice">Updating diagram...</div>`;
        this.mountChartCard(chartId, type, newContent, activeData);

        const history = this.getChatHistory();
        for (const item of history) {
            if (item.mermaidId === chartId || item.chartId === chartId) {
                item.mermaidCode = newContent;
                break;
            }
            if (item.vegaId === chartId) {
                item.vegaSpec = newContent;
                if (activeData) item.vegaData = activeData;
                break;
            }
        }
        this.saveChatHistory(history);
        cardEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        return true;
    }

    renderUserMessageContent({ content, mermaidCode = null, chartId = null, vegaSpec = null, vegaId = null }) {
        const textHtml = `<div class="user-message-text">${escapeHtml(content).replace(/\n/g, '<br>')}</div>`;
        const mermaidHtml = (mermaidCode && chartId) ? this.renderChartCard('mermaid', chartId) : '';
        const vegaHtml = (vegaSpec && vegaId) ? this.renderChartCard('vega', vegaId) : '';
        return `${textHtml}${mermaidHtml}${vegaHtml}`;
    }

    appendUserChartMessage(type, content) {
        const conf = CHART_TYPES[type];
        if (!conf || !content) return;

        const timestamp = Date.now();
        const chartId = `user-${type}-${timestamp}-${Math.floor(Math.random() * 1000)}`;
        const fenceTag = type === 'mermaid' ? 'mermaid' : 'vega-lite';
        const promptLabel = `Here is the ${conf.title} I created in the workbench:`;
        const rawContent = `${promptLabel}\n\`\`\`${fenceTag}\n${content}\n\`\`\``;
        const activeData = (type === 'vega' && this.getData) ? (this.getData() || []).slice(0, 300) : null;

        const uMsg = document.createElement('div');
        uMsg.className = 'message user has-chart';
        uMsg.innerHTML = this.renderUserMessageContent({
            content: promptLabel,
            mermaidCode: type === 'mermaid' ? content : null,
            chartId: type === 'mermaid' ? chartId : null,
            vegaSpec: type === 'vega' ? content : null,
            vegaId: type === 'vega' ? chartId : null
        });
        this.messagesContainer.appendChild(uMsg);

        this.mountChartCard(chartId, type, content, activeData);

        const history = this.getChatHistory();
        history.push({
            role: 'user',
            content: rawContent,
            timestamp: timestamp,
            mermaidCode: type === 'mermaid' ? content : null,
            mermaidId: type === 'mermaid' ? chartId : null,
            vegaSpec: type === 'vega' ? content : null,
            vegaId: type === 'vega' ? chartId : null,
            vegaData: activeData
        });
        this.saveChatHistory(history);

        const cardEl = document.getElementById(`card-${chartId}`);
        if (cardEl) cardEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    appendChartCard(type, content) {
        return this.appendUserChartMessage(type, content);
    }

    buildConversationMessages() {
        const history = this.getChatHistory();
        const messages = [];

        for (const item of history) {
            const role = item.role === 'user' ? 'user' : 'assistant';
            let content = item.content || '';

            if (item.mermaidCode && !content.includes('```mermaid')) {
                content += `\n\`\`\`mermaid\n${item.mermaidCode}\n\`\`\``;
            } else if (item.vegaSpec && !content.includes('```vega')) {
                content += `\n\`\`\`vega-lite\n${item.vegaSpec}\n\`\`\``;
            }

            messages.push({ role, content });
        }

        return messages;
    }

    renderMermaidCard(chartId) { return this.renderChartCard('mermaid', chartId); }
    renderVegaCard(chartId) { return this.renderChartCard('vega', chartId); }
    initMermaidDiagram(chartId, code) { this.mountChartCard(chartId, 'mermaid', code); }
    initVegaDiagram(chartId, spec, data = null) { this.mountChartCard(chartId, 'vega', spec, data); }
    setupVegaButtons(chartId, specString, data = null) { this.mountChartCard(chartId, 'vega', specString, data); }
    setupMermaidButtons(chartId, code) { this.mountChartCard(chartId, 'mermaid', code); }

    renderColumnProposalCard(proposal) {
        if (!proposal || !proposal.valid) return '';
        const resolvedName = escapeHtml(proposal.resolvedName || 'new_column');
        const sanitizedExpr = escapeHtml(proposal.sanitizedExpr || '');
        const inferredType = escapeHtml(proposal.inferredType || 'CALCULATED');
        const renameNote = proposal.wasRenamed ? `
            <div class="proposal-rename-note">
                <i class="fa-solid fa-triangle-exclamation"></i>
                <span>Collision detected: auto-incremented to <b>${resolvedName}</b></span>
            </div>` : '';

        // 3-row diff mini-table showing context columns alongside newly calculated values
        let diffTableHtml = '';
        if (Array.isArray(proposal.previewRows) && proposal.previewRows.length > 0) {
            const sampleRows = proposal.previewRows.slice(0, 3);
            const allKeys = Object.keys(sampleRows[0] || {});
            const otherCols = allKeys.filter(k => k !== proposal.resolvedName).slice(0, 2);
            const displayCols = [...otherCols, proposal.resolvedName];

            const headerThs = displayCols.map(col => {
                const isNew = col === proposal.resolvedName;
                return `<th class="${isNew ? 'new-col-header' : ''}">${escapeHtml(col)}${isNew ? ' (new)' : ''}</th>`;
            }).join('');

            const bodyTrs = sampleRows.map(row => {
                const tds = displayCols.map(col => {
                    const isNew = col === proposal.resolvedName;
                    const val = row[col] !== undefined && row[col] !== null ? String(row[col]) : 'NULL';
                    return `<td class="${isNew ? 'new-col-cell' : ''}">${escapeHtml(val)}</td>`;
                }).join('');
                return `<tr>${tds}</tr>`;
            }).join('');

            diffTableHtml = `
                <div class="proposal-diff-table-container">
                    <table class="proposal-diff-table">
                        <thead><tr>${headerThs}</tr></thead>
                        <tbody>${bodyTrs}</tbody>
                    </table>
                </div>
            `;
        }

        const isApplied = Boolean(proposal.applied);
        const buttonHtml = isApplied
            ? `<button class="button applied" disabled><i class="fa-solid fa-check"></i> Applied to dataset</button>`
            : `<button class="button primary apply-column-btn" data-col="${resolvedName}" data-expr="${sanitizedExpr}"><i class="fa-solid fa-table-columns"></i> Apply to active dataset</button>`;

        return `
            <div class="column-proposal-card">
                <div class="proposal-card-header">
                    <div class="proposal-col-title">
                        <i class="fa-solid fa-table-columns text-primary-icon"></i>
                        <span>${resolvedName}</span>
                        <span class="proposal-type-badge">${inferredType}</span>
                    </div>
                    ${renameNote}
                </div>
                <div class="proposal-formula-pill">
                    <span class="proposal-formula-label">SQL:</span><code>${sanitizedExpr}</code>
                </div>
                ${diffTableHtml}
                <div class="proposal-card-actions">
                    ${buttonHtml}
                </div>
            </div>
        `;
    }

    renderAgentMessageContent({ content, images = [], codeBlocks = [], plots = [], mermaidCode = null, chartId = null, vegaSpec = null, vegaId = null, logs = [], proposals = [] }) {
        let finalPlots = plots;
        if ((!finalPlots || finalPlots.length === 0) && Array.isArray(images) && images.length > 0) {
            finalPlots = images.map((img, idx) => ({
                id: `plot-${Date.now()}-${idx}`,
                image: img,
                code: (codeBlocks && codeBlocks[idx]) || ''
            }));
        }
        const plotsHtml = (finalPlots || []).map((p, idx) => this.renderPlotCard(p.image, idx + 1, p.code, p.id, p.metadata)).join('');
        const mermaidHtml = (mermaidCode && chartId) ? this.renderMermaidCard(chartId) : '';
        const vegaHtml = (vegaSpec && vegaId) ? this.renderVegaCard(vegaId) : '';
        const logsHtml = this.renderToolLogs(logs);
        const proposalsHtml = (proposals || []).map(p => this.renderColumnProposalCard(p)).join('');

        const pinBtnHtml = content ? `
            <button class="chat-msg-pin-btn button icon-button" title="Pin finding to Canvas">
                <i class="fa-solid fa-thumbtack"></i>
            </button>` : '';

        return `
            ${pinBtnHtml}
            <div class="markdown-content">${this.renderMarkdownSafe(content)}</div>
            ${proposalsHtml}
            ${plotsHtml}
            ${mermaidHtml}
            ${vegaHtml}
            ${logsHtml}
        `;
    }

    ensureWelcomeMessage() {
        if (!this.messagesContainer) return;
        if (document.getElementById('agent-status-msg')) return;
        const welcome = document.createElement('div');
        welcome.className = 'message agent';
        welcome.id = 'agent-status-msg';
        welcome.innerHTML = this.getWelcomeMessageHtml();
        if (typeof this.messagesContainer.prepend === 'function') {
            this.messagesContainer.prepend(welcome);
        } else if (typeof this.messagesContainer.insertBefore === 'function') {
            this.messagesContainer.insertBefore(welcome, this.messagesContainer.firstChild || null);
        } else {
            this.messagesContainer.appendChild?.(welcome);
        }
    }

    renderStoredMessages() {
        const history = this.getChatHistory();
        if (!history || history.length === 0) {
            this.ensureWelcomeMessage();
            return;
        }

        const statusMsg = document.getElementById('agent-status-msg');
        if (statusMsg) statusMsg.remove();

        history.forEach(item => {
            if (item.role === 'user') {
                const uMsg = document.createElement('div');
                const chartId = item.mermaidId || (item.mermaidCode ? `hist-mermaid-${item.timestamp || Date.now()}-${Math.floor(Math.random() * 1000)}` : null);
                const vegaId = item.vegaId || (item.vegaSpec ? `hist-vega-${item.timestamp || Date.now()}-${Math.floor(Math.random() * 1000)}` : null);
                uMsg.className = (chartId || vegaId) ? 'message user has-chart' : 'message user';

                if (chartId || vegaId) {
                    const promptText = (item.content || '').split('\n```')[0].trim() || 'Shared chart from workbench:';
                    uMsg.innerHTML = this.renderUserMessageContent({
                        content: promptText,
                        mermaidCode: item.mermaidCode,
                        chartId: chartId,
                        vegaSpec: item.vegaSpec,
                        vegaId: vegaId
                    });
                    this.messagesContainer.appendChild(uMsg);
                    if (item.mermaidCode && chartId) this.mountChartCard(chartId, 'mermaid', item.mermaidCode);
                    if (item.vegaSpec && vegaId) this.mountChartCard(vegaId, 'vega', item.vegaSpec, item.vegaData || null);
                } else {
                    uMsg.textContent = item.content;
                    this.messagesContainer.appendChild(uMsg);
                }
            } else if (item.role === 'agent') {
                const aMsg = document.createElement('div');
                const chartId = item.mermaidId || (item.mermaidCode ? `hist-mermaid-${Date.now()}-${Math.floor(Math.random() * 1000)}` : null);
                const vegaId = item.vegaId || (item.vegaSpec ? `hist-vega-${Date.now()}-${Math.floor(Math.random() * 1000)}` : null);
                aMsg.className = (chartId || vegaId) ? 'message agent has-chart' : 'message agent';

                let itemPlots = item.plots;
                if (!itemPlots || itemPlots.length === 0) {
                    let codeBlocks = item.codeBlocks;
                    if ((!codeBlocks || codeBlocks.length === 0) && item.logs) {
                        codeBlocks = this.extractCodeBlocksFromLogs(item.logs);
                    }

                    itemPlots = (item.images || []).map((img, idx) => ({
                        id: `hist-plot-${item.timestamp || Date.now()}-${idx}`,
                        image: img,
                        code: (codeBlocks && codeBlocks[idx]) || '',
                        metadata: null
                    }));
                }

                aMsg._rawContent = item.content;
                const aTimestamp = item.timestamp || Date.now();
                aMsg.dataset.timestamp = aTimestamp;
                aMsg.id = `msg_${aTimestamp}`;
                aMsg.innerHTML = this.renderAgentMessageContent({
                    content: item.content,
                    plots: itemPlots,
                    mermaidCode: item.mermaidCode,
                    chartId: chartId,
                    vegaSpec: item.vegaSpec,
                    vegaId: vegaId,
                    logs: item.logs,
                    proposals: item.proposals || []
                });
                this.messagesContainer.appendChild(aMsg);

                if (item.mermaidCode && chartId) {
                    this.initMermaidDiagram(chartId, item.mermaidCode);
                }
                if (item.vegaSpec && vegaId) {
                    this.initVegaDiagram(vegaId, item.vegaSpec, item.vegaData || null);
                }

                itemPlots.forEach((p, idx) => {
                    this.setupPlotCard(p.id, item.timestamp, idx, p.metadata);
                });
            }
        });
        this.scrollChatToBottom(false);
    }


    async handleSend(overrideText = null) {
        const hasOverride = typeof overrideText === 'string' && overrideText.trim().length > 0;
        const text = hasOverride ? overrideText.trim() : this.chatInput?.value?.trim();
        if (!text || this.chatInput?.disabled || this.isChatBusy) return;
        if (this.isAutoExploreRunning?.()) {
            this.appendSystemNotice('Auto-Explore is currently running on the Canvas. Please wait for it to finish or cancel it first.');
            return;
        }

        const data = this.getData() || [];

        // User Message Element
        const userMsg = document.createElement('div');
        userMsg.className = 'message user';
        userMsg.textContent = text;
        this.messagesContainer.appendChild(userMsg);

        // Agent Placeholder Element
        const agentMsg = document.createElement('div');
        agentMsg.className = 'message agent';
        agentMsg.innerHTML = '<div class="chat-analyzing-indicator"><i class="fa-solid fa-spinner fa-spin text-primary-icon"></i><span>Analyzing data and executing tools...</span></div>';
        this.messagesContainer.appendChild(agentMsg);
        this.scrollChatToBottom();

        if (!hasOverride && this.chatInput) {
            this.chatInput.value = '';
        }
        this.setChatBusy(true);

        const history = this.getChatHistory();
        history.push({ role: 'user', content: text, timestamp: Date.now() });
        this.saveChatHistory(history);

        if (!data || data.length === 0) {
            agentMsg.innerHTML = '<div class="markdown-content"><p>Please upload a CSV or generate demo data first so I can analyze it!</p></div>';
            this.setChatBusy(false);
            return;
        }

        const {
            apiKey: rawApiKey,
            baseUrl: rawBaseUrl,
            model: rawModel,
            apiVersion: rawApiVersion,
            directBrowser: isDirectBrowser
        } = getLlmConfig(this.serverSettings || {});
        const apiKey = rawApiKey || undefined;
        const baseUrl = rawBaseUrl || undefined;
        const model = rawModel || undefined;
        const apiVersion = rawApiVersion || undefined;

        // Client-side quick response check & SQL execution via DuckDB-Wasm (skipped in Guided Explore)
        const lowerText = text.toLowerCase().trim();
        let clientAnswer = null;
        let clientLog = null;

        const looksLikeSql = /^(?:select\b[\s\S]+\bfrom\b|with\b[\s\S]+\bselect\b)/i.test(lowerText);
        if (!this.guidedExploreActive && looksLikeSql && window.duckdbEngine && window.duckdbEngine.isReady()) {
            try {
                const maxChatRows = 200;
                const rows = await window.duckdbEngine.queryRows(text.trim(), maxChatRows + 1);
                if (rows && rows.length > 0) {
                    const clipped = rows.length > maxChatRows;
                    const shown = clipped ? rows.slice(0, maxChatRows) : rows;
                    const label = clipped ? `showing first ${maxChatRows}+ rows` : `${shown.length} rows`;
                    clientAnswer = `### SQL Query Result (${label})\n\`\`\`json\n${JSON.stringify(shown, null, 2)}\n\`\`\``;
                    clientLog = `DuckDB-Wasm Engine: ${text.trim()}`;
                } else {
                    clientAnswer = `### SQL Query Executed (DuckDB-Wasm)\n0 rows returned.`;
                    clientLog = `DuckDB-Wasm Engine: ${text.trim()}`;
                }
            } catch (sqlErr) {
                // Fall through to the LLM if this looked like a natural-language question starting with "Select".
                clientAnswer = null;
                clientLog = `DuckDB-Wasm direct SQL skipped: ${sqlErr.message}`;
            }
        } else if (/^(columns|list columns|what are the columns|show columns)\??$/i.test(lowerText)) {
            const cols = data && data.length > 0 ? Object.keys(data[0]).filter(c => !isInternalColumn(c)) : [];
            clientAnswer = cols.length > 0 ? `Columns: ${cols.join(', ')}` : 'No columns found';
            clientLog = `Client-Side Tool: listColumns() -> ${clientAnswer}`;
        } else if (/^(info|dataset info|get info|describe dataset|shape)\??$/i.test(lowerText)) {
            const cols = data && data.length > 0 ? Object.keys(data[0]).filter(c => !isInternalColumn(c)) : [];
            clientAnswer = cols.length > 0
                ? `\`\`\`text\nShape: ${data.length} rows × ${cols.length} columns\nColumns: ${cols.join(', ')}\n\`\`\``
                : `\`\`\`text\nEmpty dataset\n\`\`\``;
            clientLog = `Client-Side Tool: getInfo()`;
        }

        if (clientAnswer) {
            agentMsg._rawContent = clientAnswer;
            agentMsg.innerHTML = this.renderAgentMessageContent({
                content: clientAnswer,
                logs: [clientLog]
            });
            const updatedHistory = this.getChatHistory();
            updatedHistory.push({
                role: 'agent',
                content: clientAnswer,
                logs: [clientLog],
                timestamp: Date.now()
            });
            this.saveChatHistory(updatedHistory);
            this.agentAvailable = true;
            this.updateOnlineChip();
            this.setChatBusy(false);
            return;
        }

        const isLocal = baseUrl && (baseUrl.includes('localhost') || baseUrl.includes('127.0.0.1'));
        if (!apiKey && !isLocal && !this.agentAvailable && !this.usesServerKey) {
            this.renderNoApiKeyNotice(agentMsg);
            this.setChatBusy(false);
            return;
        }

        try {
            const hasDuckDB = window.duckdbEngine && window.duckdbEngine.isReady();
            const totalRowCount = hasDuckDB ? await window.duckdbEngine.getRowCount() : data.length;
            const datasetProfile = hasDuckDB ? await window.duckdbEngine.summarizeDataset() : null;
            const previewData = data.slice(0, 50);

            const conversationMessages = this.buildConversationMessages();
            let chatPayload = {
                message: text,
                messages: conversationMessages,
                data: previewData,
                row_count: totalRowCount,
                dataset_profile: datasetProfile,
                api_key: apiKey || undefined,
                base_url: baseUrl || undefined,
                model: model || undefined,
                api_version: apiVersion || undefined,
                active_skills: this.allSkills.length ? getActiveSkills(this.allSkills) : undefined
            };

            let result = null;
            let currentLogs = [];
            let collectedProposals = [];
            let collectedPlots = [];

            if (isDirectBrowser || this.guidedExploreActive) {
                if (isDirectBrowser && !apiKey && (!baseUrl || (!baseUrl.includes('localhost') && !baseUrl.includes('127.0.0.1')))) {
                    this.renderNoApiKeyNotice(agentMsg);
                    this.setChatBusy(false);
                    return;
                }

                const baseSkills = this.allSkills.length ? getActiveSkills(this.allSkills) : ['dataviz', 'data-audit'];
                const activeSkills = this.guidedExploreActive
                    ? [...new Set([...baseSkills, 'guided-explore'])]
                    : (this.allSkills.length ? baseSkills : undefined);
                const canvasMgr = this.guidedExploreActive ? this.getCanvasManager?.() : null;
                const canvasMemory = (this.guidedExploreActive && canvasMgr)
                    ? readAgentCanvasMemory(canvasMgr).text
                    : '';
                const canvasTools = (this.guidedExploreActive && canvasMgr)
                    ? createCanvasToolHandlers(canvasMgr, {
                        onCardWritten: () => {
                            if (!this.guidedCanvasSwitched) {
                                this.guidedCanvasSwitched = true;
                                this.onSwitchToCanvas?.();
                            }
                        }
                    })
                    : null;

                let statusIdx = 0;
                const renderStatus = (label, iconClass = 'fa-spinner fa-spin') => {
                    agentMsg.innerHTML = `<div class="chat-analyzing-indicator"><i class="fa-solid ${iconClass} text-primary-icon"></i><span>${escapeHtml(label)}</span></div>`;
                    this.scrollChatToBottom();
                };
                renderStatus(this.guidedExploreActive ? THINKING_STATUS_MESSAGES[0] : 'Connecting directly to LLM from browser...');
                const thinkingTimer = setInterval(() => {
                    statusIdx = (statusIdx + 1) % THINKING_STATUS_MESSAGES.length;
                    renderStatus(THINKING_STATUS_MESSAGES[statusIdx]);
                }, 2600);

                try {
                    result = await runBrowserDirectAgent({
                        userQuery: text,
                        messages: conversationMessages,
                        apiKey,
                        baseUrl,
                        model,
                        apiVersion,
                        directBrowser: isDirectBrowser,
                        activeSkills,
                        duckdbEngine: window.duckdbEngine,
                        canvasTools,
                        canvasMemory,
                        maxSteps: 15,
                        onProgress: ({ step, toolNames, phase }) => {
                            if (phase === 'thinking') {
                                statusIdx = (step - 1) % THINKING_STATUS_MESSAGES.length;
                                renderStatus(`[Step ${step}] ${THINKING_STATUS_MESSAGES[statusIdx]}`);
                            } else {
                                renderStatus(`[Step ${step}] ${formatToolStatus(toolNames)}...`, 'fa-bolt');
                            }
                        }
                    });
                } finally {
                    clearInterval(thinkingTimer);
                }
                if (result.proposals && result.proposals.length > 0) {
                    collectedProposals = collectedProposals.concat(result.proposals);
                }
            } else {
                const maxServerSteps = 20;
                for (let serverTurn = 0; serverTurn < maxServerSteps; serverTurn++) {
                    const response = await fetch('/chat', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(chatPayload)
                    });

                    if (!response.ok) {
                        const errData = await response.json().catch(() => ({}));
                        const errDetail = errData.detail || 'Agent service returned an error';
                        if (response.status === 400 && errDetail.includes("No API Key")) {
                            this.renderNoApiKeyNotice(agentMsg);
                            this.setChatBusy(false);
                            return;
                        }
                        throw new Error(errDetail);
                    }

                    result = await response.json();
                    if (result.logs && result.logs.length > 0) {
                        currentLogs = currentLogs.concat(result.logs);
                    }

                    if (result.status === 'requires_action' && result.tool_calls && result.tool_calls.length > 0) {
                        const toolNames = result.tool_calls.map(t => t.name).join(', ');
                        agentMsg.innerHTML = `<div class="chat-analyzing-indicator"><i class="fa-solid fa-bolt text-primary-icon"></i><span>Executing in-browser analytical query (${escapeHtml(toolNames)})...</span></div>`;
                        this.scrollChatToBottom();

                        const toolResults = [];
                        for (const tc of result.tool_calls) {
                            const callName = tc.name;
                            const callArgs = tc.arguments || {};
                            let outputStr = '';
                            try {
                                if (window.duckdbEngine && window.duckdbEngine.isReady()) {
                                    if (callName === 'generate_python_chart') {
                                        const sqlQuery = callArgs.sql_query || callArgs.query || callArgs.sql || '';
                                        const pythonCode = callArgs.python_code || callArgs.code || '';
                                        if (!sqlQuery || !pythonCode) {
                                            outputStr = 'Observation: Both sql_query and python_code are required.';
                                        } else {
                                            const rows = await window.duckdbEngine.queryRows(sqlQuery);
                                            if (!rows || rows.length === 0) {
                                                outputStr = 'Observation: SQL query returned 0 rows. Verify filter criteria and column names.';
                                            } else {
                                                const totalRows = rows.length;
                                                const isSampled = totalRows > 5000;
                                                const renderRows = isSampled ? rows.slice(0, 5000) : rows;

                                                const resp = await fetch('/execute_code', {
                                                    method: 'POST',
                                                    headers: { 'Content-Type': 'application/json' },
                                                    body: JSON.stringify({
                                                        data: renderRows,
                                                        code: pythonCode
                                                    })
                                                });

                                                if (!resp.ok) {
                                                    const errData = await resp.json().catch(() => ({}));
                                                    outputStr = `Execution error: ${errData.detail || resp.statusText}`;
                                                } else {
                                                    const codeResult = await resp.json();
                                                    const isError = Boolean(codeResult.error || (codeResult.output && (codeResult.output.includes("Execution error:") || codeResult.output.startsWith("Error:"))));
                                                    const imgs = Array.isArray(codeResult.images) ? codeResult.images : [];

                                                    if (isError || imgs.length === 0) {
                                                        const errText = codeResult.error || codeResult.output || 'No chart was produced by the code.';
                                                        outputStr = `Execution error: ${errText}`;
                                                    } else {
                                                        for (const img of imgs) {
                                                            collectedPlots.push({
                                                                image: img,
                                                                code: pythonCode,
                                                                metadata: {
                                                                    sql: sqlQuery,
                                                                    code: pythonCode,
                                                                    isSampled: isSampled,
                                                                    totalRows: totalRows
                                                                }
                                                            });
                                                        }
                                                        outputStr = isSampled
                                                            ? `Chart rendered with 5,000 rows (sampled from ${totalRows.toLocaleString()} rows). Warning displayed to user.`
                                                            : `Chart rendered successfully from ${rows.length} projected rows.`;
                                                        if (codeResult.output && codeResult.output.includes("LINT [")) {
                                                            outputStr += `\n${codeResult.output}`;
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    } else if (callName === 'execute_python_code') {
                                        const pythonCode = callArgs.code || callArgs.python_code || '';
                                        const sqlQuery = callArgs.sql_query || callArgs.query || callArgs.sql || null;
                                        let renderRows = [];
                                        let isSampled = false;
                                        let totalRows = 0;
                                        if (sqlQuery) {
                                            const rows = await window.duckdbEngine.queryRows(sqlQuery);
                                            if (rows && rows.length > 0) {
                                                totalRows = rows.length;
                                                isSampled = totalRows > 5000;
                                                renderRows = isSampled ? rows.slice(0, 5000) : rows;
                                            }
                                        } else {
                                            const allRows = this.getData?.() || [];
                                            totalRows = allRows.length;
                                            isSampled = totalRows > 5000;
                                            renderRows = isSampled ? allRows.slice(0, 5000) : allRows;
                                        }

                                        const resp = await fetch('/execute_code', {
                                            method: 'POST',
                                            headers: { 'Content-Type': 'application/json' },
                                            body: JSON.stringify({
                                                data: renderRows,
                                                code: pythonCode
                                            })
                                        });

                                        if (!resp.ok) {
                                            const errData = await resp.json().catch(() => ({}));
                                            outputStr = `Execution error: ${errData.detail || resp.statusText}`;
                                        } else {
                                            const codeResult = await resp.json();
                                            const imgs = Array.isArray(codeResult.images) ? codeResult.images : [];
                                            for (const img of imgs) {
                                                collectedPlots.push({
                                                    image: img,
                                                    code: pythonCode,
                                                    metadata: {
                                                        sql: sqlQuery,
                                                        code: pythonCode,
                                                        isSampled: isSampled,
                                                        totalRows: totalRows
                                                    }
                                                });
                                            }
                                            if (codeResult.error) {
                                                outputStr = `Execution error: ${codeResult.error}`;
                                            } else {
                                                let out = codeResult.output || (imgs.length > 0 ? "Executed successfully." : "Code executed with no output.");
                                                if (isSampled) {
                                                    out = `[Note: Projected from ${totalRows.toLocaleString()} rows sampled to 5,000 for Python memory limit]\n${out}`;
                                                }
                                                outputStr = out;
                                            }
                                        }
                                    } else {
                                        outputStr = await executeBrowserTool(callName, callArgs, window.duckdbEngine);
                                        if (callName === 'propose_column') {
                                            try {
                                                const dryRun = JSON.parse(outputStr);
                                                if (dryRun && dryRun.valid) {
                                                    collectedProposals.push(dryRun);
                                                }
                                            } catch { }
                                        }
                                    }
                                } else {
                                    outputStr = 'Error: DuckDB engine not ready on client.';
                                }
                            } catch (execErr) {
                                outputStr = `Client Execution Error: ${execErr.message}`;
                            }

                            toolResults.push({
                                tool_call_id: tc.id,
                                content: outputStr
                            });
                        }

                        chatPayload = {
                            messages: result.messages,
                            tool_results: toolResults,
                            data: previewData,
                            row_count: totalRowCount,
                            dataset_profile: datasetProfile,
                            api_key: apiKey || undefined,
                            base_url: baseUrl || undefined,
                            model: model || undefined,
                            api_version: apiVersion || undefined,
                            active_skills: this.allSkills.length ? getActiveSkills(this.allSkills) : undefined
                        };
                    } else {
                        result.logs = currentLogs;
                        break;
                    }
                }
            }
            let rawAnswer = result.answer || '';
            const mermaidCode = extractCodeFence(rawAnswer, result.logs || [], /```mermaid\s*([\s\S]*?)\s*```/i);
            if (mermaidCode) {
                rawAnswer = rawAnswer.replace(/```mermaid\s*[\s\S]*?\s*```/i, '').trim();
            }

            const vegaSpec = extractCodeFence(rawAnswer, result.logs || [], /```(?:vega-lite|vega)\s*([\s\S]*?)\s*```/i);
            if (vegaSpec) {
                rawAnswer = rawAnswer.replace(/```(?:vega-lite|vega)\s*[\s\S]*?\s*```/i, '').trim();
            }

            const images = result.images || [];
            let codeBlocks = result.code_blocks || [];
            if ((!codeBlocks || codeBlocks.length === 0) && result.logs) {
                codeBlocks = this.extractCodeBlocksFromLogs(result.logs);
            }
            const msgTimestamp = Date.now();
            let plots = [];
            if (collectedPlots && collectedPlots.length > 0) {
                plots = collectedPlots.map((p, idx) => ({
                    id: `chat-plot-${msgTimestamp}-${idx}`,
                    image: p.image,
                    code: p.code,
                    metadata: p.metadata
                }));
            }
            if (images.length > 0) {
                images.forEach((img, idx) => {
                    if (!plots.some(p => p.image === img)) {
                        plots.push({
                            id: `chat-plot-${msgTimestamp}-${plots.length}`,
                            image: img,
                            code: codeBlocks[idx] || '',
                            metadata: null
                        });
                    }
                });
            }

            const chartId = mermaidCode ? `chat-mermaid-${msgTimestamp}-${Math.floor(Math.random() * 1000)}` : null;
            const vegaId = vegaSpec ? `chat-vega-${msgTimestamp}-${Math.floor(Math.random() * 1000)}` : null;
            const displayMarkdown = rawAnswer || (plots.length > 0 ? 'Here is the chart based on your data analysis:' : (mermaidCode ? 'Here is the diagram based on your data:' : (vegaSpec ? 'Here is the Vega chart based on your data:' : 'Analysis complete.')));

            agentMsg._rawContent = displayMarkdown;
            agentMsg.dataset.timestamp = msgTimestamp;
            agentMsg.id = `msg_${msgTimestamp}`;
            agentMsg.innerHTML = this.renderAgentMessageContent({
                content: displayMarkdown,
                plots: plots,
                mermaidCode: mermaidCode,
                chartId: chartId,
                vegaSpec: vegaSpec,
                vegaId: vegaId,
                logs: result.logs || [],
                proposals: collectedProposals
            });

            if (mermaidCode && chartId) {
                this.initMermaidDiagram(chartId, mermaidCode);
            }
            const needsVegaData = Boolean(vegaSpec && !hasInlineVegaValues(vegaSpec));
            const agentVegaData = (needsVegaData && this.getData) ? (this.getData() || []).slice(0, 300) : null;
            if (vegaSpec && vegaId) {
                this.initVegaDiagram(vegaId, vegaSpec, agentVegaData);
            }

            plots.forEach((p, idx) => {
                this.setupPlotCard(p.id, msgTimestamp, idx, p.metadata);
            });

            if (result.df_head) this.renderPreviewTable(result.df_head);

            const updatedHistory = this.getChatHistory();
            updatedHistory.push({
                role: 'agent',
                content: displayMarkdown,
                plots: plots,
                mermaidCode: mermaidCode,
                mermaidId: chartId,
                vegaSpec: vegaSpec,
                vegaId: vegaId,
                ...(agentVegaData ? { vegaData: agentVegaData } : {}),
                logs: result.logs || [],
                timestamp: msgTimestamp,
                proposals: collectedProposals
            });
            this.saveChatHistory(updatedHistory);
            this.agentAvailable = true;
            this.updateOnlineChip();

        } catch (error) {
            agentMsg.innerHTML = `<div class="chat-message-error"><i class="fa-solid fa-triangle-exclamation"></i><span>Error: ${escapeHtml(error.message || String(error))}</span></div>`;
        } finally {
            this.setChatBusy(false);
        }
    }

    bindEvents() {
        if (this.previewHeaderBar) {
            this.previewHeaderBar.addEventListener('click', () => this.togglePreview());
        }

        if (this.togglePreviewBtn) {
            this.togglePreviewBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.togglePreview();
            });
        }

        if (this.chatClearBtn) {
            this.chatClearBtn.addEventListener('click', () => {
                this.startNewChat();
            });
        }

        if (this.chatHistoryBtn) {
            this.chatHistoryBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (!this.chatHistoryPanel) return;
                const isHidden = this.chatHistoryPanel.classList.contains('hidden');
                if (isHidden) {
                    this.chatHistoryPanel.classList.remove('hidden');
                    this.renderChatHistoryList();
                } else {
                    this.chatHistoryPanel.classList.add('hidden');
                }
            });
        }

        if (this.chatHistoryCloseBtn) {
            this.chatHistoryCloseBtn.addEventListener('click', () => {
                if (this.chatHistoryPanel) {
                    this.chatHistoryPanel.classList.add('hidden');
                }
            });
        }

        if (this.sendBtn) this.sendBtn.addEventListener('click', () => this.handleSend());
        if (this.chatInput) this.chatInput.addEventListener('keypress', (e) => { if (e.key === 'Enter') this.handleSend(); });

        if (this.messagesContainer) {
            this.messagesContainer.addEventListener('click', (e) => {
                const starterBtn = e.target.closest('.agent-starter-btn');
                if (starterBtn) {
                    if (starterBtn.dataset.action === 'guided-explore') {
                        this.startGuidedExplore();
                    } else {
                        this.onStartAutoExplore?.();
                    }
                    return;
                }

                const chip = e.target.closest('.agent-prompt-chip');
                if (chip && chip.dataset.prompt) {
                    if (this.chatInput) {
                        this.chatInput.value = chip.dataset.prompt;
                        this.chatInput.focus();
                        this.handleSend();
                    }
                    return;
                }

                const applyBtn = e.target.closest('.apply-column-btn');
                if (applyBtn && !applyBtn.disabled) {
                    const colName = applyBtn.dataset.col;
                    const expr = applyBtn.dataset.expr;
                    if (!colName || !expr) return;

                    applyBtn.disabled = true;
                    applyBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Applying...';

                    (async () => {
                        try {
                            if (this.onApplyColumn) {
                                await this.onApplyColumn(colName, expr);
                            } else if (window.duckdbEngine && typeof window.duckdbEngine.addColumnExpression === 'function') {
                                await window.duckdbEngine.addColumnExpression(colName, expr);
                            }
                            applyBtn.className = 'button applied';
                            applyBtn.disabled = true;
                            applyBtn.innerHTML = '<i class="fa-solid fa-check"></i> Applied to dataset';
                            // Persist applied state so switching/reloading chats keeps the button disabled.
                            const hist = this.getChatHistory();
                            const msgTs = Number(applyBtn.closest('.message.agent')?.dataset?.timestamp || 0);
                            const msgObj = hist.find(m => m.timestamp === msgTs);
                            if (msgObj && Array.isArray(msgObj.proposals)) {
                                for (const p of msgObj.proposals) {
                                    if ((p.resolvedName || p.column_name || p.name) === colName) {
                                        p.applied = true;
                                    }
                                }
                                this.saveChatHistory(hist);
                            }
                        } catch (applyErr) {
                            console.error('Error applying column proposal:', applyErr);
                            applyBtn.disabled = false;
                            applyBtn.className = 'button primary apply-column-btn';
                            applyBtn.innerHTML = '<i class="fa-solid fa-triangle-exclamation"></i> Error applying';
                        }
                    })();
                    return;
                }

                const pinBtn = e.target.closest('.chat-msg-pin-btn');
                if (pinBtn) {
                    const msgEl = pinBtn.closest('.message.agent');
                    if (!msgEl) return;

                    const rawMarkdown = msgEl._rawContent || msgEl.querySelector('.markdown-content')?.innerText || '';
                    if (!rawMarkdown.trim()) return;

                    const lines = rawMarkdown.trim().split('\n');
                    let title = 'Agent Insight';
                    if (lines[0]) {
                        const clean = lines[0].replace(/^[#*\s-]+/, '').trim();
                        if (clean.length > 0) {
                            title = clean.length > 50 ? clean.slice(0, 50) + '...' : clean;
                        }
                    }

                    const currentDatasetName = (typeof this.getDatasetName === 'function' ? this.getDatasetName() : null) || window.currentDatasetName || 'dataset.csv';
                    const msgTimestamp = Number(msgEl?.dataset?.timestamp) || Date.now();
                    const msgId = msgEl?.id || `msg_${msgTimestamp}`;

                    window.dispatchEvent(new CustomEvent('dataviz:pin-card', {
                        detail: {
                            type: 'markdown',
                            title: title || 'Agent Insight',
                            payload: { content: rawMarkdown },
                            source: {
                                origin: 'agent',
                                chatId: this.currentChatId,
                                messageId: msgId,
                                timestamp: msgTimestamp,
                                datasetName: currentDatasetName
                            }
                        }
                    }));
                }
            });
        }

        if (this.skillsBtn) this.skillsBtn.addEventListener('click', () => this.openSkillsModal());
        this.renderActionsMenu();
        if (this.actionsBtn) {
            this.actionsBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.toggleActionsMenu();
            });
        }
        if (this.actionsMenu) {
            this.actionsMenu.addEventListener('click', (e) => {
                const item = e.target.closest('.chat-action-item');
                if (!item) return;
                e.stopPropagation();
                this.toggleActionsMenu(false);
                this.runAgentAction(item.dataset.actionId);
            });
        }
        if (typeof document.addEventListener === 'function') {
            document.addEventListener('click', (e) => {
                if (this.actionsMenu && !this.actionsMenu.classList.contains('hidden')) {
                    if (!e.target.closest('.chat-actions-dropdown')) {
                        this.toggleActionsMenu(false);
                    }
                }
            });
            document.addEventListener('keydown', (e) => {
                if (e.key === 'Escape' && this.actionsMenu && !this.actionsMenu.classList.contains('hidden')) {
                    this.toggleActionsMenu(false);
                }
            });
        }
        if (this.skillsConfirmBtn) this.skillsConfirmBtn.addEventListener('click', () => this.closeSkillsModal(true));
        if (this.skillsCancelBtn) this.skillsCancelBtn.addEventListener('click', () => this.closeSkillsModal(false));

        // Jump to chat message listener from Canvas
        window.addEventListener('dataviz:jump-chat', async (e) => {
            const { chatId, messageId, timestamp, card } = e.detail || {};

            // 1. Open agent sidebar if closed
            const showAgentBtn = document.getElementById('show-agent-btn');
            const agentContainer = document.getElementById('agent-container');
            if (agentContainer && agentContainer.classList.contains('hidden')) {
                if (showAgentBtn) showAgentBtn.click();
            }

            // 2. Switch conversation if from a different session
            if (chatId && chatId !== this.currentChatId) {
                await this.switchChat(chatId);
            }

            // 3. Find and scroll to target message element
            setTimeout(() => {
                let targetEl = null;
                if (messageId) {
                    targetEl = document.getElementById(messageId);
                }
                if (!targetEl && timestamp) {
                    targetEl = this.messagesContainer?.querySelector(`[data-timestamp="${timestamp}"]`);
                }
                if (!targetEl && this.messagesContainer) {
                    const snippet = (card?.payload?.content || '').slice(0, 35).trim();
                    if (snippet) {
                        const allMsgs = this.messagesContainer.querySelectorAll('.message.agent');
                        for (const m of allMsgs) {
                            if (m.innerText.includes(snippet)) {
                                targetEl = m;
                                break;
                            }
                        }
                    }
                }

                if (targetEl) {
                    targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    targetEl.classList.remove('message-highlight-pulse');
                    void targetEl.offsetWidth; // trigger reflow
                    targetEl.classList.add('message-highlight-pulse');
                    setTimeout(() => targetEl.classList.remove('message-highlight-pulse'), 2500);
                }
            }, 50);
        });
    }

    async startNewChat() {
        this.exitGuidedExplore();
        const newId = `chat_${Date.now()}`;
        this.currentChatId = newId;
        try {
            localStorage.setItem('ai_agent_active_chat_id', newId);
        } catch (e) { }

        this._chatHistoryCache = [];
        this.saveChatHistory([]);

        if (this.messagesContainer) {
            this.messagesContainer.innerHTML = '';
            this.ensureWelcomeMessage();
        }

        if (this.chatHistoryPanel) {
            this.chatHistoryPanel.classList.add('hidden');
        }
    }

    async switchChat(chatId) {
        if (!chatId) return;
        this.exitGuidedExplore();
        this.currentChatId = chatId;
        try {
            localStorage.setItem('ai_agent_active_chat_id', chatId);
        } catch (e) { }

        try {
            const hist = await dbGetChatHistory(chatId);
            this._chatHistoryCache = Array.isArray(hist) ? hist : [];
        } catch (err) {
            console.warn("Failed to load chat history for", chatId, err);
            this._chatHistoryCache = [];
        }

        if (this.messagesContainer) {
            this.messagesContainer.innerHTML = '';
            this.renderStoredMessages();
        }

        if (this.chatHistoryPanel) {
            this.chatHistoryPanel.classList.add('hidden');
        }
    }

    async renderChatHistoryList() {
        if (!this.chatHistoryList) return;
        this.chatHistoryList.innerHTML = '<div class="chat-history-empty"><i class="fa-solid fa-spinner fa-spin"></i> Loading previous chats...</div>';

        try {
            const list = await listChatHistories();
            this.chatHistoryList.innerHTML = '';

            if (!list || list.length === 0) {
                this.chatHistoryList.innerHTML = `
                    <div class="chat-history-empty">
                        <i class="fa-regular fa-comments" style="font-size: 1.5rem; margin-bottom: 0.5rem; opacity: 0.5;"></i>
                        <p>No previous conversations yet.</p>
                    </div>`;
                return;
            }

            list.forEach(item => {
                const isActive = item.sessionId === this.currentChatId;
                const dateStr = item.updatedAt ? new Date(item.updatedAt).toLocaleDateString(undefined, {
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit'
                }) : '';

                const el = document.createElement('div');
                el.className = `chat-history-item${isActive ? ' active' : ''}`;
                const safeTitle = escapeHtml(item.title);
                const safeSessionId = escapeHtml(item.sessionId);
                el.innerHTML = `
                    <div class="chat-history-item-info">
                        <span class="chat-history-item-title" title="${safeTitle}">${safeTitle}</span>
                        <div class="chat-history-item-meta">
                            <span><i class="fa-regular fa-clock"></i> ${dateStr}</span>
                            <span>•</span>
                            <span>${item.messageCount} ${item.messageCount === 1 ? 'msg' : 'msgs'}</span>
                        </div>
                    </div>
                    <div class="chat-history-item-actions">
                        <button type="button" class="chat-history-item-delete-btn" title="Delete conversation" data-id="${safeSessionId}">
                            <i class="fa-solid fa-trash-can"></i>
                        </button>
                    </div>
                `;

                el.addEventListener('click', (e) => {
                    if (e.target.closest('.chat-history-item-delete-btn')) return;
                    this.switchChat(item.sessionId);
                });

                const delBtn = el.querySelector('.chat-history-item-delete-btn');
                if (delBtn) {
                    delBtn.addEventListener('click', async (e) => {
                        e.stopPropagation();
                        if (confirm(`Delete conversation "${item.title}"?`)) {
                            await deleteChatHistory(item.sessionId);
                            if (item.sessionId === this.currentChatId) {
                                await this.startNewChat();
                            }
                            await this.renderChatHistoryList();
                        }
                    });
                }

                this.chatHistoryList.appendChild(el);
            });
        } catch (err) {
            console.error("Failed to render chat history list:", err);
            this.chatHistoryList.innerHTML = '<div class="chat-history-empty">Failed to load chat history</div>';
        }
    }

    exportState() {
        let skills = [];
        if (this.allSkills && this.allSkills.length) {
            skills = getActiveSkills(this.allSkills);
        } else {
            try {
                const raw = localStorage.getItem(AGENT_SKILLS_STORAGE_KEY);
                if (raw) skills = JSON.parse(raw);
            } catch (_) { }
        }
        return {
            history: this.getChatHistory(),
            currentChatId: this.currentChatId,
            activeSkills: skills
        };
    }

    importState(state) {
        if (!state) return;
        if (state.currentChatId) {
            this.currentChatId = state.currentChatId;
            try {
                localStorage.setItem('ai_agent_active_chat_id', state.currentChatId);
            } catch (e) { }
        }
        if (Array.isArray(state.history)) {
            this.saveChatHistory(state.history);
            if (this.messagesContainer) {
                this.messagesContainer.innerHTML = '';
                this.renderStoredMessages();
            }
        }
        if (Array.isArray(state.activeSkills)) {
            setActiveSkills(state.activeSkills);
            this.updateSkillsLabel();
        }
    }

    refreshCharts() {
        const history = this.getChatHistory();
        for (const item of history) {
            const chartId = item.vegaId || (item.vegaSpec ? item.chartId : null);
            if (item.vegaSpec && chartId) {
                const targetEl = document.getElementById(chartId);
                if (targetEl) {
                    this.mountChartCard(chartId, 'vega', item.vegaSpec);
                }
            }
        }
    }
}