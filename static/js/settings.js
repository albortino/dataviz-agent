/**
 * Settings Manager Module (Concept 1: Context-Aware Card)
 * Manages Provider Presets, API Base URL, Model Name, API Key, and Execution Routing.
 * Dynamically adapts UI fields according to the selected provider (hiding API Version & Base URL for standard providers).
 */

import { validateBrowserDirectConnection } from './browser-agent.js';
import { escapeHtml } from './studio-utils.js';

let _cachedServerDefaults = {};

function readStorage(key) {
    try {
        return typeof localStorage !== 'undefined' ? (localStorage.getItem(key) || '') : '';
    } catch {
        return '';
    }
}

function writeStorage(key, value) {
    try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(key, String(value));
    } catch {
        // Ignore storage quota or restricted context errors
    }
}

function removeStorage(key) {
    try {
        if (typeof localStorage !== 'undefined') localStorage.removeItem(key);
    } catch {
        // Ignore restricted context errors
    }
}

const LEGACY_PRESET_ALIASES = {
    'deepseek-flash': 'deepseek',
    'openai-gpt56-terra': 'openai',
    'gemini-flash': 'google',
    'anthropic-sonnet': 'anthropic'
};

/**
 * Returns normalized LLM settings from localStorage with server preset fallbacks.
 */
export function getLlmConfig(serverDefaults = _cachedServerDefaults) {
    const defaults = serverDefaults || {};
    const hasServerConfig = Boolean(defaults.has_server_config);
    const defaultPresetId = defaults.defaultPresetId || 'openai';
    const serverDefaultPreset = defaults.default_preset || (hasServerConfig ? 'custom' : defaultPresetId);

    const presetsMap = defaults.presetsMap || (Array.isArray(defaults.presets)
        ? Object.fromEntries(defaults.presets.map(p => [
            p.id || p.model || p.name,
            {
                baseUrl: p.base_url || p.baseUrl || '',
                model: p.model || '',
                apiVersion: p.api_version || p.apiVersion || ''
            }
        ]))
        : {});

    let preset = readStorage('ai_preset').trim();
    if (LEGACY_PRESET_ALIASES[preset]) {
        preset = LEGACY_PRESET_ALIASES[preset];
    }
    const knownPreset = Boolean(presetsMap[preset] || preset === 'custom');
    if (!preset || (hasServerConfig && Object.keys(presetsMap).length > 0 && !knownPreset)) {
        preset = serverDefaultPreset;
    }

    const presetConfig = presetsMap[preset];
    const serverBaseUrl = defaults.default_base_url || '';
    const serverModel = defaults.default_model || '';

    const fallbackBaseUrl = (hasServerConfig && serverBaseUrl)
        || (preset === 'custom' && serverBaseUrl)
        || presetConfig?.baseUrl
        || serverBaseUrl
        || 'https://api.openai.com/v1';

    const fallbackModel = (hasServerConfig && serverModel)
        || (preset === 'custom' && serverModel)
        || presetConfig?.model
        || serverModel
        || '';

    let baseUrl = readStorage('ai_base_url').trim();
    if (!baseUrl) {
        baseUrl = fallbackBaseUrl;
    }

    let model = readStorage('ai_model').trim();
    if (!model) {
        model = fallbackModel;
    }

    const apiVersion = readStorage('ai_api_version').trim()
        || defaults.default_api_version
        || defaults.api_version
        || presetConfig?.apiVersion
        || '2024-10-21';

    const apiKey = readStorage('ai_api_key').trim();
    const directBrowser = readStorage('ai_direct_browser') === 'true';

    return { preset, baseUrl, model, apiVersion, apiKey, directBrowser };
}

/**
 * Persists a partial LLM configuration update to localStorage.
 */
export function saveLlmConfig(patch = {}) {
    const stringFields = {
        preset: 'ai_preset',
        baseUrl: 'ai_base_url',
        model: 'ai_model',
        apiVersion: 'ai_api_version',
        apiKey: 'ai_api_key'
    };

    for (const [field, storageKey] of Object.entries(stringFields)) {
        if (!(field in patch) || patch[field] === undefined) continue;
        const val = patch[field] === null ? '' : String(patch[field]).trim();
        if (field === 'baseUrl' && !val) {
            removeStorage(storageKey);
        } else {
            writeStorage(storageKey, val);
        }
    }

    if ('directBrowser' in patch && patch.directBrowser !== undefined) {
        writeStorage('ai_direct_browser', patch.directBrowser ? 'true' : 'false');
    }
}

