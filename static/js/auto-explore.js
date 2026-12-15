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
        this.userInteractedWithTable = false;
        if (!this.running) {
            this.clearStatusPill();
        }
    }

    markTableInteraction() {
        if (this.running) {
            this.userInteractedWithTable = true;
        }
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
                directBrowser: cfg.directBrowser !== false,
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

                for (const { cardData, coords } of layoutItems) {
                    if (cardData.type === 'vega' && cardData.payload?.spec) {
                        const spec = cardData.payload.spec;
                        if (!Array.isArray(spec.data?.values) || spec.data.values.length === 0) {
                            cardData.payload.dataRef = 'active-dataset';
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
            this.clearStatusPill();
            this.showToast?.(err?.message || 'Auto-explore failed', 'error');
            return null;
        } finally {
            if (this.timerId) {
                clearInterval(this.timerId);
                this.timerId = null;
            }
            this.running = false;
            this.abortController = null;
        }
    }

    cancelRun() {
        if (this.abortController) {
            this.abortController.abort();
            this.abortController = null;
        }
        if (this.timerId) {
            clearInterval(this.timerId);
            this.timerId = null;
        }
        this.running = false;
        this.clearStatusPill();
    }

    destroy() {
        this.cancelRun();
        if (this.statusPillEl) this.statusPillEl.innerHTML = '';
    }
}
