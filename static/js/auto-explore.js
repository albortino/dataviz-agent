import { runBrowserDirectAgent } from './browser-agent.js';

const COL_WIDTH = 460;
const GAP_X = 32;
const GAP_Y = 16;
const SUMMARY_HEIGHT = 180;
const SUMMARY_GAP_BELOW = 24;
const VEGA_HEIGHT = 300;
const NARRATIVE_HEIGHT = 200;
const VIEW_LINK_HEIGHT = 156;
const START_Y = 60;

/**
 * Compute deterministic storyboard card positions on the Canvas.
 * Pure layout function: places a wide summary card on top and 1 column per section below.
 */
export function computeStoryboardLayout(existingCards = [], storyPayload = {}) {
    const cardsList = Array.isArray(existingCards)
        ? existingCards
        : (existingCards instanceof Map ? Array.from(existingCards.values()) : []);

    const offsetX = cardsList.length > 0
        ? Math.max(...cardsList.map(c => (c.x || 0) + (c.width || 440))) + 80
        : 60;

    const sections = Array.isArray(storyPayload?.sections) ? storyPayload.sections : [];
    const colCount = Math.max(1, sections.length);
    const summaryWidth = Math.max(COL_WIDTH, colCount * COL_WIDTH + (colCount - 1) * GAP_X);
    const now = Date.now();

    const items = [
        {
            cardData: {
                type: 'markdown',
                title: storyPayload?.headline || 'Auto-Explore Story',
                payload: {
                    content: storyPayload?.summary_markdown || ''
                },
                source: {
                    origin: 'agent',
                    datasetName: 'Auto-Explore',
                    timestamp: now
                }
            },
            coords: {
                x: offsetX,
                y: START_Y,
                width: summaryWidth,
                height: SUMMARY_HEIGHT
            }
        }
    ];

    const sectionStartY = START_Y + SUMMARY_HEIGHT + SUMMARY_GAP_BELOW;

    sections.forEach((sec, idx) => {
        if (!sec || typeof sec !== 'object') return;
        const colX = offsetX + idx * (COL_WIDTH + GAP_X);
        let curY = sectionStartY;

        if (sec.vega_spec && typeof sec.vega_spec === 'object') {
            items.push({
                cardData: {
                    type: 'vega',
                    title: typeof sec.vega_spec.title === 'string' ? sec.vega_spec.title : (sec.title || `Chart ${idx + 1}`),
                    payload: { spec: sec.vega_spec },
                    source: {
                        origin: 'agent',
                        datasetName: 'Auto-Explore',
                        timestamp: now
                    }
                },
                coords: { x: colX, y: curY, width: COL_WIDTH, height: VEGA_HEIGHT }
            });
            curY += VEGA_HEIGHT + GAP_Y;
        }

        items.push({
            cardData: {
                type: 'markdown',
                title: sec.title || `Finding ${idx + 1}`,
                payload: { content: sec.narrative || '' },
                source: {
                    origin: 'agent',
                    datasetName: 'Auto-Explore',
                    timestamp: now
                }
            },
            coords: { x: colX, y: curY, width: COL_WIDTH, height: NARRATIVE_HEIGHT }
        });
        curY += NARRATIVE_HEIGHT + GAP_Y;

        if (sec.view_link && typeof sec.view_link === 'object') {
            const targetView = sec.view_link.targetView === 'table' ? 'table' : 'explorer';
            items.push({
                cardData: {
                    type: 'view-link',
                    title: sec.view_link.label || sec.title || 'Open View',
                    payload: {
                        targetView,
                        description: sec.view_link.description || '',
                        ctaLabel: targetView === 'table' ? 'Open in Table' : 'Open in Explorer',
                        chips: Array.isArray(sec.view_link.chips) ? sec.view_link.chips : [],
                        stateKind: 'intent',
                        intent: sec.view_link.intent || {}
                    },
                    source: {
                        origin: 'agent',
                        datasetName: 'Auto-Explore',
                        timestamp: now
                    }
                },
                coords: { x: colX, y: curY, width: COL_WIDTH, height: VIEW_LINK_HEIGHT }
            });
        }
    });

    return items;
}

/**
 * Coordinates the Table auto-explore strip, background exploration status pill,
 * abort lifecycle, and Canvas storyboard placement.
 */
export class AutoExploreController {
    constructor(options = {}) {
        this.stripEl = options.stripEl || (typeof document !== 'undefined' ? document.getElementById('auto-explore-strip') : null);
        this.statusPillEl = options.statusPillEl || (typeof document !== 'undefined' ? document.getElementById('auto-explore-status-pill') : null);
        this.getData = options.getData || (() => []);
        this.getSchema = options.getSchema || (() => []);
        this.getCanvasManager = options.getCanvasManager || (() => null);
        this.getAgentConfig = options.getAgentConfig || (() => ({ hasKey: false }));
        this.getDuckDBEngine = options.getDuckDBEngine || (() => (typeof window !== 'undefined' ? window.duckdbEngine : null));
        this.switchToView = options.switchToView || (() => {});
        this.openSettingsModal = options.openSettingsModal || (() => {});
        this.showToast = options.showToast || (() => {});
        this.onOpenViewLink = options.onOpenViewLink || null;

        this.dismissed = false;
        this.running = false;
        this.abortController = null;
        this.timerId = null;
        this.startedAt = 0;
        this.userInteractedWithTable = false;
        this.focusText = '';
        this.currentStep = 1;
        this.currentLabel = '';
    }