export class SettingsManager {
    constructor(options = {}) {
        this.onSettingsSaved = options.onSettingsSaved || (() => { });
        this.onClose = typeof options.onClose === 'function' ? options.onClose : (() => { });
        this.apiBaseUrl = (options.apiBaseUrl || '').replace(/\/$/, '');
        this.presets = {};
        this.defaultPresetId = 'openai';

        this.cancelSettingsModalBtn = document.getElementById('cancel-settings-modal-btn');
        this.saveSettingsBtn = document.getElementById('save-settings-btn');

        this.presetSelect = document.getElementById('ai-preset-select');
        this.baseUrlInput = document.getElementById('ai-base-url');
        this.advBaseUrlInput = document.getElementById('ai-adv-base-url');
        this.advBaseUrlGroup = document.getElementById('ai-adv-base-url-group');
        this.endpointGroup = document.getElementById('ai-endpoint-group');
        this.endpointLabel = document.getElementById('ai-endpoint-label');

        this.modelNameInput = document.getElementById('ai-model-name');
        this.modelNameLabel = document.getElementById('ai-model-name-label');
        this.apiVersionGroup = document.getElementById('ai-api-version-group');
        this.apiVersionInput = document.getElementById('ai-api-version');
        this.apiKeyInput = document.getElementById('ai-api-key');

        this.routeSwitcher = document.getElementById('ai-route-switcher');
        this.routeHint = document.getElementById('ai-route-hint');

        this.advTrigger = document.getElementById('ai-adv-trigger');
        this.advContent = document.getElementById('ai-adv-content');
        this.advSection = document.getElementById('ai-advanced-section');

        this.testConnectionBtn = document.getElementById('test-connection-btn');
        this.pingStatus = document.getElementById('ai-ping-status');
        this.modelDatalist = document.getElementById('ai-model-datalist');
        this.providerNotice = document.getElementById('ai-provider-notice');
        this._catalogCache = {};
    }

    async init() {
        await this.fetchPresets();
        this.loadSavedSettings();
        this.bindEvents();
    }

    async fetchPresets() {
        try {
            const resp = await fetch(`${this.apiBaseUrl}/models`);
            if (resp.ok) {
                const data = await resp.json();
                this.serverSettings = data;
                _cachedServerDefaults = data;
                if (data.default_preset) {
                    this.defaultPresetId = data.default_preset;
                } else if (data.has_server_config) {
                    this.defaultPresetId = 'custom';
                }
                if (Array.isArray(data.presets)) {
                    this.presets = {};
                    if (this.presetSelect) this.presetSelect.innerHTML = '';

                    data.presets.forEach(p => {
                        const id = p.id || p.model || p.name;
                        this.presets[id] = {
                            id,
                            name: p.name,
                            model: p.model || '',
                            baseUrl: p.base_url || p.baseUrl,
                            apiVersion: p.api_version || p.apiVersion || '',
                            placeholder: p.placeholder || '',
                            notice: p.notice || ''
                        };
                        if (p.default && !data.has_server_config) this.defaultPresetId = id;

                        if (this.presetSelect) {
                            const opt = document.createElement('option');
                            opt.value = id;
                            opt.textContent = p.name;
                            this.presetSelect.appendChild(opt);
                        }
                    });

                    if (this.presetSelect) {
                        const customOpt = document.createElement('option');
                        customOpt.value = 'custom';
                        customOpt.textContent = 'Custom Configuration';
                        this.presetSelect.appendChild(customOpt);
                    }
                }
            }
        } catch (e) {
            console.warn("Could not fetch model presets from backend:", e);
        }
    }

