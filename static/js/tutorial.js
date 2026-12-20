/**
 * First-Time User Tutorial Overlay
 * Lightweight 4-step walkthrough highlighting core workbench controls.
 */

export const TUTORIAL_STORAGE_KEY = 'dataviz_tutorial_seen';

export const TUTORIAL_STEPS = [
    {
        id: 'data-panel',
        selector: '#data-dropdown-btn',
        fallbackSelector: '#empty-demo-btn',
        title: 'Data panel: load, transform & reset',
        body: 'Open the Data menu to upload a CSV, paste data, transform or rename columns in Data View, or reset the workspace.'
    },
    {
        id: 'explore-views',
        selector: '#view-controls',
        title: 'Explore in Table & Explorer',
        body: 'Inspect column distributions and interactive filters in Table, or drag and drop variables in Explorer.'
    },
    {
        id: 'charts-canvas',
        selector: '#plots-split-hub',
        title: 'Charts, Canvas & Pin View',
        body: 'Create Vega-Lite, Sankey, Mermaid, or Particles visuals under Charts, and click Pin View to save live Table or Explorer states onto Canvas.'
    },
    {
        id: 'ai-copilot',
        selector: '#show-agent-btn',
        title: 'AI Copilot & Actions',
        body: 'Open Agent to chat normally, or pick Auto-Explore, Guided Explore, or dataset checks from the Actions menu next to Skills.'
    },
    {
        id: 'skills-and-pinning',
        selector: '#agent-skills-btn',
        fallbackSelector: '#show-agent-btn',
        title: 'Skills & pinning agent findings',
        body: 'Activate Skills to enable specialized analysis tools, and use the pin button on any AI message or chart to send it straight to Canvas.'
    },
    {
        id: 'security-settings',
        selector: '#workspace-dropdown-btn',
        title: 'Security & inference settings',
        body: 'Open Settings -> Model to switch between server-based or browser-only inference for data security and BYOK keys.'
    }
];

function getDefaultStorage() {
    try {
        return typeof localStorage !== 'undefined' ? localStorage : null;
    } catch {
        return null;
    }
}

function isRectVisible(rect) {
    return Boolean(rect && rect.width > 0 && rect.height > 0);
}

export class TutorialOverlay {
    constructor(options = {}) {
        this.steps = Array.isArray(options.steps) && options.steps.length > 0 ? options.steps : TUTORIAL_STEPS;
        this.storageKey = options.storageKey || TUTORIAL_STORAGE_KEY;
        this.storage = options.storage !== undefined ? options.storage : getDefaultStorage();
        this.onComplete = options.onComplete || null;

        this.currentIndex = 0;
        this.isOpen = false;
        this.rootEl = null;
        this.spotlightEl = null;
        this.cardEl = null;

        this._onKeyDown = (e) => {
            if (e.key === 'Escape' && this.isOpen) {
                e.preventDefault();
                this.dismiss();
            }
        };
        this._onResize = () => {
            if (this.isOpen) this.positionCurrentStep();
        };
    }

    hasSeen() {
        try {
            return this.storage?.getItem?.(this.storageKey) === '1';
        } catch {
            return false;
        }
    }

    markSeen() {
        try {
            this.storage?.setItem?.(this.storageKey, '1');
        } catch {
            // Ignore storage quota / privacy mode errors
        }
    }

    maybeStartForFirstVisit() {
        if (this.disabled) return false;
        if (typeof window !== 'undefined' && window.location?.search) {
            const params = new URLSearchParams(window.location.search);
            if (params.get('embed') === '1' || params.get('readonly') === '1') {
                return false;
            }
        }
        try {
            if (this.storage && typeof this.storage.getItem === 'function') {
                if (this.storage.getItem(this.storageKey) === '1') return false;
            }
        } catch {
            // Storage blocked (e.g. sandboxed iframe); do not trap user in tutorial loop.
            return false;
        }
        this.start(0);
        return true;
    }

    start(stepIndex = 0) {
        if (typeof document === 'undefined' || this.steps.length === 0) return;
        this.currentIndex = Math.max(0, Math.min(stepIndex, this.steps.length - 1));
        this.isOpen = true;
        this.ensureDOM();
        this.renderStep();

        if (typeof window !== 'undefined') {
            window.addEventListener('keydown', this._onKeyDown);
            window.addEventListener('resize', this._onResize);
        }
    }

    next() {
        if (!this.isOpen) return;
        if (this.currentIndex >= this.steps.length - 1) {
            this.dismiss();
            return;
        }
        this.currentIndex += 1;
        this.renderStep();
    }

    prev() {
        if (!this.isOpen || this.currentIndex <= 0) return;
        this.currentIndex -= 1;
        this.renderStep();
    }

    dismiss() {
        this.markSeen();
        this.isOpen = false;
        if (this.rootEl) {
            this.rootEl.remove();
            this.rootEl = null;
            this.spotlightEl = null;
            this.cardEl = null;
        }
        if (typeof window !== 'undefined') {
            window.removeEventListener('keydown', this._onKeyDown);
            window.removeEventListener('resize', this._onResize);
        }
        this.onComplete?.();
    }