    onDatasetLoaded() {
        this.dismissed = false;
        this.userInteractedWithTable = false;
        if (!this.running) {
            this.clearStatusPill();
        }
        this.refreshStrip();
    }

    markTableInteraction() {
        if (this.running) {
            this.userInteractedWithTable = true;
        }
    }

    refreshStrip() {
        if (!this.stripEl) return;

        const data = this.getData?.();
        const hasData = Array.isArray(data) && data.length > 0;
        if (this.dismissed || !hasData) {
            this.stripEl.classList.add('hidden');
            this.stripEl.innerHTML = '';
            return;
        }

        const cfg = this.getAgentConfig?.() || {};
        this.stripEl.classList.remove('hidden');
        this.stripEl.innerHTML = '';

        const bar = document.createElement('div');
        bar.className = 'auto-explore-bar';

        const lead = document.createElement('span');
        lead.className = 'auto-explore-lead';
        lead.innerHTML = '<i class="fa-solid fa-compass" aria-hidden="true"></i> <span>Auto-Explore</span>';
        bar.appendChild(lead);

        const lineBreak = document.createElement('span');
        lineBreak.className = 'auto-explore-break';
        lineBreak.setAttribute('aria-hidden', 'true');
        bar.appendChild(lineBreak);

        if (cfg.hasKey) {
            const input = document.createElement('input');
            input.type = 'text';
            input.className = 'auto-explore-input';
            input.placeholder = 'Optional focus (e.g., revenue drivers, outliers)...';
            input.setAttribute('aria-label', 'Auto-explore focus prompt');
            input.value = this.focusText;
            input.addEventListener('input', (e) => {
                this.focusText = e.target.value;
            });
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    this.startRun(input.value);
                }
            });
            bar.appendChild(input);

            const draftBtn = document.createElement('button');
            draftBtn.type = 'button';
            draftBtn.className = 'button primary-button auto-explore-draft-btn';
            draftBtn.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> Draft Story';
            draftBtn.disabled = this.running;
            draftBtn.addEventListener('click', () => this.startRun(input.value));
            bar.appendChild(draftBtn);
        } else {
            const muted = document.createElement('span');
            muted.className = 'auto-explore-muted';
            muted.textContent = 'API key required';
            bar.appendChild(muted);

            const cfgBtn = document.createElement('button');
            cfgBtn.type = 'button';
            cfgBtn.className = 'button secondary-button auto-explore-config-btn';
            cfgBtn.textContent = 'Configure key';
            cfgBtn.addEventListener('click', () => this.openSettingsModal?.());
            bar.appendChild(cfgBtn);
        }

        const dismissBtn = document.createElement('button');
        dismissBtn.type = 'button';
        dismissBtn.className = 'icon-button auto-explore-dismiss-btn';
        dismissBtn.setAttribute('aria-label', 'Dismiss auto-explore bar');
        dismissBtn.innerHTML = '<i class="fa-solid fa-xmark" aria-hidden="true"></i>';
        dismissBtn.addEventListener('click', () => {
            this.dismissed = true;
            this.refreshStrip();
        });
        bar.appendChild(dismissBtn);

        this.stripEl.appendChild(bar);
    }

    renderRunningPill() {
        if (!this.statusPillEl) return;
        const elapsed = Math.max(0, Math.floor((Date.now() - this.startedAt) / 1000));
        this.statusPillEl.setAttribute('aria-live', 'polite');
        this.statusPillEl.classList.remove('hidden');
        this.statusPillEl.innerHTML = '';

        const icon = document.createElement('i');
        icon.className = 'fa-solid fa-spinner fa-spin';
        icon.setAttribute('aria-hidden', 'true');
        this.statusPillEl.appendChild(icon);

        const text = document.createElement('span');
        text.className = 'auto-explore-status-text';
        text.textContent = `Step ${this.currentStep}/4: ${this.currentLabel} (${elapsed}s)`;
        this.statusPillEl.appendChild(text);

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'auto-explore-cancel-btn';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('click', () => this.cancelRun());
        this.statusPillEl.appendChild(cancelBtn);
    }

    renderReadyPill() {
        if (!this.statusPillEl) return;
        this.statusPillEl.setAttribute('aria-live', 'polite');
        this.statusPillEl.classList.remove('hidden');
        this.statusPillEl.innerHTML = '';

        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'auto-explore-ready-btn';
        openBtn.innerHTML = '<i class="fa-solid fa-diagram-project" aria-hidden="true"></i> Story ready &rarr; Open Canvas';
        openBtn.addEventListener('click', () => {
            this.clearStatusPill();
            this.switchToView?.('canvas');
        });
        this.statusPillEl.appendChild(openBtn);
    }

    clearStatusPill() {
        if (this.timerId) {
            clearInterval(this.timerId);
            this.timerId = null;
        }
        if (this.statusPillEl) {
            this.statusPillEl.classList.add('hidden');
            this.statusPillEl.innerHTML = '';
        }
    }

    async startRun(focusPrompt = '') {
        if (this.running) return null;

        const cfg = this.getAgentConfig?.() || {};
        if (!cfg.hasKey) {
            this.openSettingsModal?.();
            return null;
        }

        const focus = String(focusPrompt || this.focusText || '').trim();
        this.focusText = focus;
        this.running = true;
        this.userInteractedWithTable = false;
        this.abortController = new AbortController();
        this.startedAt = Date.now();
        this.currentStep = 1;
        this.currentLabel = 'Profiling dataset';
        this.refreshStrip();
        this.renderRunningPill();

        this.timerId = setInterval(() => {
            if (this.running) this.renderRunningPill();
        }, 1000);

        const userQuery = focus
            ? `Auto-explore this dataset with focus on: ${focus}. Run targeted SQL and statistical checks, then call publish_canvas_story with 2-4 grounded sections.`
            : 'Auto-explore this dataset. Run targeted SQL and statistical checks to uncover 2-4 key patterns, segments, or anomalies, then call publish_canvas_story.';

        try {
            const activeSkills = Array.isArray(cfg.activeSkills) && cfg.activeSkills.length > 0
                ? [...new Set([...cfg.activeSkills, 'auto-explore'])]
                : ['dataviz', 'data-audit', 'auto-explore'];

            const result = await runBrowserDirectAgent({
                userQuery,
                apiKey: cfg.apiKey,
                baseUrl: cfg.baseUrl,
                model: cfg.model,
                apiVersion: cfg.apiVersion,
                activeSkills,
                duckdbEngine: this.getDuckDBEngine?.(),
                abortSignal: this.abortController.signal,
                onProgress: ({ step, toolNames }) => {
                    if (toolNames === 'publish_canvas_story') {
                        this.currentStep = 4;
                        this.currentLabel = 'Building Canvas storyboard';
                    } else if (step <= 2) {
                        this.currentStep = 2;
                        this.currentLabel = toolNames || 'Querying metrics';
                    } else {
                        this.currentStep = 3;
                        this.currentLabel = toolNames || 'Synthesizing findings';
                    }
                    this.renderRunningPill();
                }
            });

            this.running = false;
            this.abortController = null;
            if (this.timerId) {
                clearInterval(this.timerId);
                this.timerId = null;
            }
            this.refreshStrip();

            if (result?.aborted) {
                this.clearStatusPill();
                this.showToast?.('Auto-explore cancelled');
                return result;
            }

            if (!result?.storyPayload) {
                this.clearStatusPill();
                this.showToast?.('Auto-explore finished without a storyboard payload', 'warning');
                return result;
            }

            const canvasMgr = this.getCanvasManager?.();
            if (canvasMgr) {
                const existingCards = canvasMgr.cards instanceof Map
                    ? Array.from(canvasMgr.cards.values())
                    : (canvasMgr.exportState?.()?.cards || []);
                const layoutItems = computeStoryboardLayout(existingCards, result.storyPayload);
                const data = this.getData?.();

                for (const { cardData, coords } of layoutItems) {
                    if (cardData.type === 'vega' && cardData.payload?.spec) {
                        const spec = cardData.payload.spec;
                        if ((!spec.data || !spec.data.values || spec.data.values.length === 0) && Array.isArray(data) && data.length > 0) {
                            cardData.payload.spec = { ...spec, data: { values: data } };
                        }
                    }
                    canvasMgr.addCard({ ...cardData, ...coords }, { silent: true });
                }
                canvasMgr.fitAll?.();
            }

            if (!this.userInteractedWithTable) {
                this.clearStatusPill();
                this.switchToView?.('canvas');
                this.showToast?.('Storyboard drafted on Canvas');
            } else {
                this.renderReadyPill();
            }

            return result;
        } catch (err) {
            this.running = false;
            this.abortController = null;
            this.clearStatusPill();
            this.refreshStrip();
            this.showToast?.(err?.message || 'Auto-explore failed', 'error');
            return null;
        }
    }

    cancelRun() {
        if (this.abortController) {
            this.abortController.abort();
            this.abortController = null;
        }
        this.running = false;
        this.clearStatusPill();
        this.refreshStrip();
    }

    destroy() {
        this.cancelRun();
        if (this.stripEl) this.stripEl.innerHTML = '';
        if (this.statusPillEl) this.statusPillEl.innerHTML = '';
    }
}