    setRouteMode(mode) {
        if (!this.routeSwitcher) return;
        const serverBtn = this.routeSwitcher.querySelector('[data-mode="server"]');
        const browserBtn = this.routeSwitcher.querySelector('[data-mode="browser"]');

        if (serverBtn) serverBtn.classList.toggle('active', mode === 'server');
        if (browserBtn) browserBtn.classList.toggle('active', mode === 'browser');

        if (this.routeHint) {
            this.routeHint.textContent = mode === 'browser'
                ? 'Client-side LLM call (best for corporate VPN; code execution disabled)'
                : 'Full agent mode (executes python and visual transformations on backend)';
        }
    }

    getRouteMode() {
        if (!this.routeSwitcher) {
            return getLlmConfig(this.serverSettings).directBrowser ? 'browser' : 'server';
        }
        const activeBtn = this.routeSwitcher.querySelector('.route-segmented-btn.active, .route-pill-opt.active');
        return activeBtn ? activeBtn.dataset.mode : 'server';
    }

    async refreshModelCatalog(presetId) {
        if (!this.modelDatalist) return;
        this.modelDatalist.innerHTML = '';
        if (!presetId || presetId === 'custom') return;

        let models = this._catalogCache[presetId];
        if (!models) {
            try {
                const resp = await fetch(`${this.apiBaseUrl}/models/catalog?provider=${encodeURIComponent(presetId)}`);
                if (resp.ok) {
                    const data = await resp.json();
                    models = Array.isArray(data.models) ? data.models : [];
                    this._catalogCache[presetId] = models;
                }
            } catch {
                models = [];
            }
        }
        if (!Array.isArray(models) || this.presetSelect?.value !== presetId) return;
        const frag = document.createDocumentFragment();
        models.forEach(m => {
            const opt = document.createElement('option');
            opt.value = m.id;
            if (m.name && m.name !== m.id) opt.label = m.name;
            frag.appendChild(opt);
        });
        this.modelDatalist.appendChild(frag);
    }

    updateContextualFields() {
        const preset = this.presetSelect ? this.presetSelect.value : '';
        const presetMeta = this.presets[preset] || {};
        const isAzure = preset === 'azure-openai' || preset.includes('azure');
        const isCustom = preset === 'custom';

        if (this.providerNotice) {
            if (presetMeta.notice) {
                this.providerNotice.textContent = presetMeta.notice;
                this.providerNotice.classList.remove('hidden');
            } else {
                this.providerNotice.textContent = '';
                this.providerNotice.classList.add('hidden');
            }
        }

        if (this.modelNameInput) {
            this.modelNameInput.placeholder = presetMeta.placeholder
                || (isAzure ? 'Your Azure deployment name' : 'Enter or pick a model');
        }

        // Advanced parameters drawer is available for all configurations
        if (this.advSection) this.advSection.style.display = 'block';

        if (isAzure) {
            if (this.endpointGroup) this.endpointGroup.style.display = 'flex';
            if (this.endpointLabel) this.endpointLabel.textContent = 'Endpoint Hostname';
            if (this.baseUrlInput) this.baseUrlInput.placeholder = 'my-resource.openai.azure.com';
            if (this.modelNameLabel) this.modelNameLabel.textContent = 'Deployment Name';
            if (this.advBaseUrlGroup) this.advBaseUrlGroup.style.display = 'none';
            if (this.apiVersionGroup) this.apiVersionGroup.style.display = 'flex';
        } else if (isCustom) {
            if (this.endpointGroup) this.endpointGroup.style.display = 'flex';
            if (this.endpointLabel) this.endpointLabel.textContent = 'API Base URL';
            if (this.baseUrlInput) this.baseUrlInput.placeholder = 'https://api.openai.com/v1';
            if (this.modelNameLabel) this.modelNameLabel.textContent = 'Model / Deployment Name';
            if (this.advBaseUrlGroup) this.advBaseUrlGroup.style.display = 'none';
            if (this.apiVersionGroup) this.apiVersionGroup.style.display = 'flex';
        } else {
            // Standard presets (DeepSeek, OpenAI, OpenRouter, Claude, Gemini, etc.)
            if (this.endpointGroup) this.endpointGroup.style.display = 'none';
            if (this.modelNameLabel) this.modelNameLabel.textContent = 'Model';
            if (this.advBaseUrlGroup) this.advBaseUrlGroup.style.display = 'flex';
            if (this.apiVersionGroup) this.apiVersionGroup.style.display = 'flex';
            if (this.advBaseUrlInput && this.baseUrlInput) {
                this.advBaseUrlInput.value = this.baseUrlInput.value;
            }
        }
    }

