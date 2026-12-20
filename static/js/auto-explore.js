import { runBrowserDirectAgent } from './browser-agent.js';
import { isAgentCard } from './canvas.js';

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
export function normalizeVegaSpec(rawSpec) {
    let spec = rawSpec;
    if (typeof spec === 'string') {
        try {
            spec = JSON.parse(spec);
        } catch {
            return null;
        }
    }
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
    if (!spec.mark && !spec.layer && !spec.facet && !spec.repeat && !spec.spec && !spec.hconcat && !spec.vconcat && !spec.concat) {
        return null;
    }
    const isCompound = Boolean(spec.hconcat || spec.vconcat || spec.concat || spec.facet || spec.repeat);
    if (isCompound) {
        return {
            $schema: 'https://vega.github.io/schema/vega-lite/v5.json',
            ...spec
        };
    }
    const maxCardWidth = COL_WIDTH - 40;
    const width = (typeof spec.width === 'number' && spec.width > 0 && spec.width < maxCardWidth)
        ? spec.width
        : 'container';
    const height = (typeof spec.height === 'number' && spec.height > 0)
        ? Math.min(spec.height, 600)
        : 220;
    return {
        $schema: 'https://vega.github.io/schema/vega-lite/v5.json',
        ...spec,
        width,
        height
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
    const datasetName = storyPayload?.datasetName || 'Dataset';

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
                    datasetName,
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
            const payload = { spec };
            if (!Array.isArray(spec.data?.values) || spec.data.values.length === 0) {
                payload.dataRef = 'active-dataset';
            }
            items.push({
                cardData: {
                    type: 'vega',
                    title: chartTitle,
                    payload,
                    source: {
                        origin: 'agent',
                        datasetName,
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
                    datasetName,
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
                        datasetName,
                        timestamp: now
                    }
                },
                coords: { x: colX, y: curY, width: COL_WIDTH, height: VIEW_LINK_HEIGHT }
            });
        }
    });

    return items;
}

export function ensureAgentPrefix(text, prefix = 'AGENT:') {
    const trimmed = String(text ?? '').trimStart();
    if (!trimmed) return prefix;
    return /^AGENT\b/i.test(trimmed) ? trimmed : `${prefix} ${trimmed}`;
}

function stripVegaDataValues(spec) {
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
    const compact = {};
    const keys = ['title', 'description', 'mark', 'encoding', 'transform', 'layer', 'facet', 'hconcat', 'vconcat', 'concat', 'params', 'resolve'];
    for (const k of keys) {
        if (spec[k] !== undefined) compact[k] = spec[k];
    }
    if (Array.isArray(spec.data?.values)) {
        compact.data = { inline_rows_omitted: spec.data.values.length };
    }
    return compact;
}

export function readAgentCanvasMemory(canvasMgr, { maxChars = 16000 } = {}) {
    if (!canvasMgr) return { cards: [], text: '' };
    canvasMgr.flushPendingEdits?.();

    const allCards = canvasMgr.cards instanceof Map
        ? Array.from(canvasMgr.cards.values())
        : (canvasMgr.exportState?.()?.cards || []);

    const agentCards = allCards.filter(isAgentCard);
    if (agentCards.length === 0) return { cards: [], text: '' };

    // Keep newest AGENT cards and latest user edits when truncating to maxChars.
    const selected = [];
    let usedChars = 0;
    let omittedCount = 0;

    for (let i = agentCards.length - 1; i >= 0; i--) {
        const card = agentCards[i];
        let entry = '';
        if (card.type === 'text' || card.type === 'markdown') {
            const rawContent = String(card.payload?.content || '');
            const userEdited = Boolean(card.meta?.userEdited) || (
                card.meta?.lastAgentContent !== undefined && rawContent !== card.meta.lastAgentContent
            );
            entry = `- [text id=${card.id}${userEdited ? ' | USER EDITED' : ''}]\n${rawContent.trim()}`;
        } else if (card.type === 'vega') {
            const compactSpec = stripVegaDataValues(card.payload?.spec);
            entry = `- [vega id=${card.id} title=${JSON.stringify(card.title || '')}]\n${JSON.stringify(compactSpec)}`;
        }
        if (!entry) continue;

        if (usedChars + entry.length > maxChars) {
            if (selected.length === 0) {
                selected.push(`${entry.slice(0, Math.max(0, maxChars - 18))}\n... [truncated]`);
                omittedCount = i;
            } else {
                omittedCount = i + 1;
            }
            break;
        }
        selected.push(entry);
        usedChars += entry.length + 2;
    }

    selected.reverse();
    if (omittedCount > 0) {
        selected.unshift(`... [${omittedCount} older AGENT card(s) omitted]`);
    }

    return {
        cards: agentCards,
        text: selected.join('\n\n')
    };
}