    ensureDOM() {
        if (this.rootEl) return;

        const root = document.createElement('div');
        root.id = 'tutorial-overlay';
        root.className = 'tutorial-backdrop';
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-modal', 'true');
        root.setAttribute('aria-label', 'Quick tour');

        const spotlight = document.createElement('div');
        spotlight.className = 'tutorial-spotlight hidden';
        root.appendChild(spotlight);

        const card = document.createElement('div');
        card.className = 'tutorial-card';
        root.appendChild(card);

        root.addEventListener('click', (e) => {
            if (e.target === root) this.dismiss();
        });

        document.body?.appendChild?.(root);
        this.rootEl = root;
        this.spotlightEl = spotlight;
        this.cardEl = card;
    }

    findTargetElement(step) {
        if (typeof document === 'undefined' || !step) return null;
        const primary = step.selector ? document.querySelector?.(step.selector) : null;
        if (primary && isRectVisible(primary.getBoundingClientRect?.())) {
            return primary;
        }
        if (step.fallbackSelector) {
            const fallback = document.querySelector?.(step.fallbackSelector);
            if (fallback && isRectVisible(fallback.getBoundingClientRect?.())) {
                return fallback;
            }
        }
        return primary || null;
    }

    renderStep() {
        if (!this.cardEl) return;
        const step = this.steps[this.currentIndex];
        const isFirst = this.currentIndex === 0;
        const isLast = this.currentIndex === this.steps.length - 1;

        this.cardEl.innerHTML = '';

        const header = document.createElement('div');
        header.className = 'tutorial-card-header';
        const stepCount = document.createElement('span');
        stepCount.className = 'tutorial-step-count';
        stepCount.textContent = `${this.currentIndex + 1} / ${this.steps.length}`;
        const skipBtn = document.createElement('button');
        skipBtn.type = 'button';
        skipBtn.className = 'tutorial-skip-btn';
        skipBtn.textContent = 'Skip';
        skipBtn.addEventListener('click', () => this.dismiss());
        header.appendChild(stepCount);
        header.appendChild(skipBtn);

        const title = document.createElement('h3');
        title.className = 'tutorial-card-title';
        title.textContent = step.title;

        const body = document.createElement('p');
        body.className = 'tutorial-card-body';
        body.textContent = step.body;

        const footer = document.createElement('div');
        footer.className = 'tutorial-card-footer';

        if (!isFirst) {
            const backBtn = document.createElement('button');
            backBtn.type = 'button';
            backBtn.className = 'button tutorial-back-btn';
            backBtn.textContent = 'Back';
            backBtn.addEventListener('click', () => this.prev());
            footer.appendChild(backBtn);
        }

        const nextBtn = document.createElement('button');
        nextBtn.type = 'button';
        nextBtn.className = 'button primary tutorial-next-btn';
        nextBtn.textContent = isLast ? 'Done' : 'Next';
        nextBtn.addEventListener('click', () => this.next());
        footer.appendChild(nextBtn);

        this.cardEl.appendChild(header);
        this.cardEl.appendChild(title);
        this.cardEl.appendChild(body);
        this.cardEl.appendChild(footer);

        this.positionCurrentStep();
    }

    positionCurrentStep() {
        if (!this.cardEl || !this.spotlightEl) return;
        const step = this.steps[this.currentIndex];
        const targetEl = this.findTargetElement(step);
        const rect = targetEl?.getBoundingClientRect?.();

        const viewW = typeof window !== 'undefined' ? window.innerWidth : 1280;
        const viewH = typeof window !== 'undefined' ? window.innerHeight : 800;
        const cardW = 320;

        if (!isRectVisible(rect)) {
            this.spotlightEl.classList.add('hidden');
            this.cardEl.style.left = `${Math.max(16, Math.round((viewW - cardW) / 2))}px`;
            this.cardEl.style.top = `${Math.max(72, Math.round(viewH * 0.28))}px`;
            return;
        }

        const pad = 6;
        this.spotlightEl.classList.remove('hidden');
        this.spotlightEl.style.left = `${Math.round(rect.left - pad)}px`;
        this.spotlightEl.style.top = `${Math.round(rect.top - pad)}px`;
        this.spotlightEl.style.width = `${Math.round(rect.width + pad * 2)}px`;
        this.spotlightEl.style.height = `${Math.round(rect.height + pad * 2)}px`;

        const clampedLeft = Math.max(12, Math.min(rect.left, viewW - cardW - 12));
        const spaceBelow = viewH - rect.bottom;
        const top = spaceBelow >= 210
            ? rect.bottom + 14
            : Math.max(12, rect.top - 196);

        this.cardEl.style.left = `${Math.round(clampedLeft)}px`;
        this.cardEl.style.top = `${Math.round(top)}px`;
    }
}