    loadSavedSettings() {
        const cfg = getLlmConfig({
            ...this.serverSettings,
            presetsMap: this.presets,
            defaultPresetId: this.defaultPresetId
        });

        if (this.presetSelect) this.presetSelect.value = cfg.preset;
        if (this.baseUrlInput) this.baseUrlInput.value = cfg.baseUrl;
        if (this.advBaseUrlInput) this.advBaseUrlInput.value = cfg.baseUrl;
        if (this.modelNameInput) this.modelNameInput.value = cfg.model;
        if (this.apiVersionInput) this.apiVersionInput.value = cfg.apiVersion;
        if (this.apiKeyInput) {
            this.apiKeyInput.value = cfg.apiKey;
            if (this.serverSettings?.has_server_key && !cfg.apiKey) {
                this.apiKeyInput.placeholder = "(Configured on server)";
            } else {
                this.apiKeyInput.placeholder = "sk-...";
            }
        }

        this.setRouteMode(cfg.directBrowser ? 'browser' : 'server');
        this.updateContextualFields();
        this.refreshModelCatalog(cfg.preset);

        if (this.pingStatus) {
            this.pingStatus.style.display = 'none';
            this.pingStatus.className = 'ping-status-bar';
        }
    }

    saveSettings() {
        const preset = this.presetSelect ? this.presetSelect.value : '';
        const isAzure = preset === 'azure-openai' || preset.includes('azure');
        const isCustom = preset === 'custom';

        let targetBaseUrl = this.baseUrlInput ? this.baseUrlInput.value.trim() : '';
        if (!isAzure && !isCustom && this.advBaseUrlInput) {
            targetBaseUrl = this.advBaseUrlInput.value.trim();
        }

        const patch = {
            directBrowser: this.getRouteMode() === 'browser'
        };
        if (this.presetSelect) patch.preset = preset;
        if (this.baseUrlInput || this.advBaseUrlInput) patch.baseUrl = targetBaseUrl;
        if (this.modelNameInput) patch.model = this.modelNameInput.value.trim();
        if (this.apiVersionInput) patch.apiVersion = this.apiVersionInput.value.trim();
        if (this.apiKeyInput) patch.apiKey = this.apiKeyInput.value.trim();

        saveLlmConfig(patch);

        this.onClose();
        this.onSettingsSaved();
    }

    async testConnection() {
        if (!this.pingStatus) return;
        this.pingStatus.className = 'ping-status-bar testing';
        this.pingStatus.style.display = 'flex';
        this.pingStatus.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> <span>Waiting...</span>';

        const preset = this.presetSelect ? this.presetSelect.value : '';
        const isAzure = preset === 'azure-openai' || preset.includes('azure');
        const isCustom = preset === 'custom';

        let targetBaseUrl = (this.baseUrlInput ? this.baseUrlInput.value : '').trim();
        if (!isAzure && !isCustom && this.advBaseUrlInput && this.advBaseUrlInput.value.trim()) {
            targetBaseUrl = this.advBaseUrlInput.value.trim();
        }

        const apiKey = (this.apiKeyInput ? this.apiKeyInput.value : '').trim();
        const model = (this.modelNameInput ? this.modelNameInput.value : '').trim();
        const apiVersion = (this.apiVersionInput ? this.apiVersionInput.value : '').trim();
        const routeMode = this.getRouteMode();
        const start = performance.now();

        try {
            if (routeMode === 'browser') {
                const res = await validateBrowserDirectConnection({
                    apiKey,
                    baseUrl: targetBaseUrl,
                    model,
                    apiVersion,
                    timeout: 6000
                });
                const latency = Math.round(performance.now() - start);

                if (res.valid) {
                    this.pingStatus.className = 'ping-status-bar success';
                    this.pingStatus.innerHTML = `<i class="fa-solid fa-circle-check"></i> <span>Ping: ${latency}ms</span>`;
                } else {
                    this.pingStatus.className = 'ping-status-bar error';
                    this.pingStatus.innerHTML = `<i class="fa-solid fa-circle-exclamation"></i> <span>Failed: ${escapeHtml(res.error || 'Connection failed')}</span>`;
                }
            } else {
                const controller = new AbortController();
                const timeoutTimer = setTimeout(() => controller.abort(), 6000);
                let resp;
                try {
                    resp = await fetch(`${this.apiBaseUrl}/validate_key`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            api_key: apiKey || undefined,
                            base_url: targetBaseUrl || undefined,
                            model: model || undefined,
                            api_version: apiVersion || undefined
                        }),
                        signal: controller.signal
                    });
                } finally {
                    clearTimeout(timeoutTimer);
                }

