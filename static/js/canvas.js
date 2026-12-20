/**
 * Insight Canvas Manager (Phase 2)
 *
 * Implements an infinite 2D storytelling workspace with D3 pan/zoom,
 * drag-and-drop card positioning, isolated visual rendering, and state persistence.
 */

import { escapeHtml } from './studio-utils.js';
import { validateCardColumns, normalizeViewLinkTarget } from './deep-link.js';

function formatTimestamp(ts) {
    if (!ts) return '';
    const date = new Date(ts);
    if (isNaN(date.getTime())) return '';
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function getViewLinkTargetLabel(card) {
    return normalizeViewLinkTarget(card?.payload) === 'explorer' ? 'Explorer' : 'Table';
}

export function isAgentCard(card) {
    if (!card || typeof card !== 'object') return false;
    if (card.type === 'text') {
        return /^AGENT\b/i.test(String(card.payload?.content || '').trimStart());
    }
    if (card.type === 'vega') {
        return /^AGENT\b/i.test(String(card.title || '').trimStart());
    }
    return false;
}

export class CanvasManager {
    constructor(options = {}) {
        const { container, getData, onOpenVega, onOpenMermaid, onOpenSankey, onOpenViewLink, onToast, onDirty, readOnly = false } = options;
        this.container = container;
        this.world = container ? container.querySelector('#canvas-world') : null;
        this.dock = container ? container.querySelector('#canvas-control-dock') : null;
        this.zoomLevelEl = container ? container.querySelector('#canvas-zoom-level') : null;
        this.cardCountEl = document.getElementById('canvas-card-count');

        this.getData = typeof getData === 'function' ? getData : (() => []);
        this.onOpenVega = onOpenVega;
        this.onOpenMermaid = onOpenMermaid;
        this.onOpenSankey = onOpenSankey;
        this.onOpenViewLink = onOpenViewLink || null;
        this.onToast = typeof onToast === 'function' ? onToast : null;
        this.onDirty = typeof onDirty === 'function' ? onDirty : null;
        this.readOnly = Boolean(readOnly);

        this.cards = new Map();
        this.currentScale = 1.0;
        this.panX = 0;
        this.panY = 0;
        this.nextZIndex = 10;
        this.zoomBehavior = null;
        this.selectedShapeId = null;

        this._toastTimeout = null;
        this._boundPinHandler = (e) => {
            if (this.readOnly) return;
            if (e && e.detail) {
                this.addCard(e.detail);
            }
        };
        this._boundCanvasPointerDown = (e) => {
            if (!this.selectedShapeId) return;
            if (!e.target?.closest?.('.canvas-shape-node')) {
                this.selectShape(null);
            }
        };
        this._boundKeyDown = (e) => {
            if (this.readOnly) return;
            if (!this.selectedShapeId) return;
            if (e.key !== 'Delete' && e.key !== 'Backspace') return;
            const active = typeof document !== 'undefined' ? document.activeElement : null;
            if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)) return;
            const id = this.selectedShapeId;
            this.selectShape(null);
            this.removeCard(id);
        };

        this.init();
    }

    init() {
        if (typeof window !== 'undefined') {
            window.addEventListener('dataviz:pin-card', this._boundPinHandler);
            window.addEventListener('keydown', this._boundKeyDown);
        }
        if (this.container) {
            this.container.addEventListener('pointerdown', this._boundCanvasPointerDown);
        }

        this.initD3Zoom();
        this.bindDockControls();
        this.updateCardCountBadge();
    }

    destroy() {
        if (typeof window !== 'undefined') {
            window.removeEventListener('dataviz:pin-card', this._boundPinHandler);
            window.removeEventListener('keydown', this._boundKeyDown);
        }
        if (this.container) {
            this.container.removeEventListener('pointerdown', this._boundCanvasPointerDown);
        }
    }

    clientToWorld(clientX, clientY) {
        const rect = this.container?.getBoundingClientRect?.() || { left: 0, top: 0 };
        const scale = this.currentScale || 1.0;
        return {
            x: (clientX - rect.left - (this.panX || 0)) / scale,
            y: (clientY - rect.top - (this.panY || 0)) / scale
        };
    }

    applyCardTransform(cardEl, card) {
        if (!cardEl || !card) return;
        const rot = card.type === 'shape' ? (Number(card.payload?.rotation) || 0) : 0;
        cardEl.style.transform = rot
            ? `translate3d(${card.x}px, ${card.y}px, 0) rotate(${rot}deg)`
            : `translate3d(${card.x}px, ${card.y}px, 0)`;
    }

    selectShape(cardId) {
        if (this.selectedShapeId && this.selectedShapeId !== cardId) {
            const prev = this.cards.get(this.selectedShapeId);
            prev?.el?.classList?.remove('is-selected');
        }
        this.selectedShapeId = cardId || null;
        if (this.selectedShapeId) {
            const next = this.cards.get(this.selectedShapeId);
            next?.el?.classList?.add('is-selected');
        }
    }

    initD3Zoom() {
        if (!this.container || typeof window === 'undefined' || !window.d3) return;

        const d3 = window.d3;
        this.zoomBehavior = d3.zoom()
            .scaleExtent([0.15, 3.0])
            .filter((event) => {
                // Allow wheel zooming everywhere across canvas container
                if (event.type === 'wheel') return true;
                // Prevent drag-pan when interacting with cards, text notes, or the control dock
                if (event.target && event.target.closest) {
                    if (event.target.closest('.canvas-card') || event.target.closest('.canvas-text-note') || event.target.closest('.canvas-shape-node') || event.target.closest('.canvas-floating-dock')) {
                        return false;
                    }
                }
                return !event.button;
            })
            .on('zoom', (event) => {
                const { x, y, k } = event.transform;
                this.panX = x;
                this.panY = y;
                this.currentScale = k;
                this.applyTransform();
            });

        d3.select(this.container).call(this.zoomBehavior);
        // Disable double-click zoom to preserve double-click interactions (like editing notes)
        d3.select(this.container).on('dblclick.zoom', null);
    }

    applyTransform() {
        if (this.world) {
            this.world.style.transform = `translate3d(${this.panX}px, ${this.panY}px, 0) scale(${this.currentScale})`;
        }
        if (this.zoomLevelEl) {
            this.zoomLevelEl.textContent = `${Math.round(this.currentScale * 100)}%`;
        }
    }

    bindDockControls() {
        if (!this.container) return;

        const noteBtn = this.container.querySelector('#canvas-add-note-btn');
        if (noteBtn) {
            noteBtn.addEventListener('click', () => this.addTextNote());
        }

        this.container.addEventListener('dblclick', (event) => {
            if (event.target && event.target.closest) {
                if (event.target.closest('.canvas-card') || event.target.closest('.canvas-text-note') || event.target.closest('.canvas-shape-node') || event.target.closest('.canvas-floating-dock')) {
                    return;
                }
            }
            const rect = this.container.getBoundingClientRect();
            const worldX = Math.round((event.clientX - rect.left - this.panX) / this.currentScale) - 160;
            const worldY = Math.round((event.clientY - rect.top - this.panY) / this.currentScale) - 80;
            this.addTextNote({ x: worldX, y: worldY }, { silent: true });
        });

        const shapeBtn = this.container.querySelector('#canvas-add-shape-btn');
        const shapeMenu = this.container.querySelector('#canvas-shape-menu');
        if (shapeBtn && shapeMenu) {
            shapeBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                const isHidden = shapeMenu.classList.toggle('hidden');
                shapeBtn.setAttribute('aria-expanded', String(!isHidden));
            });
            shapeMenu.querySelectorAll('.canvas-shape-opt').forEach(opt => {
                opt.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const shape = opt.dataset.shape || 'arrow';
                    shapeMenu.classList.add('hidden');
                    shapeBtn.setAttribute('aria-expanded', 'false');
                    this.addShape(shape);
                });
            });
            document.addEventListener('click', (e) => {
                if (!shapeMenu.classList.contains('hidden') && !e.target.closest('.canvas-shape-picker')) {
                    shapeMenu.classList.add('hidden');
                    shapeBtn.setAttribute('aria-expanded', 'false');
                }
            });
        }

        const arrangeBtn = this.container.querySelector('#canvas-arrange-btn');
        if (arrangeBtn) {
            arrangeBtn.addEventListener('click', () => this.tidyGrid());
        }

        const fitBtn = this.container.querySelector('#canvas-fit-btn');
        if (fitBtn) {
            fitBtn.addEventListener('click', () => this.fitAll());
        }

        const zoomInBtn = this.container.querySelector('#canvas-zoom-in-btn');
        if (zoomInBtn) {
            zoomInBtn.addEventListener('click', () => this.zoomBy(1.25));
        }

        const zoomOutBtn = this.container.querySelector('#canvas-zoom-out-btn');
        if (zoomOutBtn) {
            zoomOutBtn.addEventListener('click', () => this.zoomBy(0.8));
        }
    }

    zoomBy(factor) {
        if (this.zoomBehavior && this.container && typeof window !== 'undefined' && window.d3) {
            window.d3.select(this.container)
                .transition()
                .duration(200)
                .call(this.zoomBehavior.scaleBy, factor);
        } else {
            const nextScale = Math.max(0.15, Math.min(3.0, this.currentScale * factor));
            this.currentScale = nextScale;
            this.applyTransform();
        }
    }

    addTextNote(coords = {}, options = {}) {
        const cardData = {
            type: 'text',
            title: 'Text',
            payload: {
                content: ''
            },
            source: {
                origin: 'user',
                datasetName: 'Text Note',
                timestamp: Date.now()
            }
        };
        if (Number.isFinite(coords?.x)) cardData.x = coords.x;
        if (Number.isFinite(coords?.y)) cardData.y = coords.y;
        const card = this.addCard(cardData, options);
        if (card) this.selectShape(card.id);
        return card;
    }

    addNoteCard() {
        return this.addTextNote();
    }

    addShape(shape = 'arrow', coords = {}, options = { silent: true }) {
        const isLinear = shape === 'arrow' || shape === 'line';
        const cardData = {
            type: 'shape',
            title: shape.charAt(0).toUpperCase() + shape.slice(1),
            width: isLinear ? 160 : 110,
            height: isLinear ? 48 : 110,
            payload: {
                shape,
                color: '#2563eb',
                rotation: 0
            },
            source: {
                origin: 'user',
                datasetName: 'Shape',
                timestamp: Date.now()
            }
        };
        if (Number.isFinite(coords?.x)) cardData.x = coords.x;
        if (Number.isFinite(coords?.y)) cardData.y = coords.y;
        const card = this.addCard(cardData, options);
        if (card) this.selectShape(card.id);
        return card;
    }

    addCard(cardData = {}, options = {}) {
        if (!cardData) return null;

        const id = cardData.id || `card-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const type = cardData.type || 'markdown';
        const isText = (type === 'text');
        const isShape = (type === 'shape');
        const isViewLink = (type === 'view-link');
        const defaultTitle = isText
            ? 'Text'
            : (isShape ? 'Shape' : (isViewLink ? `${getViewLinkTargetLabel(cardData)} View` : (type === 'markdown' ? 'Note' : 'Insight Card')));
        const title = cardData.title || defaultTitle;
        const defaultWidth = isText ? 320 : (isShape ? 120 : (isViewLink ? 420 : 440));
        const defaultHeight = isText ? 160 : (isShape ? 120 : (isViewLink ? null : 320));
        const width = Number.isFinite(cardData.width) ? cardData.width : defaultWidth;
        const height = Number.isFinite(cardData.height) ? cardData.height : defaultHeight;
        const zIndex = Number.isFinite(cardData.zIndex) ? cardData.zIndex : ++this.nextZIndex;
        if (zIndex > this.nextZIndex) this.nextZIndex = zIndex;
        // Remove previous DOM node if adding a card with an existing ID.
        if (this.cards.has(id)) {
            this.cards.get(id)?.el?.remove?.();
        }
        const payload = cardData.payload ? JSON.parse(JSON.stringify(cardData.payload)) : {};
        const source = {
            ...(cardData.source || {}),
            origin: cardData.source?.origin || 'user',
            datasetName: cardData.source?.datasetName || (isText ? 'Text Note' : ''),
            timestamp: cardData.source?.timestamp || Date.now()
        };

        // Honor explicit finite coordinates so restored/auto-laid-out cards are not shifted
        let x = Number.isFinite(cardData.x) ? cardData.x : undefined;
        let y = Number.isFinite(cardData.y) ? cardData.y : undefined;
        if (x === undefined || y === undefined) {
            const count = this.cards.size;
            const viewW = this.container?.clientWidth || 800;
            const viewH = this.container?.clientHeight || 600;
            const centerWorldX = (-this.panX + viewW / 2) / this.currentScale - (width / 2);
            const estHeight = height || 200;
            const centerWorldY = (-this.panY + viewH / 2) / this.currentScale - (estHeight / 2);
            const stagger = (count % 8) * 28;
            if (x === undefined) x = Math.round(centerWorldX + stagger);
            if (y === undefined) y = Math.round(centerWorldY + stagger);
        }

        const card = {
            id,
            type,
            title,
            x,
            y,
            width,
            height,
            zIndex,
            payload,
            source,
            ...(cardData.meta ? { meta: JSON.parse(JSON.stringify(cardData.meta)) } : {}),
            staleMissingColumns: Array.isArray(cardData.staleMissingColumns) ? [...cardData.staleMissingColumns] : [],
            el: null
        };

        const cardEl = this.createCardDOM(card);
        card.el = cardEl;

        if (this.world) {
            this.world.appendChild(cardEl);
        }

        if (card.type !== 'text' && card.type !== 'shape') {
            this.mountCardBody(card, cardEl.querySelector('.canvas-card-body'));
            this.initCardDrag(cardEl, card);
        }

        this.cards.set(id, card);
        this.updateCardCountBadge();

        if (!options.silent) {
            this.showToast('Pinned to Canvas');
            this.onDirty?.({ action: 'add', id });
        }

        return card;
    }

    removeCard(cardId) {
        if (this.selectedShapeId === cardId) {
            this.selectedShapeId = null;
        }
        const card = this.cards.get(cardId);
        if (card) {
            if (card.el) {
                card.el.remove();
            }
            this.cards.delete(cardId);
            this.updateCardCountBadge();
        }
    }

    createCardDOM(card) {
        if (card.type === 'text') {
            return this.createTextNoteDOM(card);
        }
        if (card.type === 'shape') {
            return this.createShapeDOM(card);
        }

        const cardEl = document.createElement('div');
        cardEl.id = card.id;
        cardEl.className = `canvas-card card-${card.type}`;
        cardEl.style.transform = `translate3d(${card.x}px, ${card.y}px, 0)`;
        cardEl.style.zIndex = card.zIndex;
        if (card.width) cardEl.style.width = `${card.width}px`;
        if (card.height) cardEl.style.height = `${card.height}px`;

        // Bring to front on click
        cardEl.addEventListener('pointerdown', () => {
            card.zIndex = ++this.nextZIndex;
            cardEl.style.zIndex = card.zIndex;
        });

        // Header
        const header = document.createElement('div');
        header.className = 'canvas-card-header';

        const typeLabels = {
            vega: 'Vega-Lite',
            mermaid: 'Mermaid',
            sankey: 'Sankey',
            plot: 'Plot',
            markdown: 'Agent Insight',
            text: 'Text'
        };
        const isViewLink = card.type === 'view-link';
        const hasColumnDeps = isViewLink || card.type === 'vega' || card.type === 'sankey';
        const viewLinkTarget = isViewLink ? getViewLinkTargetLabel(card) : '';
        const badgeLabel = isViewLink ? viewLinkTarget : (typeLabels[card.type] || card.type.toUpperCase());
        const safeTypeClass = String(card.type || 'card').replace(/[^a-z0-9-]/gi, '');
        const badgeClass = isViewLink
            ? `badge-card badge-view-link badge-view-link-${viewLinkTarget.toLowerCase()}`
            : `badge-card badge-${safeTypeClass}`;

        const canOpenStudio = ['vega', 'mermaid', 'sankey'].includes(card.type);
        const isFromAgent = card.source?.origin === 'agent' || !!card.source?.chatId;

        header.innerHTML = `
            <i class="fa-solid fa-grip-vertical drag-handle" title="Drag to move card" aria-hidden="true"></i>
            <span class="${badgeClass}">${escapeHtml(badgeLabel)}</span>
            <span class="canvas-card-title" contenteditable="true" spellcheck="false" title="Click to rename">${escapeHtml(card.title)}</span>
            ${isFromAgent ? '<button class="card-action-btn jump-chat-btn" title="Jump to message in chat"><i class="fa-solid fa-comment-dots" aria-hidden="true"></i></button>' : ''}
            ${canOpenStudio ? '<button class="card-action-btn open-studio-btn" title="Open in Studio"><i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i></button>' : ''}
            <button class="card-action-btn delete-card-btn" title="Delete card"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
        `;

        if (isViewLink) {
            const badgeEl = header.querySelector('.badge-view-link');
            if (badgeEl) {
                badgeEl.style.background = viewLinkTarget === 'Explorer' ? 'var(--badge-mermaid-bg, #f5f3ff)' : 'var(--c-primary-soft)';
                badgeEl.style.color = viewLinkTarget === 'Explorer' ? 'var(--badge-mermaid, #7c3aed)' : 'var(--c-primary)';
            }
        }
        if (hasColumnDeps) {
            const staleBadge = document.createElement('span');
            staleBadge.className = 'canvas-card-stale-badge hidden';
            staleBadge.style.color = 'var(--c-warn)';
            staleBadge.style.background = 'var(--c-warn-bg)';
            staleBadge.style.border = '1px solid var(--color-warning-border, #fde68a)';
            staleBadge.style.fontSize = 'var(--fs-12)';
            staleBadge.style.fontWeight = 'var(--fw-med)';
            staleBadge.style.padding = '2px 6px';
            staleBadge.style.borderRadius = 'var(--r-sm)';
            staleBadge.style.alignItems = 'center';
            staleBadge.style.gap = '4px';
            staleBadge.style.whiteSpace = 'nowrap';

            const staleIcon = document.createElement('i');
            staleIcon.className = 'fa-solid fa-triangle-exclamation';
            staleIcon.setAttribute('aria-hidden', 'true');
            const staleText = document.createElement('span');
            staleText.className = 'canvas-stale-badge-text';
            staleBadge.appendChild(staleIcon);
            staleBadge.appendChild(staleText);

            const deleteBtnEl = header.querySelector('.delete-card-btn');
            if (deleteBtnEl && header.insertBefore) {
                header.insertBefore(staleBadge, deleteBtnEl);
            } else {
                header.appendChild(staleBadge);
            }
            this.updateCardStaleBadge(card, header);
        }
        // Title editing
        const titleSpan = header.querySelector('.canvas-card-title');
        if (titleSpan) {
            titleSpan.addEventListener('input', () => {
                card.title = titleSpan.textContent.trim();
            });
            titleSpan.addEventListener('pointerdown', (e) => e.stopPropagation());
            titleSpan.addEventListener('mousedown', (e) => e.stopPropagation());
        }

        // Jump to Chat Button
        if (isFromAgent) {
            const jumpBtn = header.querySelector('.jump-chat-btn');
            if (jumpBtn) {
                jumpBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this.jumpToChatMessage(card);
                });
            }
        }

        // Studio Button
        if (canOpenStudio) {
            const studioBtn = header.querySelector('.open-studio-btn');
            if (studioBtn) {
                studioBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this.openInStudio(card);
                });
            }
        }

        // Delete Button
        const deleteBtn = header.querySelector('.delete-card-btn');
        if (deleteBtn) {
            deleteBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.removeCard(card.id);
            });
        }

        cardEl.appendChild(header);

        // Body
        const body = document.createElement('div');
        body.className = 'canvas-card-body';
        cardEl.appendChild(body);

        // Footer
        const footer = document.createElement('div');
        footer.className = 'canvas-card-footer';
        const datasetLabel = card.source?.datasetName || (card.type === 'markdown' ? 'Agent Insight' : 'Dataset');
        const timeLabel = formatTimestamp(card.source?.timestamp);

        footer.innerHTML = `
            <span class="card-provenance" title="${escapeHtml(datasetLabel)}">
                <i class="fa-regular fa-file-lines"></i>
                <span class="provenance-text">${escapeHtml(datasetLabel)}</span>
            </span>
            <span class="card-timestamp">${escapeHtml(timeLabel)}</span>
        `;
        cardEl.appendChild(footer);

        this.initCardResize(cardEl, card);

        return cardEl;
    }

    createTextNoteDOM(card) {
        const noteEl = document.createElement('div');
        noteEl.id = card.id;
        noteEl.className = 'canvas-text-note';
        noteEl.style.transform = `translate3d(${card.x}px, ${card.y}px, 0)`;
        noteEl.style.zIndex = card.zIndex;
        if (card.width) noteEl.style.width = `${card.width}px`;
        if (card.height) noteEl.style.height = `${card.height}px`;

        // Bring to front on pointerdown
        noteEl.addEventListener('pointerdown', () => {
            card.zIndex = ++this.nextZIndex;
            noteEl.style.zIndex = card.zIndex;
        });

        // Native top-right delete button
        const deleteBtn = document.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.className = 'card-action-btn delete-card-btn';
        deleteBtn.title = 'Delete note';
        deleteBtn.innerHTML = '<i class="fa-solid fa-xmark"></i>';
        deleteBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
        deleteBtn.addEventListener('mousedown', (e) => e.stopPropagation());
        deleteBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.removeCard(card.id);
        });
        noteEl.appendChild(deleteBtn);

        // Content div (rendered markdown)
        const contentDiv = document.createElement('div');
        contentDiv.className = 'text-note-content markdown-content';
        noteEl.appendChild(contentDiv);

        // Textarea editor (inline)
        const textarea = document.createElement('textarea');
        textarea.className = 'text-note-editor hidden';
        textarea.placeholder = 'Type text...';
        textarea.value = card.payload?.content || '';
        noteEl.appendChild(textarea);

        const renderText = () => {
            const raw = (card.payload?.content || '').trim();
            noteEl.classList.toggle('is-agent-note', isAgentCard(card));
            if (!raw) {
                contentDiv.innerHTML = '';
            } else if (typeof window !== 'undefined' && window.marked) {
                const parsed = window.marked.parse(raw);
                contentDiv.innerHTML = window.DOMPurify ? window.DOMPurify.sanitize(parsed) : parsed;
            } else {
                contentDiv.textContent = raw;
            }
        };

        const enterEdit = () => {
            textarea.value = card.payload?.content || '';
            contentDiv.classList.add('hidden');
            textarea.classList.remove('hidden');
            noteEl.classList.add('is-editing');
            textarea.focus();
            textarea.style.height = 'auto';
            textarea.style.height = `${Math.max(48, textarea.scrollHeight || 48)}px`;
        };

        const exitEdit = () => {
            if (textarea.classList.contains('hidden')) return;
            if (!card.payload) card.payload = {};
            const prevContent = card.payload.content || '';
            const nextContent = textarea.value;
            if (
                nextContent !== prevContent &&
                card.meta?.lastAgentContent !== undefined &&
                nextContent !== card.meta.lastAgentContent
            ) {
                card.meta.userEdited = true;
            }
            card.payload.content = nextContent;
            renderText();
            textarea.classList.add('hidden');
            contentDiv.classList.remove('hidden');
            noteEl.classList.remove('is-editing');
        };
        noteEl._exitEdit = exitEdit;
        noteEl._renderText = renderText;
        noteEl._textarea = textarea;

        textarea.addEventListener('input', () => {
            textarea.style.height = 'auto';
            textarea.style.height = `${Math.max(48, textarea.scrollHeight || 48)}px`;
        });

        textarea.addEventListener('blur', exitEdit);
        textarea.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') exitEdit();
        });

        // Click-to-edit: clicking rendered markdown enters edit mode
        contentDiv.addEventListener('click', (e) => {
            if (noteEl._wasDragged) {
                noteEl._wasDragged = false;
                return;
            }
            enterEdit();
        });

        noteEl.addEventListener('click', (e) => {
            if (noteEl._wasDragged) {
                noteEl._wasDragged = false;
                return;
            }
            if (e.target && e.target.closest) {
                if (e.target.closest('button') || e.target.closest('.text-note-editor') || e.target.closest('.resize-handle')) {
                    return;
                }
            }
            if (!noteEl.classList.contains('is-editing')) {
                enterEdit();
            }
        });

        renderText();
        if (!card.payload?.content && typeof setTimeout !== 'undefined') {
            setTimeout(enterEdit, 20);
        }

        this.initCardDrag(noteEl, card);
        this.initCardResize(noteEl, card);

        return noteEl;
    }

    createShapeDOM(card) {
        const shapeType = card.payload?.shape || 'arrow';
        const isLinear = shapeType === 'arrow' || shapeType === 'line';
        const shapeEl = document.createElement('div');
        shapeEl.id = card.id;
        shapeEl.className = isLinear ? 'canvas-shape-node shape-linear' : 'canvas-shape-node';
        shapeEl.style.zIndex = card.zIndex;
        shapeEl.style.width = `${card.width || (isLinear ? 160 : 120)}px`;
        shapeEl.style.height = `${card.height || (isLinear ? 48 : 120)}px`;
        this.applyCardTransform(shapeEl, card);

        shapeEl.addEventListener('pointerdown', () => {
            card.zIndex = ++this.nextZIndex;
            shapeEl.style.zIndex = card.zIndex;
            this.selectShape(card.id);
        });

        const svgNS = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(svgNS, 'svg');

        const toolbar = document.createElement('div');
        toolbar.className = 'canvas-shape-toolbar';
        toolbar.addEventListener('pointerdown', (e) => e.stopPropagation());
        toolbar.addEventListener('mousedown', (e) => e.stopPropagation());

        const updateHandleCursors = (rotDeg) => {
            if (isLinear) return;
            const baseAngles = { l: 0, r: 0, tl: 45, br: 45, t: 90, b: 90, tr: 135, bl: 135 };
            const cursors = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'];
            shapeEl.querySelectorAll('.resize-handle[data-dir]').forEach((el) => {
                const dir = el.dataset?.dir || el.getAttribute?.('data-dir');
                const base = baseAngles[dir];
                if (base === undefined) return;
                const angle = (((base + rotDeg) % 180) + 180) % 180;
                const idx = Math.floor(((angle + 22.5) % 180) / 45);
                el.style.cursor = cursors[idx];
            });
        };

        const renderShapeSvg = () => {
            const color = card.payload?.color || '#2563eb';
            const rot = Number(card.payload?.rotation) || 0;
            this.applyCardTransform(shapeEl, card);
            toolbar.style.transform = `translateX(-50%) rotate(${-rot}deg)`;
            updateHandleCursors(rot);
            svg.innerHTML = '';

            if (shapeType === 'arrow') {
                const w = Math.max(32, card.width || 160);
                const h = Math.max(20, card.height || 48);
                const cy = h / 2;
                svg.setAttribute('viewBox', `0 0 ${w} ${h}`);

                const line = document.createElementNS(svgNS, 'line');
                line.setAttribute('x1', '4');
                line.setAttribute('y1', String(cy));
                line.setAttribute('x2', String(w - 15));
                line.setAttribute('y2', String(cy));
                line.setAttribute('stroke', color);
                line.setAttribute('stroke-width', '4');
                line.setAttribute('stroke-linecap', 'round');
                svg.appendChild(line);

                const head = document.createElementNS(svgNS, 'polygon');
                head.setAttribute('points', `${w - 17},${cy - 8} ${w - 2},${cy} ${w - 17},${cy + 8}`);
                head.setAttribute('fill', color);
                svg.appendChild(head);
            } else if (shapeType === 'line') {
                const w = Math.max(32, card.width || 160);
                const h = Math.max(20, card.height || 48);
                const cy = h / 2;
                svg.setAttribute('viewBox', `0 0 ${w} ${h}`);

                const line = document.createElementNS(svgNS, 'line');
                line.setAttribute('x1', '4');
                line.setAttribute('y1', String(cy));
                line.setAttribute('x2', String(w - 4));
                line.setAttribute('y2', String(cy));
                line.setAttribute('stroke', color);
                line.setAttribute('stroke-width', '4');
                line.setAttribute('stroke-linecap', 'round');
                svg.appendChild(line);
            } else if (shapeType === 'rect') {
                const w = Math.max(24, card.width || 110);
                const h = Math.max(24, card.height || 110);
                svg.setAttribute('viewBox', `0 0 ${w} ${h}`);

                const rect = document.createElementNS(svgNS, 'rect');
                rect.setAttribute('x', '3');
                rect.setAttribute('y', '3');
                rect.setAttribute('width', String(Math.max(1, w - 6)));
                rect.setAttribute('height', String(Math.max(1, h - 6)));
                rect.setAttribute('rx', String(Math.min(8, Math.min(w, h) * 0.15)));
                rect.setAttribute('fill', `${color}22`);
                rect.setAttribute('stroke', color);
                rect.setAttribute('stroke-width', '3');
                svg.appendChild(rect);
            } else if (shapeType === 'circle') {
                const w = Math.max(24, card.width || 110);
                const h = Math.max(24, card.height || 110);
                svg.setAttribute('viewBox', `0 0 ${w} ${h}`);

                const circle = document.createElementNS(svgNS, 'ellipse');
                circle.setAttribute('cx', String(w / 2));
                circle.setAttribute('cy', String(h / 2));
                circle.setAttribute('rx', String(Math.max(1, w / 2 - 3)));
                circle.setAttribute('ry', String(Math.max(1, h / 2 - 3)));
                circle.setAttribute('fill', `${color}22`);
                circle.setAttribute('stroke', color);
                circle.setAttribute('stroke-width', '3');
                svg.appendChild(circle);
            } else if (shapeType === 'triangle') {
                const w = Math.max(24, card.width || 110);
                const h = Math.max(24, card.height || 110);
                svg.setAttribute('viewBox', `0 0 ${w} ${h}`);

                const poly = document.createElementNS(svgNS, 'polygon');
                poly.setAttribute('points', `${w / 2},4 ${w - 4},${h - 4} 4,${h - 4}`);
                poly.setAttribute('fill', `${color}22`);
                poly.setAttribute('stroke', color);
                poly.setAttribute('stroke-width', '3');
                poly.setAttribute('stroke-linejoin', 'round');
                svg.appendChild(poly);
            }
        };

        card._renderShape = renderShapeSvg;
        shapeEl.appendChild(svg);

        // Floating toolbar: color, rotate 45deg, delete
        const colorInput = document.createElement('input');
        colorInput.type = 'color';
        colorInput.className = 'canvas-shape-color';
        colorInput.title = 'Shape color';
        colorInput.value = card.payload?.color || '#2563eb';
        colorInput.addEventListener('input', (e) => {
            card.payload.color = e.target.value;
            renderShapeSvg();
        });
        toolbar.appendChild(colorInput);

        const rotateBtn = document.createElement('button');
        rotateBtn.type = 'button';
        rotateBtn.title = 'Rotate 45°';
        rotateBtn.innerHTML = '<i class="fa-solid fa-rotate-right"></i>';
        rotateBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            card.payload.rotation = ((Number(card.payload?.rotation) || 0) + 45) % 360;
            renderShapeSvg();
        });
        toolbar.appendChild(rotateBtn);

        const deleteBtn = document.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.title = 'Delete shape';
        deleteBtn.innerHTML = '<i class="fa-solid fa-xmark"></i>';
        deleteBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.removeCard(card.id);
        });
        toolbar.appendChild(deleteBtn);

        shapeEl.appendChild(toolbar);

        this.initCardDrag(shapeEl, card);
        if (isLinear) {
            this.initLinearEndpoints(shapeEl, card);
        } else {
            this.initCardResize(shapeEl, card);
            this.initShapeRotate(shapeEl, card);
        }
        renderShapeSvg();

        return shapeEl;
    }

    initShapeRotate(shapeEl, card) {
        const rotateHandle = document.createElement('div');
        rotateHandle.className = 'shape-rotate-handle';
        rotateHandle.title = 'Drag to rotate (Shift snaps 15°)';
        shapeEl.appendChild(rotateHandle);

        let isRotating = false;
        let centerX = 0;
        let centerY = 0;

        const onPointerMove = (e) => {
            if (!isRotating) return;
            if (e.stopPropagation) e.stopPropagation();
            const pt = this.clientToWorld(e.clientX ?? 0, e.clientY ?? 0);
            let deg = (Math.atan2(pt.y - centerY, pt.x - centerX) * 180) / Math.PI + 90;
            if (e.shiftKey) {
                deg = Math.round(deg / 15) * 15;
            }
            card.payload.rotation = ((Math.round(deg * 10) / 10) % 360 + 360) % 360;
            card._renderShape?.();
        };

        const onPointerUp = (e) => {
            if (!isRotating) return;
            isRotating = false;
            if (e?.stopPropagation) e.stopPropagation();
            if (rotateHandle.releasePointerCapture && e?.pointerId !== undefined) {
                try { rotateHandle.releasePointerCapture(e.pointerId); } catch (_) { }
            }
            shapeEl.classList.remove('is-resizing');
            rotateHandle.removeEventListener('pointermove', onPointerMove);
            rotateHandle.removeEventListener('pointerup', onPointerUp);
            rotateHandle.removeEventListener('pointercancel', onPointerUp);
            if (typeof window !== 'undefined') {
                window.removeEventListener('pointermove', onPointerMove);
                window.removeEventListener('pointerup', onPointerUp);
            }
        };

        rotateHandle.addEventListener('mousedown', (e) => e.stopPropagation());
        rotateHandle.addEventListener('pointerdown', (e) => {
            if (e.button !== undefined && e.button !== 0) return;
            if (e.stopPropagation) e.stopPropagation();
            if (e.preventDefault) e.preventDefault();

            isRotating = true;
            this.selectShape(card.id);
            if (rotateHandle.setPointerCapture && e.pointerId !== undefined) {
                try { rotateHandle.setPointerCapture(e.pointerId); } catch (_) { }
            }
            const w = card.width || shapeEl.offsetWidth || 110;
            const h = card.height || shapeEl.offsetHeight || 110;
            centerX = card.x + w / 2;
            centerY = card.y + h / 2;

            card.zIndex = ++this.nextZIndex;
            shapeEl.style.zIndex = card.zIndex;
            shapeEl.classList.add('is-resizing');

            rotateHandle.addEventListener('pointermove', onPointerMove);
            rotateHandle.addEventListener('pointerup', onPointerUp);
            rotateHandle.addEventListener('pointercancel', onPointerUp);
            if (typeof window !== 'undefined') {
                window.addEventListener('pointermove', onPointerMove);
                window.addEventListener('pointerup', onPointerUp);
            }
        });
    }

    initLinearEndpoints(shapeEl, card) {
        const endpoints = ['start', 'end'];
        endpoints.forEach((which) => {
            const handleEl = document.createElement('div');
            handleEl.className = `shape-endpoint-handle shape-endpoint-${which}`;
            handleEl.title = 'Drag endpoint (Shift snaps 15°)';
            shapeEl.appendChild(handleEl);

            let isDragging = false;
            let anchorX = 0;
            let anchorY = 0;

            const onPointerMove = (e) => {
                if (!isDragging) return;
                if (e.stopPropagation) e.stopPropagation();

                const pt = this.clientToWorld(e.clientX ?? 0, e.clientY ?? 0);
                // Vector always points from start -> end
                let vx = which === 'end' ? (pt.x - anchorX) : (anchorX - pt.x);
                let vy = which === 'end' ? (pt.y - anchorY) : (anchorY - pt.y);
                let len = Math.max(32, Math.min(2400, Math.hypot(vx, vy)));
                let angleRad = Math.atan2(vy, vx);
                if (e.shiftKey) {
                    const snappedDeg = Math.round(((angleRad * 180) / Math.PI) / 15) * 15;
                    angleRad = (snappedDeg * Math.PI) / 180;
                }

                const cos = Math.cos(angleRad);
                const sin = Math.sin(angleRad);
                const movedX = which === 'end' ? anchorX + len * cos : anchorX - len * cos;
                const movedY = which === 'end' ? anchorY + len * sin : anchorY - len * sin;
                const cx = (anchorX + movedX) / 2;
                const cy = (anchorY + movedY) / 2;
                const h = card.height || 48;

                card.width = Math.round(len);
                card.x = Math.round(cx - card.width / 2);
                card.y = Math.round(cy - h / 2);
                card.payload.rotation = (((Math.round(((angleRad * 180) / Math.PI) * 10) / 10) % 360) + 360) % 360;

                shapeEl.style.width = `${card.width}px`;
                card._renderShape?.();
            };

            const onPointerUp = (e) => {
                if (!isDragging) return;
                isDragging = false;
                if (e?.stopPropagation) e.stopPropagation();
                if (handleEl.releasePointerCapture && e?.pointerId !== undefined) {
                    try { handleEl.releasePointerCapture(e.pointerId); } catch (_) { }
                }
                shapeEl.classList.remove('is-resizing');
                handleEl.removeEventListener('pointermove', onPointerMove);
                handleEl.removeEventListener('pointerup', onPointerUp);
                handleEl.removeEventListener('pointercancel', onPointerUp);
                if (typeof window !== 'undefined') {
                    window.removeEventListener('pointermove', onPointerMove);
                    window.removeEventListener('pointerup', onPointerUp);
                }
            };

            handleEl.addEventListener('mousedown', (e) => e.stopPropagation());
            handleEl.addEventListener('pointerdown', (e) => {
                if (e.button !== undefined && e.button !== 0) return;
                if (e.stopPropagation) e.stopPropagation();
                if (e.preventDefault) e.preventDefault();

                isDragging = true;
                this.selectShape(card.id);
                if (handleEl.setPointerCapture && e.pointerId !== undefined) {
                    try { handleEl.setPointerCapture(e.pointerId); } catch (_) { }
                }

                const w = card.width || shapeEl.offsetWidth || 160;
                const h = card.height || shapeEl.offsetHeight || 48;
                const rotRad = ((Number(card.payload?.rotation) || 0) * Math.PI) / 180;
                const cx = card.x + w / 2;
                const cy = card.y + h / 2;
                const halfDx = (w / 2) * Math.cos(rotRad);
                const halfDy = (w / 2) * Math.sin(rotRad);
                // Anchor the opposite endpoint in world space
                anchorX = which === 'end' ? cx - halfDx : cx + halfDx;
                anchorY = which === 'end' ? cy - halfDy : cy + halfDy;

                card.zIndex = ++this.nextZIndex;
                shapeEl.style.zIndex = card.zIndex;
                shapeEl.classList.add('is-resizing');

                handleEl.addEventListener('pointermove', onPointerMove);
                handleEl.addEventListener('pointerup', onPointerUp);
                handleEl.addEventListener('pointercancel', onPointerUp);
                if (typeof window !== 'undefined') {
                    window.addEventListener('pointermove', onPointerMove);
                    window.addEventListener('pointerup', onPointerUp);
                }
            });
        });
    }

    mountCardBody(card, cardBody) {
        if (!cardBody) return;
        cardBody.innerHTML = '';
        if (cardBody.shadowRoot) cardBody.shadowRoot.innerHTML = '';

        switch (card.type) {
            case 'vega': {
                const rawSpec = card.payload?.spec;
                const activeData = typeof this.getData === 'function' ? this.getData() : [];
                const hasInline = Array.isArray(rawSpec?.data?.values) && rawSpec.data.values.length > 0;
                const specForEmbed = (!hasInline && rawSpec && activeData.length > 0)
                    ? { ...rawSpec, data: { ...(rawSpec.data || {}), values: activeData } }
                    : rawSpec;
                if (typeof window !== 'undefined' && window.vegaEmbed && specForEmbed) {
                    window.vegaEmbed(cardBody, specForEmbed, {
                        actions: false,
                        renderer: 'svg'
                    }).catch(err => {
                        console.error('Vega mount error in Canvas card:', err);
                        cardBody.innerHTML = `<div class="canvas-card-error"><i class="fa-solid fa-triangle-exclamation"></i> Vega render error</div>`;
                    });
                } else if (rawSpec) {
                    cardBody.innerHTML = `<pre class="canvas-spec-dump">${escapeHtml(JSON.stringify(rawSpec, null, 2))}</pre>`;
                }
                break;
            }

            case 'mermaid': {
                if (card.payload?.svgString) {
                    this.mountIsolatedSvg(cardBody, card.payload.svgString);
                } else if (card.payload?.code) {
                    if (typeof window !== 'undefined' && window.mermaid) {
                        const tempId = `mermaid-${card.id.replace(/[^a-zA-Z0-9_-]/g, '')}`;
                        window.mermaid.render(tempId, card.payload.code)
                            .then(({ svg }) => {
                                card.payload.svgString = svg;
                                this.mountIsolatedSvg(cardBody, svg);
                            })
                            .catch(() => {
                                cardBody.innerHTML = `<pre class="canvas-code-dump">${escapeHtml(card.payload.code)}</pre>`;
                            });
                    } else {
                        cardBody.innerHTML = `<pre class="canvas-code-dump">${escapeHtml(card.payload.code)}</pre>`;
                    }
                }
                break;
            }

            case 'sankey': {
                if (card.payload?.svgString) {
                    this.mountIsolatedSvg(cardBody, card.payload.svgString);
                } else {
                    cardBody.innerHTML = `<div class="canvas-card-empty">No Sankey SVG content</div>`;
                }
                break;
            }

            case 'plot': {
                const src = card.payload?.dataUrl || card.payload?.imgUrl || card.payload?.src || card.payload?.svgString || '';
                if (typeof src === 'string' && src.trim().startsWith('<svg')) {
                    this.mountIsolatedSvg(cardBody, src);
                } else if (src) {
                    const img = document.createElement('img');
                    img.className = 'canvas-plot-img';
                    img.src = src;
                    img.alt = card.title || 'Plot visual';
                    img.loading = 'lazy';
                    cardBody.appendChild(img);
                } else {
                    cardBody.innerHTML = `<div class="canvas-card-empty">No plot image</div>`;
                }
                break;
            }

            case 'view-link': {
                const targetLabel = getViewLinkTargetLabel(card);
                const desc = card.payload?.description || card.payload?.summary || card.payload?.subtitle || '';
                const chips = (Array.isArray(card.payload?.chips) ? card.payload.chips : [])
                    .map(c => (typeof c === 'string' ? c : (c?.label || c?.text || c?.column || c?.name || '')))
                    .filter(Boolean)
                    .map(String);
                const previewRows = Array.isArray(card.payload?.previewRows) ? card.payload.previewRows.slice(0, 5) : [];

                const wrapper = document.createElement('div');
                wrapper.className = 'canvas-view-link-body';

                if (desc) {
                    const descEl = document.createElement('p');
                    descEl.className = 'canvas-view-link-desc';
                    descEl.textContent = desc;
                    wrapper.appendChild(descEl);
                }

                const chipsEl = document.createElement('div');
                chipsEl.className = `canvas-view-link-chips${chips.length === 0 ? ' hidden' : ''}`;
                for (const chipText of chips) {
                    const chip = document.createElement('span');
                    chip.className = 'canvas-view-link-chip';
                    chip.textContent = chipText;
                    chipsEl.appendChild(chip);
                }
                wrapper.appendChild(chipsEl);

                if (previewRows.length > 0 && typeof previewRows[0] === 'object' && previewRows[0] !== null) {
                    const cols = Object.keys(previewRows[0]).slice(0, 4);
                    if (cols.length > 0) {
                        const tableWrap = document.createElement('div');
                        tableWrap.className = 'canvas-view-link-preview';
                        const table = document.createElement('table');
                        const thead = document.createElement('thead');
                        const headTr = document.createElement('tr');
                        for (const col of cols) {
                            const th = document.createElement('th');
                            th.textContent = col;
                            headTr.appendChild(th);
                        }
                        thead.appendChild(headTr);
                        table.appendChild(thead);

                        const tbody = document.createElement('tbody');
                        for (const row of previewRows) {
                            const tr = document.createElement('tr');
                            for (const col of cols) {
                                const td = document.createElement('td');
                                const val = row[col];
                                td.textContent = val === null || val === undefined ? '—' : String(val);
                                tr.appendChild(td);
                            }
                            tbody.appendChild(tr);
                        }
                        table.appendChild(tbody);
                        tableWrap.appendChild(table);
                        wrapper.appendChild(tableWrap);
                    }
                }

                const actionRow = document.createElement('div');
                actionRow.className = 'canvas-view-link-actions';

                const openBtn = document.createElement('button');
                openBtn.type = 'button';
                openBtn.className = 'button canvas-view-link-open-btn';
                const ctaLabel = card.payload?.ctaLabel || `Open in ${targetLabel}`;
                openBtn.innerHTML = `<i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i><span>${escapeHtml(ctaLabel)}</span>`;
                openBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
                openBtn.addEventListener('mousedown', (e) => e.stopPropagation());
                openBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this.openInStudio(card);
                });

                actionRow.appendChild(openBtn);
                wrapper.appendChild(actionRow);
                cardBody.appendChild(wrapper);
                break;
            }
            case 'markdown':
            default: {
                const contentDiv = document.createElement('div');
                contentDiv.className = 'canvas-markdown-content markdown-content';

                const renderContent = () => {
                    const raw = card.payload?.content || '';
                    if (typeof window !== 'undefined' && window.marked && window.DOMPurify) {
                        const parsed = window.marked.parse(raw);
                        contentDiv.innerHTML = window.DOMPurify.sanitize(parsed);
                    } else {
                        contentDiv.textContent = raw;
                    }
                };
                renderContent();
                cardBody.appendChild(contentDiv);

                const textarea = document.createElement('textarea');
                textarea.className = 'canvas-markdown-editor hidden';
                textarea.value = card.payload?.content || '';
                cardBody.appendChild(textarea);

                const enterEdit = () => {
                    if (this.readOnly) return;
                    textarea.value = card.payload?.content || '';
                    contentDiv.classList.add('hidden');
                    textarea.classList.remove('hidden');
                    textarea.focus();
                };

                const exitEdit = () => {
                    if (textarea.classList.contains('hidden')) return;
                    card.payload.content = textarea.value;
                    renderContent();
                    textarea.classList.add('hidden');
                    contentDiv.classList.remove('hidden');
                    this.onDirty?.({ action: 'edit', id: card.id });
                };
                if (card.el) card.el._exitEdit = exitEdit;

                textarea.addEventListener('input', () => {
                    card.payload.content = textarea.value;
                });
                contentDiv.addEventListener('dblclick', enterEdit);
                textarea.addEventListener('blur', exitEdit);
                textarea.addEventListener('keydown', (e) => {
                    if (e.key === 'Escape') exitEdit();
                });
                break;
            }
        }
    }

    mountIsolatedSvg(cardBody, svgString) {
        if (!cardBody || !svgString) return;

        // Require DOMPurify before injecting SVG markup; otherwise show plain text safely.
        if (typeof window === 'undefined' || !window.DOMPurify) {
            cardBody.textContent = 'SVG preview unavailable (DOMPurify not loaded).';
            return;
        }
        const cleanSvg = window.DOMPurify.sanitize(svgString, { USE_PROFILES: { svg: true } });

        // Reuse an existing Shadow DOM root on cardBody so rerenderCard() does not throw NotSupportedError.
        const shadow = cardBody.shadowRoot || (cardBody.attachShadow ? cardBody.attachShadow({ mode: 'open' }) : null);
        if (shadow) {
            shadow.innerHTML = `
                <style>
                    :host {
                        display: flex;
                        align-items: center;
                        justify-content: center;
                        width: 100%;
                        height: 100%;
                        overflow: auto;
                    }
                    svg {
                        max-width: 100%;
                        max-height: 100%;
                        height: auto;
                        display: block;
                    }
                </style>
                ${cleanSvg}
            `;
        } else {
            cardBody.innerHTML = cleanSvg;
        }
    }

    initCardDrag(cardEl, card, customHandle) {
        if (!cardEl) return;
        const handle = customHandle || cardEl.querySelector('.canvas-card-header') || cardEl;
        if (!handle) return;

        let startClientX = 0;
        let startClientY = 0;
        let startCardX = 0;
        let startCardY = 0;
        let isDragging = false;

        const onPointerDown = (e) => {
            if (e.button !== undefined && e.button !== 0) return;
            if (e.target && e.target.closest) {
                if (e.target.closest('button') || e.target.closest('input') || e.target.closest('textarea') || e.target.closest('[contenteditable="true"]') || e.target.closest('.resize-handle') || e.target.closest('.shape-rotate-handle') || e.target.closest('.shape-endpoint-handle')) {
                    return;
                }
            }

            if (e.stopPropagation) e.stopPropagation();
            isDragging = true;
            cardEl._wasDragged = false;
            if (handle.setPointerCapture && e.pointerId !== undefined) {
                try {
                    handle.setPointerCapture(e.pointerId);
                } catch (_) { }
            }

            startClientX = e.clientX || 0;
            startClientY = e.clientY || 0;
            startCardX = card.x;
            startCardY = card.y;

            card.zIndex = ++this.nextZIndex;
            cardEl.style.zIndex = card.zIndex;
            cardEl.classList.add('is-dragging');
        };

        const onPointerMove = (e) => {
            if (!isDragging) return;
            const scale = this.currentScale || 1.0;
            const deltaX = ((e.clientX || 0) - startClientX) / scale;
            const deltaY = ((e.clientY || 0) - startClientY) / scale;
            if (Math.abs(deltaX) > 2 || Math.abs(deltaY) > 2) {
                cardEl._wasDragged = true;
            }
            card.x = Math.round(startCardX + deltaX);
            card.y = Math.round(startCardY + deltaY);
            this.applyCardTransform(cardEl, card);
        };

        const onPointerUp = (e) => {
            if (!isDragging) return;
            isDragging = false;
            if (handle.releasePointerCapture && e.pointerId !== undefined) {
                try {
                    handle.releasePointerCapture(e.pointerId);
                } catch (_) { }
            }
            cardEl.classList.remove('is-dragging');
        };

        handle.addEventListener('pointerdown', onPointerDown);
        handle.addEventListener('pointermove', onPointerMove);
        handle.addEventListener('pointerup', onPointerUp);
        handle.addEventListener('pointercancel', onPointerUp);

        // Fallback for mock/test environments without PointerEvent (avoids fighting pointer drag/resize in browsers)
        if (typeof window !== 'undefined' && window.d3 && typeof window.PointerEvent === 'undefined') {
            const d3 = window.d3;
            const drag = d3.drag()
                .on('start', () => {
                    cardEl.classList.add('is-dragging');
                    card.zIndex = ++this.nextZIndex;
                    cardEl.style.zIndex = card.zIndex;
                })
                .on('drag', (event) => {
                    const scale = this.currentScale || 1.0;
                    card.x += event.dx / scale;
                    card.y += event.dy / scale;
                    this.applyCardTransform(cardEl, card);
                })
                .on('end', () => {
                    cardEl.classList.remove('is-dragging');
                });
            d3.select(handle).call(drag);
        }
    }

    initCardResize(cardEl, card) {
        if (!cardEl || !card) return;

        const handles = [
            { dir: 'tl', className: 'resize-corner-tl', cursor: 'nwse-resize' },
            { dir: 't', className: 'resize-edge-t', cursor: 'ns-resize' },
            { dir: 'tr', className: 'resize-corner-tr', cursor: 'nesw-resize' },
            { dir: 'r', className: 'resize-edge-r', cursor: 'ew-resize' },
            { dir: 'br', className: 'resize-corner-br', cursor: 'nwse-resize' },
            { dir: 'b', className: 'resize-edge-b', cursor: 'ns-resize' },
            { dir: 'bl', className: 'resize-corner-bl', cursor: 'nesw-resize' },
            { dir: 'l', className: 'resize-edge-l', cursor: 'ew-resize' }
        ];

        handles.forEach(({ dir, className, cursor }) => {
            const handleEl = document.createElement('div');
            handleEl.className = `resize-handle ${className}`;
            if (handleEl.dataset) handleEl.dataset.dir = dir;
            else if (handleEl.setAttribute) handleEl.setAttribute('data-dir', dir);
            handleEl.style.cursor = cursor;
            cardEl.appendChild(handleEl);

            let isResizing = false;
            let startClientX = 0;
            let startClientY = 0;
            let startX = 0;
            let startY = 0;
            let startW = 0;
            let startH = 0;
            let startCx = 0;
            let startCy = 0;
            let rotCos = 1;
            let rotSin = 0;

            const onPointerMove = (e) => {
                if (!isResizing) return;
                if (e.stopPropagation) e.stopPropagation();

                const scale = this.currentScale || 1.0;
                const clientX = e.clientX !== undefined ? e.clientX : 0;
                const clientY = e.clientY !== undefined ? e.clientY : 0;
                const worldDx = (clientX - startClientX) / scale;
                const worldDy = (clientY - startClientY) / scale;

                const isText = (card.type === 'text');
                const isShape = (card.type === 'shape');
                const minW = isShape ? 24 : (isText ? 200 : 320);
                const maxW = isShape ? 2400 : 1200;
                const minH = isShape ? 24 : (isText ? 60 : 200);
                const maxH = isShape ? 2400 : (isText ? 1200 : 900);

                // Project world drag delta into the element's local rotated frame
                const deltaX = isShape ? (worldDx * rotCos + worldDy * rotSin) : worldDx;
                const deltaY = isShape ? (-worldDx * rotSin + worldDy * rotCos) : worldDy;

                let newW = startW;
                let newH = startH;

                if (dir.includes('r')) {
                    newW = Math.max(minW, Math.min(maxW, startW + deltaX));
                } else if (dir.includes('l')) {
                    newW = Math.max(minW, Math.min(maxW, startW - deltaX));
                }

                if (dir.includes('b')) {
                    newH = Math.max(minH, Math.min(maxH, startH + deltaY));
                } else if (dir.includes('t')) {
                    newH = Math.max(minH, Math.min(maxH, startH - deltaY));
                }

                // Shift + corner drag preserves aspect ratio for shapes
                const isCorner = dir.length === 2;
                if (isShape && isCorner && e.shiftKey && startW > 0 && startH > 0) {
                    const aspect = startW / startH;
                    if (Math.abs(newW - startW) / startW >= Math.abs(newH - startH) / startH) {
                        newH = Math.max(minH, Math.min(maxH, newW / aspect));
                        newW = Math.max(minW, Math.min(maxW, newH * aspect));
                    } else {
                        newW = Math.max(minW, Math.min(maxW, newH * aspect));
                        newH = Math.max(minH, Math.min(maxH, newW / aspect));
                    }
                }

                card.width = Math.round(newW);
                card.height = Math.round(newH);

                if (isShape && rotSin !== 0) {
                    // Keep the opposite edge/corner pinned in world space while rotated
                    const shiftLocalX = dir.includes('r') ? (card.width - startW) / 2 : (dir.includes('l') ? -(card.width - startW) / 2 : 0);
                    const shiftLocalY = dir.includes('b') ? (card.height - startH) / 2 : (dir.includes('t') ? -(card.height - startH) / 2 : 0);
                    const newCx = startCx + shiftLocalX * rotCos - shiftLocalY * rotSin;
                    const newCy = startCy + shiftLocalX * rotSin + shiftLocalY * rotCos;
                    card.x = Math.round(newCx - card.width / 2);
                    card.y = Math.round(newCy - card.height / 2);
                } else {
                    if (dir.includes('r')) {
                        card.x = startX;
                    } else if (dir.includes('l')) {
                        card.x = Math.round(startX + (startW - card.width));
                    }
                    if (dir.includes('b')) {
                        card.y = startY;
                    } else if (dir.includes('t')) {
                        card.y = Math.round(startY + (startH - card.height));
                    }
                }

                cardEl.style.width = `${card.width}px`;
                cardEl.style.height = `${card.height}px`;
                this.applyCardTransform(cardEl, card);

                this.onCardResized(card, cardEl);
            };

            const onPointerUp = (e) => {
                if (!isResizing) return;
                isResizing = false;
                if (e && e.stopPropagation) e.stopPropagation();

                if (handleEl.releasePointerCapture && e && e.pointerId !== undefined) {
                    try {
                        handleEl.releasePointerCapture(e.pointerId);
                    } catch (_) { }
                }

                cardEl.classList.remove('is-resizing');
                handleEl.removeEventListener('pointermove', onPointerMove);
                handleEl.removeEventListener('pointerup', onPointerUp);
                handleEl.removeEventListener('pointercancel', onPointerUp);

                if (typeof window !== 'undefined') {
                    window.removeEventListener('pointermove', onPointerMove);
                    window.removeEventListener('pointerup', onPointerUp);
                }

                this.onCardResized(card, cardEl);
            };

            handleEl.addEventListener('mousedown', (e) => e.stopPropagation());
            handleEl.addEventListener('pointerdown', (e) => {
                if (e.button !== undefined && e.button !== 0) return;
                if (e.stopPropagation) e.stopPropagation();
                if (e.preventDefault) e.preventDefault();

                isResizing = true;
                if (card.type === 'shape') this.selectShape(card.id);
                if (handleEl.setPointerCapture && e.pointerId !== undefined) {
                    try {
                        handleEl.setPointerCapture(e.pointerId);
                    } catch (_) { }
                }

                startClientX = e.clientX !== undefined ? e.clientX : 0;
                startClientY = e.clientY !== undefined ? e.clientY : 0;
                startX = card.x;
                startY = card.y;
                const fallbackW = card.type === 'shape' ? 110 : (card.type === 'text' ? 320 : 440);
                const fallbackH = card.type === 'shape' ? 110 : (card.type === 'text' ? 160 : 320);
                startW = card.width || (cardEl.offsetWidth || fallbackW);
                startH = card.height || (cardEl.offsetHeight || fallbackH);
                startCx = startX + startW / 2;
                startCy = startY + startH / 2;
                const rotRad = card.type === 'shape' ? ((Number(card.payload?.rotation) || 0) * Math.PI) / 180 : 0;
                rotCos = Math.cos(rotRad);
                rotSin = Math.sin(rotRad);

                card.width = startW;
                card.height = startH;

                card.zIndex = ++this.nextZIndex;
                cardEl.style.zIndex = card.zIndex;
                cardEl.classList.add('is-resizing');

                handleEl.addEventListener('pointermove', onPointerMove);
                handleEl.addEventListener('pointerup', onPointerUp);
                handleEl.addEventListener('pointercancel', onPointerUp);

                if (typeof window !== 'undefined') {
                    window.addEventListener('pointermove', onPointerMove);
                    window.addEventListener('pointerup', onPointerUp);
                }
            });
        });
    }

    onCardResized(card, cardEl) {
        if (!card || !cardEl) return;
        if (card.type === 'shape' && typeof card._renderShape === 'function') {
            card._renderShape();
        } else if (card.type === 'vega') {
            const vegaContainer = cardEl.querySelector('.canvas-card-body .vega-embed');
            if (vegaContainer && typeof window !== 'undefined') {
                window.dispatchEvent(new Event('resize'));
            }
        }
    }

    jumpToChatMessage(card) {
        if (!card || typeof window === 'undefined') return;
        window.dispatchEvent(new CustomEvent('dataviz:jump-chat', {
            detail: {
                card,
                chatId: card.source?.chatId,
                messageId: card.source?.messageId,
                timestamp: card.source?.timestamp
            }
        }));
    }

    setReadOnly(flag) {
        this.readOnly = Boolean(flag);
        this.container?.classList?.toggle?.('is-readonly', this.readOnly);
        if (this.readOnly) this.selectShape(null);
    }

    openInStudio(card) {
        if (!card) return;
        if (card.type === 'vega') {
            this.onOpenVega?.(card.payload?.spec, null);
        } else if (card.type === 'mermaid') {
            if (card.payload?.code) {
                this.onOpenMermaid?.(card.payload.code, null);
            }
        } else if (card.type === 'sankey') {
            this.onOpenSankey?.(card.payload, null);
        } else if (card.type === 'view-link') {
            this.onOpenViewLink?.(card);
        }
    }

    flushPendingEdits() {
        for (const card of this.cards.values()) {
            if (card?.el && typeof card.el._exitEdit === 'function') {
                card.el._exitEdit();
            }
        }
        if (this.world && typeof this.world.querySelectorAll === 'function') {
            this.world.querySelectorAll('.canvas-text-note.is-editing').forEach((el) => {
                if (typeof el._exitEdit === 'function') {
                    el._exitEdit();
                } else {
                    el.querySelector('textarea')?.blur?.();
                }
            });
        }
    }

    updateCard(cardId, patch = {}) {
        const card = this.cards.get(cardId);
        if (!card) return null;

        if (patch.title !== undefined) {
            card.title = patch.title;
        }

        if (card.type === 'text' && patch.content !== undefined) {
            if (!card.payload) card.payload = {};
            const existing = card.payload.content || '';
            const wasUserEdited = Boolean(card.meta?.userEdited) || (
                card.meta?.lastAgentContent !== undefined && existing !== card.meta.lastAgentContent
            );

            let mode = 'replaced';
            let nextContent = String(patch.content);

            if (patch.fromAgent && (wasUserEdited || patch.mode === 'append')) {
                const trimmedExisting = existing.trimEnd();
                nextContent = trimmedExisting
                    ? `${trimmedExisting}\n\n---\n\n${nextContent}`
                    : nextContent;
                mode = 'appended';
            }

            card.payload.content = nextContent;
            if (patch.fromAgent) {
                card.meta = {
                    ...(card.meta || {}),
                    lastAgentContent: nextContent,
                    userEdited: mode === 'appended' ? wasUserEdited : false
                };
            }

            if (card.el) {
                if (card.el._textarea) card.el._textarea.value = nextContent;
                if (typeof card.el._renderText === 'function') {
                    card.el._renderText();
                } else {
                    card.el.classList?.toggle?.('is-agent-note', isAgentCard(card));
                }
            }
            return { card, mode };
        }

        return { card, mode: 'updated' };
    }

    rerenderCard(card) {
        if (!card?.el) return;
        const bodyEl = card.el.querySelector('.canvas-card-body');
        if (bodyEl) this.mountCardBody(card, bodyEl);
        this.updateCardStaleBadge(card, card.el);
    }

    updateCardStaleBadge(card, rootEl = card?.el) {
        if (!card || !['view-link', 'vega', 'sankey'].includes(card.type) || !rootEl) return;
        const badgeEl = rootEl.querySelector('.canvas-card-stale-badge');
        if (!badgeEl) return;

        const missing = Array.isArray(card.staleMissingColumns)
            ? card.staleMissingColumns.filter(Boolean)
            : [];
        const hasMissing = missing.length > 0;
        const textSpan = badgeEl.querySelector('.canvas-stale-badge-text');

        badgeEl.classList.toggle('hidden', !hasMissing);
        badgeEl.style.display = hasMissing ? 'inline-flex' : 'none';

        if (hasMissing) {
            const label = `Missing column: ${missing.join(', ')}`;
            badgeEl.title = label;
            if (textSpan) {
                textSpan.textContent = label;
            } else {
                badgeEl.textContent = label;
            }
        } else {
            badgeEl.title = '';
            if (textSpan) textSpan.textContent = '';
        }
    }

    updateViewLinkStaleBadge(card, rootEl = card?.el) {
        this.updateCardStaleBadge(card, rootEl);
    }

    refreshCardBadges(liveColumns, validateFn = validateCardColumns) {
        for (const card of this.cards.values()) {
            if (!['view-link', 'vega', 'sankey'].includes(card.type)) continue;
            const rawResult = typeof validateFn === 'function'
                ? validateFn(card, liveColumns)
                : validateCardColumns(card, liveColumns);
            const missingColumns = Array.isArray(rawResult)
                ? rawResult
                : (Array.isArray(rawResult?.missingColumns) ? rawResult.missingColumns : []);
            card.staleMissingColumns = missingColumns;
            this.updateCardStaleBadge(card);
        }
    }

    refreshViewLinkBadges(liveColumns, validateFn) {
        this.refreshCardBadges(liveColumns, validateFn);
    }

    tidyGrid() {
        const sorted = Array.from(this.cards.values()).sort((a, b) => {
            const tA = a.source?.timestamp || 0;
            const tB = b.source?.timestamp || 0;
            return tA - tB;
        });

        if (sorted.length === 0) return;

        const colWidth = 460;
        const rowHeight = 360;
        const gapX = 32;
        const gapY = 32;
        const startX = 60;
        const startY = 60;

        sorted.forEach((card, index) => {
            const col = index % 3;
            const row = Math.floor(index / 3);
            card.x = startX + col * (colWidth + gapX);
            card.y = startY + row * (rowHeight + gapY);

            if (card.el) {
                card.el.style.transition = 'transform 0.35s cubic-bezier(0.2, 0.8, 0.2, 1)';
                this.applyCardTransform(card.el, card);
                setTimeout(() => {
                    if (card.el) card.el.style.transition = '';
                }, 360);
            }
        });
    }

    fitAll() {
        if (this.cards.size === 0) {
            this.resetViewport();
            return;
        }

        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;

        for (const card of this.cards.values()) {
            const w = card.width || (card.el ? card.el.offsetWidth : 440) || 440;
            const h = card.height || (card.el ? card.el.offsetHeight : 320) || 320;
            minX = Math.min(minX, card.x);
            minY = Math.min(minY, card.y);
            maxX = Math.max(maxX, card.x + w);
            maxY = Math.max(maxY, card.y + h);
        }

        const padding = 40;
        const boundsW = (maxX - minX) + padding * 2;
        const boundsH = (maxY - minY) + padding * 2;
        const viewW = this.container?.clientWidth || 800;
        const viewH = this.container?.clientHeight || 600;

        let scale = Math.min(viewW / boundsW, viewH / boundsH);
        scale = Math.max(0.15, Math.min(scale, 1.25));

        const targetPanX = (viewW - (minX + maxX) * scale) / 2;
        const targetPanY = (viewH - (minY + maxY) * scale) / 2;

        if (this.zoomBehavior && this.container && typeof window !== 'undefined' && window.d3) {
            window.d3.select(this.container)
                .transition()
                .duration(450)
                .call(
                    this.zoomBehavior.transform,
                    window.d3.zoomIdentity.translate(targetPanX, targetPanY).scale(scale)
                );
        } else {
            this.panX = targetPanX;
            this.panY = targetPanY;
            this.currentScale = scale;
            this.applyTransform();
        }
    }

    resetViewport(immediate = false) {
        if (this.zoomBehavior && this.container && typeof window !== 'undefined' && window.d3) {
            const sel = window.d3.select(this.container);
            sel.interrupt?.();
            if (immediate) {
                sel.call(this.zoomBehavior.transform, window.d3.zoomIdentity);
            } else {
                sel.transition().duration(300).call(this.zoomBehavior.transform, window.d3.zoomIdentity);
            }
        } else {
            this.panX = 0;
            this.panY = 0;
            this.currentScale = 1.0;
            this.applyTransform();
        }
    }

    exportState() {
        this.flushPendingEdits();
        return {
            version: 1,
            viewport: {
                panX: this.panX,
                panY: this.panY,
                zoom: this.currentScale
            },
            cards: Array.from(this.cards.values()).map(c => ({
                id: c.id,
                type: c.type,
                title: c.title,
                x: c.x,
                y: c.y,
                width: c.width,
                height: c.height,
                zIndex: c.zIndex,
                source: c.source ? JSON.parse(JSON.stringify(c.source)) : {},
                payload: c.payload ? JSON.parse(JSON.stringify(c.payload)) : {},
                ...(c.meta ? { meta: JSON.parse(JSON.stringify(c.meta)) } : {})
            }))
        };
    }

    clear() {
        for (const card of this.cards.values()) {
            if (card.el) card.el.remove();
        }
        this.cards.clear();
        if (this.world) {
            this.world.innerHTML = '';
        }
        this.selectedShapeId = null;
        this.nextZIndex = 10;
        this.resetViewport(true);
        this.updateCardCountBadge();
    }

    reset() {
        this.clear();
    }

    importState(state) {
        this.clear();
        if (!state) return;

        // Restore viewport (interrupt any pending D3 transition first so saved pan/zoom persists).
        const vp = state.viewport || { panX: 0, panY: 0, zoom: 1.0 };
        const k = Math.max(0.15, Math.min(3.0, vp.zoom || 1.0));
        const px = vp.panX || 0;
        const py = vp.panY || 0;

        if (this.zoomBehavior && this.container && typeof window !== 'undefined' && window.d3) {
            const sel = window.d3.select(this.container);
            sel.interrupt?.();
            sel.call(
                this.zoomBehavior.transform,
                window.d3.zoomIdentity.translate(px, py).scale(k)
            );
        } else {
            this.panX = px;
            this.panY = py;
            this.currentScale = k;
            this.applyTransform();
        }

        // Rehydrate cards
        if (Array.isArray(state.cards)) {
            state.cards.forEach(cardDetail => {
                this.addCard(cardDetail, { silent: true });
            });
        }

        this.updateCardCountBadge();
    }

    updateCardCountBadge() {
        // Badge indicator removed per user request
        const countEl = this.cardCountEl || (typeof document !== 'undefined' ? document.getElementById('canvas-card-count') : null);
        if (countEl) countEl.classList.add('hidden');
    }

    showToast(message = 'Pinned to Canvas') {
        if (this.onToast) {
            this.onToast(message);
            return;
        }
        if (typeof document === 'undefined') return;

        let toast = document.getElementById('canvas-toast-msg');
        if (!toast) {
            toast = document.createElement('div');
            toast.id = 'canvas-toast-msg';
            toast.className = 'canvas-toast';
            document.body.appendChild(toast);
        }

        toast.innerHTML = `<i class="fa-solid fa-thumbtack"></i><span>${escapeHtml(message)}</span>`;
        toast.classList.add('visible');

        clearTimeout(this._toastTimeout);
        this._toastTimeout = setTimeout(() => {
            toast.classList.remove('visible');
        }, 2200);
    }
}
