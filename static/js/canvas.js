/**
 * Insight Canvas Manager (Phase 2)
 *
 * Implements an infinite 2D storytelling workspace with D3 pan/zoom,
 * drag-and-drop card positioning, isolated visual rendering, and state persistence.
 */

function escapeHtml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function formatTimestamp(ts) {
    if (!ts) return '';
    const date = new Date(ts);
    if (isNaN(date.getTime())) return '';
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function getViewLinkTargetLabel(card) {
    const raw = String(card?.payload?.view || card?.payload?.targetView || card?.payload?.target || '').toLowerCase();
    if (raw === 'explorer' || raw === 'graphic-walker' || raw === 'walker') {
        return 'Explorer';
    }
    return 'Table';
}

function extractViewLinkChips(payload) {
    if (!payload || typeof payload !== 'object') return [];
    const chips = [];

    if (Array.isArray(payload.chips)) {
        for (const item of payload.chips) {
            const text = typeof item === 'string' ? item : (item?.label || item?.text || item?.name || '');
            if (text) chips.push(String(text));
        }
    }

    if (Array.isArray(payload.filters)) {
        for (const f of payload.filters) {
            if (typeof f === 'string') {
                if (f) chips.push(f);
            } else if (f && typeof f === 'object') {
                const col = f.column || f.field || f.name;
                const op = f.op || f.operator || '=';
                const val = f.value ?? f.values;
                if (col && val !== undefined) chips.push(`${col} ${op} ${Array.isArray(val) ? val.join(', ') : val}`);
                else if (col) chips.push(String(col));
            }
        }
    } else if (payload.filters && typeof payload.filters === 'object') {
        for (const [k, v] of Object.entries(payload.filters)) {
            if (v !== undefined && v !== null && v !== '') chips.push(`${k}: ${Array.isArray(v) ? v.join(', ') : v}`);
        }
    }

    const encodings = payload.encodings || payload.encoding;
    if (Array.isArray(encodings)) {
        for (const enc of encodings) {
            if (enc) chips.push(typeof enc === 'string' ? enc : (enc.field || enc.column || enc.name || ''));
        }
    } else if (encodings && typeof encodings === 'object') {
        for (const [channel, val] of Object.entries(encodings)) {
            const field = typeof val === 'string' ? val : (val?.field || val?.column || val?.name || '');
            if (field) chips.push(`${channel}: ${field}`);
        }
    }

    if (payload.sort) {
        if (typeof payload.sort === 'string') {
            chips.push(`sort: ${payload.sort}`);
        } else if (typeof payload.sort === 'object') {
            const col = payload.sort.column || payload.sort.field;
            if (col) chips.push(`sort: ${col}${payload.sort.asc === false ? ' desc' : ''}`);
        }
    }

    if (chips.length === 0 && payload.intent && typeof payload.intent === 'object') {
        for (const ch of ['x', 'y', 'color', 'size']) {
            if (typeof payload.intent[ch] === 'string' && payload.intent[ch]) {
                chips.push(`${ch}: ${payload.intent[ch]}`);
            }
        }
        if (Array.isArray(payload.intent.filters)) {
            for (const f of payload.intent.filters) {
                const col = typeof f === 'string' ? f : (f?.column || f?.field);
                if (col) chips.push(`filter: ${col}`);
            }
        }
    }

    if (chips.length === 0 && Array.isArray(payload.columns)) {
        for (const col of payload.columns) {
            if (col) chips.push(String(col));
        }
    }

    return chips.filter(Boolean);
}

function defaultValidateViewLinkColumns(card, liveColumns) {
    if (!liveColumns) return [];
    const liveSet = new Set(Array.from(liveColumns, c => String(c)));
    const payload = card?.payload || {};
    const referenced = new Set();

    const addRef = (col) => {
        if (typeof col === 'string' && col.trim()) referenced.add(col.trim());
    };

    if (Array.isArray(payload.requiredColumns)) payload.requiredColumns.forEach(addRef);
    if (Array.isArray(payload.columns)) payload.columns.forEach(addRef);
    if (Array.isArray(payload.filters)) {
        payload.filters.forEach(f => addRef(typeof f === 'string' ? f : (f?.column || f?.field || f?.name)));
    } else if (payload.filters && typeof payload.filters === 'object') {
        Object.keys(payload.filters).forEach(addRef);
    }

    const encodings = payload.encodings || payload.encoding;
    if (encodings && typeof encodings === 'object' && !Array.isArray(encodings)) {
        Object.values(encodings).forEach(v => addRef(typeof v === 'string' ? v : (v?.field || v?.column || v?.name)));
    }
    if (payload.sort && typeof payload.sort === 'object') {
        addRef(payload.sort.column || payload.sort.field);
    }

    return Array.from(referenced).filter(col => !liveSet.has(col));
}

export class CanvasManager {
    constructor(options = {}) {
        const { container, onOpenVega, onOpenMermaid, onOpenSankey, onOpenViewLink } = options;
        this.container = container;
        this.world = container ? container.querySelector('#canvas-world') : null;
        this.dock = container ? container.querySelector('#canvas-control-dock') : null;
        this.zoomLevelEl = container ? container.querySelector('#canvas-zoom-level') : null;
        this.cardCountEl = document.getElementById('canvas-card-count');

        this.onOpenVega = onOpenVega;
        this.onOpenMermaid = onOpenMermaid;
        this.onOpenSankey = onOpenSankey;
        this.onOpenViewLink = onOpenViewLink || null;

        this.cards = new Map();
        this.currentScale = 1.0;
        this.panX = 0;
        this.panY = 0;
        this.nextZIndex = 10;
        this.zoomBehavior = null;

        this._toastTimeout = null;
        this._boundPinHandler = (e) => {
            if (e && e.detail) {
                this.addCard(e.detail);
            }
        };

        this.init();
    }

    init() {
        if (typeof window !== 'undefined') {
            window.addEventListener('dataviz:pin-card', this._boundPinHandler);
        }

        this.initD3Zoom();
        this.bindDockControls();
        this.updateCardCountBadge();
    }

    destroy() {
        if (typeof window !== 'undefined') {
            window.removeEventListener('dataviz:pin-card', this._boundPinHandler);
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
                    if (event.target.closest('.canvas-card') || event.target.closest('.canvas-text-note') || event.target.closest('.canvas-floating-dock')) {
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

    addTextNote() {
        return this.addCard({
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
        });
    }

    addNoteCard() {
        return this.addTextNote();
    }

    addCard(cardData = {}, options = {}) {
        if (!cardData) return null;

        const id = cardData.id || `card-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const type = cardData.type || 'markdown';
        const isText = (type === 'text');
        const isViewLink = (type === 'view-link');
        const defaultTitle = isText
            ? 'Text'
            : (isViewLink ? `${getViewLinkTargetLabel(cardData)} View` : (type === 'markdown' ? 'Note' : 'Insight Card'));
        const title = cardData.title || defaultTitle;
        const defaultWidth = isText ? 320 : (isViewLink ? 420 : 440);
        const defaultHeight = isText ? 160 : (isViewLink ? null : 320);
        const width = Number.isFinite(cardData.width) ? cardData.width : defaultWidth;
        const height = Number.isFinite(cardData.height) ? cardData.height : defaultHeight;
        const zIndex = Number.isFinite(cardData.zIndex) ? cardData.zIndex : ++this.nextZIndex;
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
            staleMissingColumns: Array.isArray(cardData.staleMissingColumns) ? [...cardData.staleMissingColumns] : [],
            el: null
        };

        const cardEl = this.createCardDOM(card);
        card.el = cardEl;

        if (this.world) {
            this.world.appendChild(cardEl);
        }

        if (card.type !== 'text') {
            this.mountCardBody(card, cardEl.querySelector('.canvas-card-body'));
            this.initCardDrag(cardEl, card);
        }

        this.cards.set(id, card);
        this.updateCardCountBadge();

        if (!options.silent) {
            this.showToast('Pinned to Canvas');
        }

        return card;
    }

    removeCard(cardId) {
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
        const viewLinkTarget = isViewLink ? getViewLinkTargetLabel(card) : '';
        const badgeLabel = isViewLink ? viewLinkTarget : (typeLabels[card.type] || card.type.toUpperCase());
        const badgeClass = isViewLink
            ? `badge-card badge-view-link badge-view-link-${viewLinkTarget.toLowerCase()}`
            : `badge-card badge-${card.type}`;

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
            this.updateViewLinkStaleBadge(card, header);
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
            card.payload.content = textarea.value;
            renderText();
            textarea.classList.add('hidden');
            contentDiv.classList.remove('hidden');
            noteEl.classList.remove('is-editing');
        };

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

    mountCardBody(card, cardBody) {
        if (!cardBody) return;
        cardBody.innerHTML = '';

        switch (card.type) {
            case 'vega': {
                if (typeof window !== 'undefined' && window.vegaEmbed && card.payload?.spec) {
                    window.vegaEmbed(cardBody, card.payload.spec, {
                        actions: false,
                        renderer: 'svg'
                    }).catch(err => {
                        console.error('Vega mount error in Canvas card:', err);
                        cardBody.innerHTML = `<div class="canvas-card-error"><i class="fa-solid fa-triangle-exclamation"></i> Vega render error</div>`;
                    });
                } else if (card.payload?.spec) {
                    cardBody.innerHTML = `<pre class="canvas-spec-dump">${escapeHtml(JSON.stringify(card.payload.spec, null, 2))}</pre>`;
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
                if (src) {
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
                const chips = extractViewLinkChips(card.payload);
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
                    if (typeof window !== 'undefined' && window.marked) {
                        const parsed = window.marked.parse(raw);
                        contentDiv.innerHTML = window.DOMPurify ? window.DOMPurify.sanitize(parsed) : parsed;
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
                };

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

        const cleanSvg = (typeof window !== 'undefined' && window.DOMPurify)
            ? window.DOMPurify.sanitize(svgString, { USE_PROFILES: { svg: true } })
            : svgString;

        if (cardBody.attachShadow) {
            let shadow = cardBody.shadowRoot;
            if (!shadow) {
                shadow = cardBody.attachShadow({ mode: 'open' });
            }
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
                if (e.target.closest('button') || e.target.closest('input') || e.target.closest('textarea') || e.target.closest('[contenteditable="true"]') || e.target.closest('.resize-handle')) {
                    return;
                }
            }

            if (e.stopPropagation) e.stopPropagation();
            isDragging = true;
            cardEl._wasDragged = false;
            if (handle.setPointerCapture && e.pointerId !== undefined) {
                try {
                    handle.setPointerCapture(e.pointerId);
                } catch (_) {}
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
            cardEl.style.transform = `translate3d(${card.x}px, ${card.y}px, 0)`;
        };

        const onPointerUp = (e) => {
            if (!isDragging) return;
            isDragging = false;
            if (handle.releasePointerCapture && e.pointerId !== undefined) {
                try {
                    handle.releasePointerCapture(e.pointerId);
                } catch (_) {}
            }
            cardEl.classList.remove('is-dragging');
        };

        handle.addEventListener('pointerdown', onPointerDown);
        handle.addEventListener('pointermove', onPointerMove);
        handle.addEventListener('pointerup', onPointerUp);
        handle.addEventListener('pointercancel', onPointerUp);

        // Fallback for mock/test environments
        if (typeof window !== 'undefined' && window.d3) {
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
                    cardEl.style.transform = `translate3d(${card.x}px, ${card.y}px, 0)`;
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
            { dir: 't',  className: 'resize-edge-t',    cursor: 'ns-resize' },
            { dir: 'tr', className: 'resize-corner-tr', cursor: 'nesw-resize' },
            { dir: 'r',  className: 'resize-edge-r',    cursor: 'ew-resize' },
            { dir: 'br', className: 'resize-corner-br', cursor: 'nwse-resize' },
            { dir: 'b',  className: 'resize-edge-b',    cursor: 'ns-resize' },
            { dir: 'bl', className: 'resize-corner-bl', cursor: 'nesw-resize' },
            { dir: 'l',  className: 'resize-edge-l',    cursor: 'ew-resize' }
        ];

        handles.forEach(({ dir, className, cursor }) => {
            const handleEl = document.createElement('div');
            handleEl.className = `resize-handle ${className}`;
            handleEl.style.cursor = cursor;
            cardEl.appendChild(handleEl);

            let isResizing = false;
            let startClientX = 0;
            let startClientY = 0;
            let startX = 0;
            let startY = 0;
            let startW = 0;
            let startH = 0;

            const onPointerMove = (e) => {
                if (!isResizing) return;
                if (e.stopPropagation) e.stopPropagation();

                const scale = this.currentScale || 1.0;
                const clientX = e.clientX !== undefined ? e.clientX : 0;
                const clientY = e.clientY !== undefined ? e.clientY : 0;
                const deltaX = (clientX - startClientX) / scale;
                const deltaY = (clientY - startClientY) / scale;

                const isText = (card.type === 'text');
                const minW = isText ? 200 : 320;
                const maxW = 1200;
                const minH = isText ? 60 : 200;
                const maxH = isText ? 1200 : 900;

                if (dir.includes('r')) {
                    const rawW = startW + deltaX;
                    card.width = Math.round(Math.max(minW, Math.min(maxW, rawW)));
                    card.x = startX;
                } else if (dir.includes('l')) {
                    const rawW = startW - deltaX;
                    card.width = Math.round(Math.max(minW, Math.min(maxW, rawW)));
                    card.x = Math.round(startX + (startW - card.width));
                }

                if (dir.includes('b')) {
                    const rawH = startH + deltaY;
                    card.height = Math.round(Math.max(minH, Math.min(maxH, rawH)));
                    card.y = startY;
                } else if (dir.includes('t')) {
                    const rawH = startH - deltaY;
                    card.height = Math.round(Math.max(minH, Math.min(maxH, rawH)));
                    card.y = Math.round(startY + (startH - card.height));
                }

                cardEl.style.width = `${card.width}px`;
                cardEl.style.height = `${card.height}px`;
                cardEl.style.transform = `translate3d(${card.x}px, ${card.y}px, 0)`;

                this.onCardResized(card, cardEl);
            };

            const onPointerUp = (e) => {
                if (!isResizing) return;
                isResizing = false;
                if (e && e.stopPropagation) e.stopPropagation();

                if (handleEl.releasePointerCapture && e && e.pointerId !== undefined) {
                    try {
                        handleEl.releasePointerCapture(e.pointerId);
                    } catch (_) {}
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

            handleEl.addEventListener('pointerdown', (e) => {
                if (e.button !== undefined && e.button !== 0) return;
                if (e.stopPropagation) e.stopPropagation();
                if (e.preventDefault) e.preventDefault();

                isResizing = true;
                if (handleEl.setPointerCapture && e.pointerId !== undefined) {
                    try {
                        handleEl.setPointerCapture(e.pointerId);
                    } catch (_) {}
                }

                startClientX = e.clientX !== undefined ? e.clientX : 0;
                startClientY = e.clientY !== undefined ? e.clientY : 0;
                startX = card.x;
                startY = card.y;
                startW = card.width || (cardEl.offsetWidth || (card.type === 'text' ? 320 : 440));
                startH = card.height || (cardEl.offsetHeight || (card.type === 'text' ? 160 : 320));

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
        if (card.type === 'vega') {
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

    openInStudio(card) {
        if (!card) return;
        if (card.type === 'vega') {
            this.onOpenVega?.(card.payload?.spec, card.id);
        } else if (card.type === 'mermaid') {
            this.onOpenMermaid?.(card.payload?.code || card.payload?.svgString, card.id);
        } else if (card.type === 'sankey') {
            this.onOpenSankey?.(card.payload, card.id);
        } else if (card.type === 'view-link') {
            this.onOpenViewLink?.(card);
        }
    }

    updateViewLinkStaleBadge(card, rootEl = card?.el) {
        if (!card || card.type !== 'view-link' || !rootEl) return;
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

    refreshViewLinkBadges(liveColumns, validateFn) {
        for (const card of this.cards.values()) {
            if (card.type !== 'view-link') continue;
            const rawResult = typeof validateFn === 'function'
                ? validateFn(card, liveColumns)
                : defaultValidateViewLinkColumns(card, liveColumns);
            const missingColumns = Array.isArray(rawResult)
                ? rawResult
                : (Array.isArray(rawResult?.missingColumns) ? rawResult.missingColumns : []);
            card.staleMissingColumns = missingColumns;
            this.updateViewLinkStaleBadge(card);
        }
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
                card.el.style.transform = `translate3d(${card.x}px, ${card.y}px, 0)`;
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

    resetViewport() {
        if (this.zoomBehavior && this.container && typeof window !== 'undefined' && window.d3) {
            window.d3.select(this.container)
                .transition()
                .duration(300)
                .call(this.zoomBehavior.transform, window.d3.zoomIdentity);
        } else {
            this.panX = 0;
            this.panY = 0;
            this.currentScale = 1.0;
            this.applyTransform();
        }
    }

    exportState() {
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
                payload: c.payload ? JSON.parse(JSON.stringify(c.payload)) : {}
            }))
        };
    }

    clear() {
        for (const card of this.cards.values()) {
            if (card.el) card.el.remove();
        }
        this.cards.clear();
        if (this.content) {
            this.content.innerHTML = '';
        }
        this.resetViewport();
        this.updateCardCountBadge();
    }

    reset() {
        this.clear();
    }

    importState(state) {
        this.clear();
        if (!state) return;

        // Restore viewport
        const vp = state.viewport || { panX: 0, panY: 0, zoom: 1.0 };
        const k = Math.max(0.15, Math.min(3.0, vp.zoom || 1.0));
        const px = vp.panX || 0;
        const py = vp.panY || 0;

        if (this.zoomBehavior && this.container && typeof window !== 'undefined' && window.d3) {
            window.d3.select(this.container).call(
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