                const latency = Math.round(performance.now() - start);

                if (resp.ok) {
                    const data = await resp.json();
                    if (data.valid) {
                        this.pingStatus.className = 'ping-status-bar success';
                        this.pingStatus.innerHTML = `<i class="fa-solid fa-circle-check"></i> <span>Ping: ${latency}ms</span>`;
                    } else {
                        this.pingStatus.className = 'ping-status-bar error';
                        this.pingStatus.innerHTML = `<i class="fa-solid fa-circle-exclamation"></i> <span>Failed: ${escapeHtml(data.error || 'Validation error')}</span>`;
                    }
                } else {
                    this.pingStatus.className = 'ping-status-bar error';
                    this.pingStatus.innerHTML = `<i class="fa-solid fa-circle-exclamation"></i> <span>Failed: Server returned error (${resp.status})</span>`;
                }
            }
        } catch (e) {
            const isTimeout = e.name === 'AbortError';
            this.pingStatus.className = 'ping-status-bar error';
            this.pingStatus.innerHTML = `<i class="fa-solid fa-circle-exclamation"></i> <span>Failed: ${escapeHtml(isTimeout ? 'Timeout after 6s' : (e.message || 'Network error'))}</span>`;
        }
    }

    bindEvents() {
        if (this.presetSelect) {
            this.presetSelect.addEventListener('change', () => {
                const preset = this.presetSelect.value;
                if (this.presets[preset] && preset !== 'custom') {
                    if (this.baseUrlInput) this.baseUrlInput.value = this.presets[preset].baseUrl;
                    if (this.advBaseUrlInput) this.advBaseUrlInput.value = this.presets[preset].baseUrl;
                    if (this.modelNameInput) this.modelNameInput.value = this.presets[preset].model;
                    if (this.apiVersionInput && this.presets[preset].apiVersion) {
                        this.apiVersionInput.value = this.presets[preset].apiVersion;
                    }
                    if (preset === 'azure-openai') {
                        // Azure corporate endpoints default to Direct Browser for VPN compatibility
                        this.setRouteMode('browser');
                    }
                } else if (preset === 'custom') {
                    if (this.serverSettings?.default_base_url && this.baseUrlInput) {
                        this.baseUrlInput.value = this.serverSettings.default_base_url;
                    }
                    if (this.serverSettings?.default_model && this.modelNameInput) {
                        this.modelNameInput.value = this.serverSettings.default_model;
                    }
                }
                this.updateContextualFields();
                this.refreshModelCatalog(preset);
                if (this.pingStatus) this.pingStatus.style.display = 'none';
            });
        }

        if (this.routeSwitcher) {
            this.routeSwitcher.querySelectorAll('.route-segmented-btn, .route-pill-opt').forEach(btn => {
                btn.addEventListener('click', () => {
                    const mode = btn.dataset.mode;
                    this.setRouteMode(mode);
                    if (this.pingStatus) this.pingStatus.style.display = 'none';
                });
            });
        }

        if (this.advTrigger && this.advContent) {
            this.advTrigger.addEventListener('click', () => {
                this.advTrigger.classList.toggle('open');
                this.advContent.classList.toggle('open');
            });
        }

        if (this.testConnectionBtn) {
            this.testConnectionBtn.addEventListener('click', () => this.testConnection());
        }

        if (this.cancelSettingsModalBtn) {
            this.cancelSettingsModalBtn.addEventListener('click', () => this.onClose());
        }

        if (this.saveSettingsBtn) {
            this.saveSettingsBtn.addEventListener('click', () => this.saveSettings());
        }
    }
}
