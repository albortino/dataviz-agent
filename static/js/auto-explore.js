import { runBrowserDirectAgent } from './browser-agent.js';

const COL_WIDTH = 460;
const GAP_X = 32;
const GAP_Y = 16;
const STORY_MARGIN = 80;
const SUMMARY_HEIGHT = 180;
const SUMMARY_GAP_BELOW = 24;
const VEGA_HEIGHT = 300;
const NARRATIVE_HEIGHT = 200;
const VIEW_LINK_HEIGHT = 156;
const START_X = 60;
const START_Y = 60;

/**
 * Normalize a raw Vega-Lite spec (object or JSON string) for crisp rendering inside a Canvas card.
 */
function normalizeVegaSpec(rawSpec) {
    let spec = rawSpec;
    if (typeof spec === 'string') {
        try {
            spec = JSON.parse(spec);
        } catch {
            return null;
        }
    }
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
    if (!spec.mark && !spec.layer && !spec.facet && !spec.hconcat && !spec.vconcat && !spec.concat) {
        return null;
    }
    return {
        $schema: 'https://vega.github.io/schema/vega-lite/v5.json',
        width: 'container',
        height: 220,
        ...spec
    };
}

function extractSectionSpecs(sec) {
    if (!sec || typeof sec !== 'object') return [];
    const rawList = [];
    if (sec.vega_spec !== undefined && sec.vega_spec !== null) rawList.push(sec.vega_spec);
    if (Array.isArray(sec.vega_specs)) rawList.push(...sec.vega_specs);
    return rawList.map(normalizeVegaSpec).filter(Boolean);
}

/**
 * Find a guaranteed non-overlapping free region on the Canvas for a storyboard block.
 * Prefers open space to the right (aligned at START_Y) when the canvas is compact,
 * or below existing content when the canvas is already wide.
 */
export function findFreeStoryboardOrigin(existingCards = [], storyWidth = COL_WIDTH, storyHeight = 700) {
    const cardsList = Array.isArray(existingCards)
        ? existingCards
        : (existingCards instanceof Map ? Array.from(existingCards.values()) : []);

    if (cardsList.length === 0) {
        return { x: START_X, y: START_Y };
    }

    const boxes = cardsList.map((c) => {
        const defaultW = c.type === 'shape' ? 120 : (c.type === 'text' ? 320 : 440);
        const defaultH = c.type === 'shape' ? 120 : (c.type === 'view-link' ? 180 : (c.type === 'text' ? 160 : 320));
        return {
            x: Number.isFinite(c.x) ? c.x : 0,
            y: Number.isFinite(c.y) ? c.y : 0,
            w: Number.isFinite(c.width) ? c.width : (c.el?.offsetWidth || defaultW),
            h: Number.isFinite(c.height) ? c.height : (c.el?.offsetHeight || defaultH)
        };
    });

    const overlapsAny = (x, y, w, h) => boxes.some((b) => (
        x < b.x + b.w + STORY_MARGIN &&
        x + w + STORY_MARGIN > b.x &&
        y < b.y + b.h + STORY_MARGIN &&
        y + h + STORY_MARGIN > b.y
    ));

    const minX = Math.min(...boxes.map(b => b.x));
    const minY = Math.min(...boxes.map(b => b.y));
    const maxRight = Math.max(...boxes.map(b => b.x + b.w));
    const maxBottom = Math.max(...boxes.map(b => b.y + b.h));
    const existingSpanX = maxRight - minX;

    const rightCandidate = { x: maxRight + STORY_MARGIN, y: START_Y };
    const rightAlignedCandidate = { x: maxRight + STORY_MARGIN, y: minY };
    const belowCandidate = { x: Math.max(START_X, minX), y: maxBottom + STORY_MARGIN };

    const candidates = existingSpanX > 2000
        ? [belowCandidate, rightCandidate, rightAlignedCandidate]
        : [rightCandidate, belowCandidate, rightAlignedCandidate];

    for (const pt of candidates) {
        if (!overlapsAny(pt.x, pt.y, storyWidth, storyHeight)) {
            return pt;
        }
    }

    // Fallback guaranteed free slot to the right of all existing bounding boxes
    return { x: maxRight + STORY_MARGIN, y: START_Y };
}

/**
 * Compute deterministic storyboard card positions on the Canvas.
 * Pure layout function: places a wide summary card on top and 1 column per section below
 * inside a guaranteed non-overlapping free region of the Canvas.
 */
export function computeStoryboardLayout(existingCards = [], storyPayload = {}) {
    const cardsList = Array.isArray(existingCards)
        ? existingCards
        : (existingCards instanceof Map ? Array.from(existingCards.values()) : []);

    const sections = Array.isArray(storyPayload?.sections) ? storyPayload.sections : [];
    const colCount = Math.max(1, sections.length);
    const summaryWidth = Math.max(COL_WIDTH, colCount * COL_WIDTH + (colCount - 1) * GAP_X);

    // Pre-calculate storyboard total height for accurate free-space placement
    const sectionSpecs = sections.map(extractSectionSpecs);
    const maxColHeight = sections.reduce((maxH, sec, idx) => {
        if (!sec || typeof sec !== 'object') return maxH;
        let h = sectionSpecs[idx].length * (VEGA_HEIGHT + GAP_Y) + NARRATIVE_HEIGHT;
        if (sec.view_link && typeof sec.view_link === 'object') {
            h += GAP_Y + VIEW_LINK_HEIGHT;
        }
        return Math.max(maxH, h);
    }, NARRATIVE_HEIGHT);
    const totalStoryHeight = SUMMARY_HEIGHT + SUMMARY_GAP_BELOW + maxColHeight;

    const { x: offsetX, y: offsetY } = findFreeStoryboardOrigin(cardsList, summaryWidth, totalStoryHeight);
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
                y: offsetY,
                width: summaryWidth,
                height: SUMMARY_HEIGHT
            }
        }
    ];

    const sectionStartY = offsetY + SUMMARY_HEIGHT + SUMMARY_GAP_BELOW;

    sections.forEach((sec, idx) => {
        if (!sec || typeof sec !== 'object') return;
        const colX = offsetX + idx * (COL_WIDTH + GAP_X);
        let curY = sectionStartY;

        const specs = sectionSpecs[idx];
        specs.forEach((spec, chartIdx) => {
            const chartTitle = typeof spec.title === 'string'
                ? spec.title
                : (specs.length > 1 ? `${sec.title || `Section ${idx + 1}`} (${chartIdx + 1})` : (sec.title || `Chart ${idx + 1}`));
            items.push({
                cardData: {
                    type: 'vega',
                    title: chartTitle,
                    payload: { spec },
                    source: {
                        origin: 'agent',
                        datasetName: 'Auto-Explore',
                        timestamp: now
                    }
                },
                coords: { x: colX, y: curY, width: COL_WIDTH, height: VEGA_HEIGHT }
            });
            curY += VEGA_HEIGHT + GAP_Y;
        });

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
            ? `Draft a visual data story on the Canvas with focus on: ${focus}. Run targeted SQL and statistical checks, then call publish_canvas_story with 2-4 grounded sections. Each section MUST include a valid Vega-Lite chart (vega_spec using exact schema column names) paired with a concise narrative insight.`
            : 'Draft a visual data story on the Canvas. Run targeted SQL and statistical checks to uncover 2-4 key patterns, segments, distributions, or anomalies, then call publish_canvas_story with 2-4 sections where each section includes a valid Vega-Lite chart (vega_spec using exact schema column names) plus a concise narrative insight.';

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