export function createCanvasToolHandlers(canvasMgr, { onCardWritten, getDatasetName } = {}) {
    const activeDatasetName = () => getDatasetName?.() || 'Dataset';
    return {
        createTextCard({ content } = {}) {
            if (!canvasMgr) return { ok: false, error: 'Canvas manager is unavailable.' };
            if (typeof content !== 'string' || !content.trim()) {
                return { ok: false, error: 'Validation Error: content must be a non-empty string.' };
            }
            const prefixed = ensureAgentPrefix(content);
            const existingCards = canvasMgr.cards instanceof Map
                ? canvasMgr.cards
                : (canvasMgr.exportState?.()?.cards || []);
            const coords = findFreeStoryboardOrigin(existingCards, 340, 180);
            const card = canvasMgr.addCard({
                type: 'text',
                title: 'AGENT Note',
                width: 340,
                height: 180,
                payload: { content: prefixed },
                meta: { lastAgentContent: prefixed, userEdited: false },
                source: {
                    origin: 'agent',
                    datasetName: activeDatasetName(),
                    timestamp: Date.now()
                },
                ...coords
            }, { silent: true });

            if (!card) return { ok: false, error: 'Failed to create text card.' };
            onCardWritten?.(card);
            return { ok: true, card_id: card.id };
        },

        createVegaCard({ title, vega_spec } = {}) {
            if (!canvasMgr) return { ok: false, error: 'Canvas manager is unavailable.' };
            const spec = normalizeVegaSpec(vega_spec);
            if (!spec) {
                return { ok: false, error: 'Validation Error: vega_spec must be a valid Vega-Lite spec with mark, layer, facet, or concat.' };
            }
            const fallbackTitle = typeof spec.title === 'string' ? spec.title : 'Chart';
            const prefixedTitle = ensureAgentPrefix(title || fallbackTitle);
            const payload = { spec };
            if (!Array.isArray(spec.data?.values) || spec.data.values.length === 0) {
                payload.dataRef = 'active-dataset';
            }
            const existingCards = canvasMgr.cards instanceof Map
                ? canvasMgr.cards
                : (canvasMgr.exportState?.()?.cards || []);
            const coords = findFreeStoryboardOrigin(existingCards, 440, 300);
            const card = canvasMgr.addCard({
                type: 'vega',
                title: prefixedTitle,
                width: 440,
                height: 300,
                payload,
                source: {
                    origin: 'agent',
                    datasetName: activeDatasetName(),
                    timestamp: Date.now()
                },
                ...coords
            }, { silent: true });

            if (!card) return { ok: false, error: 'Failed to create Vega card.' };
            canvasMgr.refreshCardBadges?.();
            onCardWritten?.(card);
            return { ok: true, card_id: card.id };
        },

        updateTextCard({ card_id, content, mode } = {}) {
            if (!canvasMgr) return { ok: false, error: 'Canvas manager is unavailable.' };
            if (typeof card_id !== 'string' || !card_id.trim()) {
                return { ok: false, error: 'Validation Error: card_id is required.' };
            }
            if (typeof content !== 'string' || !content.trim()) {
                return { ok: false, error: 'Validation Error: content must be a non-empty string.' };
            }
            const existing = canvasMgr.cards instanceof Map ? canvasMgr.cards.get(card_id) : null;
            if (!existing) {
                return { ok: false, error: `Card '${card_id}' not found on Canvas.` };
            }
            if (existing.type !== 'text' && existing.type !== 'markdown') {
                return { ok: false, error: `Card '${card_id}' is not a text card.` };
            }
            if (!isAgentCard(existing)) {
                return { ok: false, error: `Card '${card_id}' does not start with AGENT and cannot be read or modified.` };
            }

            const safeMode = mode === 'append' ? 'append' : 'replace';
            const nextContent = safeMode === 'append' ? content.trim() : ensureAgentPrefix(content);
            const res = canvasMgr.updateCard(card_id, {
                content: nextContent,
                mode: safeMode,
                fromAgent: true
            });
            if (!res) return { ok: false, error: `Failed to update card '${card_id}'.` };
            onCardWritten?.(res.card);
            return {
                ok: true,
                card_id,
                mode: res.mode,
                preserved_user_edits: res.mode === 'appended'
            };
        }
    };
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
        this.getDatasetName = options.getDatasetName || null;
        this.getCanvasManager = options.getCanvasManager || (() => null);
        this.getAgentConfig = options.getAgentConfig || (() => ({ hasKey: false }));
        this.getDuckDBEngine = options.getDuckDBEngine || (() => (typeof window !== 'undefined' ? window.duckdbEngine : null));
        this.switchToView = options.switchToView || (() => {});
        this.openSettingsModal = options.openSettingsModal || (() => {});
        this.showToast = options.showToast || (() => {});
        this.onOpenViewLink = options.onOpenViewLink || null;
        this.isCopilotBusy = options.isCopilotBusy || (() => false);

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
        this.focusText = '';
        if (this.running) {
            this.cancelRun();
        } else {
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
        const label = `Step ${this.currentStep}/4: ${this.currentLabel} (${elapsed}s)`;
        const existingText = this.statusPillEl.querySelector('.auto-explore-status-text');
        if (existingText) {
            existingText.textContent = label;
            return;
        }

        this.statusPillEl.setAttribute('aria-live', 'polite');
        this.statusPillEl.classList.remove('hidden');
        this.statusPillEl.innerHTML = '';

        const icon = document.createElement('i');
        icon.className = 'fa-solid fa-spinner fa-spin';
        icon.setAttribute('aria-hidden', 'true');
        this.statusPillEl.appendChild(icon);

        const text = document.createElement('span');
        text.className = 'auto-explore-status-text';
        text.textContent = label;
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
        openBtn.innerHTML = '<i class="fa-solid fa-diagram-project" aria-hidden="true"></i> Exploration ready &rarr; Open Canvas';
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
        if (this.isCopilotBusy?.()) {
            this.showToast?.('Wait for Copilot to finish before running Auto-Explore', 'warning');
            return null;
        }

        const cfg = this.getAgentConfig?.() || {};
        if (!cfg.hasKey) {
            this.openSettingsModal?.();
            return null;
        }

        const runId = (this._runId = (this._runId || 0) + 1);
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
            if (this._runId === runId && this.running) this.renderRunningPill();
        }, 1000);

        const canvasMgr = this.getCanvasManager?.();
        const canvasMemory = readAgentCanvasMemory(canvasMgr).text;
        const writtenCards = [];
        const canvasTools = createCanvasToolHandlers(canvasMgr, {
            getDatasetName: this.getDatasetName,
            onCardWritten: (card) => {
                if (card) writtenCards.push(card);
            }
        });
        const signal = this.abortController.signal;

        const userQuery = focus
            ? `Auto-explore the dataset with focus on: ${focus}. Run targeted SQL/statistical checks, then write concise AGENT text notes (create_canvas_text_card) and at least 2 distinct Vega-Lite chart cards (create_canvas_vega_card) onto the Canvas.`
            : 'Auto-explore the dataset. Run targeted SQL/statistical checks to uncover 2-4 key patterns, segments, distributions, or anomalies, then write concise AGENT text notes (create_canvas_text_card) and at least 2 distinct Vega-Lite chart cards (create_canvas_vega_card) onto the Canvas.';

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
                duckdbEngine: this.getDuckDBEngine?.() || cfg.duckdbEngine,
                canvasTools,
                canvasMemory,
                abortSignal: signal,
                onProgress: ({ step, toolNames }) => {
                    if (this._runId !== runId) return;
                    const hasCanvasTool = Array.isArray(toolNames)
                        ? toolNames.some(n => String(n).includes('create_canvas_'))
                        : String(toolNames || '').includes('create_canvas_');
                    const displayTools = Array.isArray(toolNames) ? toolNames.join(', ') : toolNames;
                    if (hasCanvasTool) {
                        this.currentStep = 4;
                        this.currentLabel = 'Writing Canvas cards';
                    } else if (step <= 2) {
                        this.currentStep = 2;
                        this.currentLabel = displayTools || 'Querying metrics';
                    } else {
                        this.currentStep = 3;
                        this.currentLabel = displayTools || 'Synthesizing findings';
                    }
                    this.renderRunningPill();
                }
            });

            if (this._runId !== runId) return result;

            if (!this.running || signal.aborted || result?.aborted) {
                this.clearStatusPill();
                this.showToast?.('Auto-explore cancelled');
                return result;
            }

            if (writtenCards.length === 0) {
                this.clearStatusPill();
                this.showToast?.('Auto-Explore finished without creating Canvas cards', 'warning');
                return result;
            }

            canvasMgr?.fitAll?.();

            if (!this.userInteractedWithTable) {
                this.clearStatusPill();
                this.switchToView?.('canvas');
                this.showToast?.('Auto-Explore finished on Canvas');
            } else {
                if (this.timerId) {
                    clearInterval(this.timerId);
                    this.timerId = null;
                }
                this.renderReadyPill();
            }

            return result;
        } catch (err) {
            if (this._runId !== runId) return null;
            this.clearStatusPill();
            this.showToast?.(err?.message || 'Auto-explore failed', 'error');
            return null;
        } finally {
            if (this._runId === runId) {
                if (this.timerId) {
                    clearInterval(this.timerId);
                    this.timerId = null;
                }
                this.running = false;
                this.abortController = null;
            }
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
