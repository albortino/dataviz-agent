/**
 * Shared Studio Utilities
 * Minimalist, concrete helpers for collapsible panels, SVG/PNG exports,
 * AI diagram generation, and column dropdown populations.
 */

/** Shared categorical color palette across studio charts. */
export const CHART_CATEGORICAL = [
    '#0072B2', '#D55E00', '#009E73', '#CC79A7',
    '#56B4E9', '#E69F00', '#999999'
];

/** Canonical check for tool-internal metadata columns hidden from user pickers. */
export const isInternalColumn = c => c === 'GL_ORDINAL' || c === '_unit_id' || (typeof c === 'string' && c.startsWith('__'));

/** Escape HTML special characters for safe string interpolation. */
export function escapeHtml(str) {
    if (!str && str !== 0) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

/** Thrown by AI generators when provider credentials fail (401/403). */
export class LlmAuthError extends Error {
    constructor(message = 'LLM authentication required') {
        super(message);
        this.name = 'LlmAuthError';
        this.code = 'LLM_AUTH_ERROR';
    }
}

let workspaceToastTimeout = null;

/** Display a single-queue toast banner in the workspace. */
export function showToast(message, actionOrVariant = null) {
    if (typeof document === 'undefined') return;
    let toast = document.getElementById('canvas-toast-msg');
    if (!toast) {
        toast = document.createElement('div');
        toast.id = 'canvas-toast-msg';
        toast.className = 'canvas-toast';
        document.body.appendChild(toast);
    }
    toast.replaceChildren();
    toast.classList.remove('toast-warning', 'toast-error');

    const icon = document.createElement('i');
    if (actionOrVariant === 'warning') {
        icon.className = 'fa-solid fa-triangle-exclamation';
        toast.classList.add('toast-warning');
    } else if (actionOrVariant === 'error') {
        icon.className = 'fa-solid fa-circle-exclamation';
        toast.classList.add('toast-error');
    } else {
        icon.className = 'fa-solid fa-thumbtack';
    }
    icon.setAttribute('aria-hidden', 'true');

    const label = document.createElement('span');
    label.textContent = message;
    toast.append(icon, label);

    const hasAction = actionOrVariant && typeof actionOrVariant === 'object'
        && actionOrVariant.label && typeof actionOrVariant.onClick === 'function';
    if (hasAction) {
        toast.classList.add('has-action');
        const actionBtn = document.createElement('button');
        actionBtn.type = 'button';
        actionBtn.className = 'canvas-toast-action';
        actionBtn.textContent = actionOrVariant.label;
        actionBtn.addEventListener('click', () => {
            toast.classList.remove('visible');
            actionOrVariant.onClick();
        });
        toast.appendChild(actionBtn);
    } else {
        toast.classList.remove('has-action');
    }

    toast.classList.add('visible');
    clearTimeout(workspaceToastTimeout);
    workspaceToastTimeout = setTimeout(() => {
        toast.classList.remove('visible');
    }, hasAction ? 4500 : 2800);
}

/**
 * Binds sidebar collapse button and persists collapse state in localStorage.
 */
export function bindSidebarToggle({ sidebar, collapseBtn, storageKey, onToggle }) {
    if (!sidebar) return { setCollapsed: () => {} };

    const setCollapsed = (collapsed) => {
        sidebar.classList.toggle('collapsed', collapsed);
        if (storageKey) {
            localStorage.setItem(storageKey, collapsed ? 'true' : 'false');
        }
        if (typeof onToggle === 'function') {
            onToggle(collapsed);
        }
        window.dispatchEvent(new CustomEvent('sidebar-collapsed-change', { detail: { sidebar, collapsed } }));
    };

    if (storageKey && localStorage.getItem(storageKey) === 'true') {
        setCollapsed(true);
    }

    if (collapseBtn) {
        collapseBtn.addEventListener('click', () => setCollapsed(true));
    }

    // Enable drag-to-resize on syntax panels while preserving standard CSS default width.
    if (typeof document !== 'undefined' && sidebar.classList?.contains('syntax-sidebar') && !sidebar.querySelector('.syntax-sidebar-resizer')) {
        const widthKey = storageKey ? `${storageKey}_width` : null;
        const savedWidth = widthKey ? parseInt(localStorage.getItem(widthKey), 10) : NaN;
        if (Number.isFinite(savedWidth) && savedWidth >= 200) {
            sidebar.style.width = `${savedWidth}px`;
        }

        const handle = document.createElement('div');
        handle.className = 'syntax-sidebar-resizer';
        handle.setAttribute('role', 'separator');
        handle.setAttribute('aria-orientation', 'vertical');
        handle.setAttribute('aria-label', 'Resize syntax panel');
        handle.title = 'Drag to resize (double-click to reset)';
        sidebar.appendChild(handle);

        handle.addEventListener('dblclick', () => {
            sidebar.style.width = '';
            if (widthKey) localStorage.removeItem(widthKey);
            window.dispatchEvent(new Event('resize'));
        });

        handle.addEventListener('mousedown', (e) => {
            e.preventDefault();
            const startX = e.clientX;
            const startWidth = sidebar.getBoundingClientRect().width;
            sidebar.classList.add('resizing');
            document.body.style.cursor = 'col-resize';

            const onMove = (moveEvent) => {
                const maxW = Math.min(720, Math.floor(window.innerWidth * 0.55));
                const nextW = Math.min(maxW, Math.max(200, Math.round(startWidth + (moveEvent.clientX - startX))));
                sidebar.style.width = `${nextW}px`;
            };

            const onUp = () => {
                sidebar.classList.remove('resizing');
                document.body.style.cursor = '';
                window.removeEventListener('mousemove', onMove);
                window.removeEventListener('mouseup', onUp);
                const finalW = Math.round(sidebar.getBoundingClientRect().width);
                if (widthKey && Number.isFinite(finalW) && finalW >= 200) {
                    localStorage.setItem(widthKey, String(finalW));
                }
                window.dispatchEvent(new Event('resize'));
            };

            window.addEventListener('mousemove', onMove);
            window.addEventListener('mouseup', onUp);
        });
    }

    return { setCollapsed };
}

/** Static header chrome capabilities per workspace view. */
export const STUDIO_PANELS = Object.freeze({
    vega: { hasSpec: true, hasControls: true },
    sankey: { hasSpec: true, hasControls: true },
    mermaid: { hasSpec: true, hasControls: true },
    sanddance: { hasSpec: false, hasControls: true },
    lineup: { canPin: true },
    'graphic-walker': { canPin: true },
    graphicwalker: { canPin: true },
    canvas: {}
});

/**
 * Synchronizes header Spec, Controls, and Pin buttons against the active view's capabilities.
 */
export function syncStudioChrome({
    activeView,
    hasData,
    panels = STUDIO_PANELS,
    headerSpecBtn,
    headerControlsBtn,
    headerControlsLabel,
    pinBtn
} = {}) {
    if (!hasData) {
        headerSpecBtn?.classList.add('hidden');
        headerControlsBtn?.classList.add('hidden');
        pinBtn?.classList.add('hidden');
        return;
    }

    const panel = panels?.[activeView] || STUDIO_PANELS[activeView] || {};
    pinBtn?.classList.toggle('hidden', !panel.canPin);

    if (panel.hasSpec) {
        headerSpecBtn?.classList.remove('hidden');
        headerSpecBtn?.setAttribute('title', 'Toggle Syntax / Code (⌘B)');
        const isSpecOpen = Boolean(panel.specEl && !panel.specEl.classList.contains('collapsed'));
        headerSpecBtn?.classList.toggle('active', isSpecOpen);
        headerSpecBtn?.setAttribute('aria-pressed', isSpecOpen ? 'true' : 'false');
    } else {
        headerSpecBtn?.classList.add('hidden');
    }

    if (panel.hasControls) {
        headerControlsBtn?.classList.remove('hidden');
        if (headerControlsLabel) headerControlsLabel.textContent = 'Controls';
        headerControlsBtn?.setAttribute('title', 'Toggle Controls (⌘I)');
        const isControlsOpen = Boolean(panel.controlsEl && !panel.controlsEl.classList.contains('collapsed'));
        headerControlsBtn?.classList.toggle('active', isControlsOpen);
        headerControlsBtn?.setAttribute('aria-pressed', isControlsOpen ? 'true' : 'false');
    } else {
        headerControlsBtn?.classList.add('hidden');
    }
}

/**
 * Exports an SVG element as either SVG or PNG image download.
 */
export function exportSvg(svgEl, format = 'png', filename = 'chart') {
    if (!svgEl) {
        alert('No chart to export.');
        return;
    }

    const serializer = new XMLSerializer();
    const svgString = serializer.serializeToString(svgEl);
    const svgBlob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
    const URL = window.URL || window.webkitURL || window;
    const blobURL = URL.createObjectURL(svgBlob);

    if (format === 'svg') {
        const link = document.createElement('a');
        link.download = `${filename}.svg`;
        link.href = blobURL;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(blobURL), 1000);
        return;
    }

    const exportW = parseInt(svgEl.getAttribute('width'), 10) || svgEl.clientWidth || 800;
    const exportH = parseInt(svgEl.getAttribute('height'), 10) || svgEl.clientHeight || 600;

    const image = new Image();
    image.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(800, exportW * 2);
        canvas.height = Math.max(600, exportH * 2);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);

        const pngLink = document.createElement('a');
        pngLink.download = `${filename}.png`;
        pngLink.href = canvas.toDataURL('image/png');
        document.body.appendChild(pngLink);
        pngLink.click();
        document.body.removeChild(pngLink);
        setTimeout(() => URL.revokeObjectURL(blobURL), 1000);
    };
    image.src = blobURL;
}

/**
 * Sends a structured prompt to the active LLM route (browser-direct or /complete) with code block extraction.
 */
export async function fetchAiDiagram({ systemPrompt, sampleData = [], codeRegex, timeoutMs = 45000 }) {
    const [{ getLlmConfig }, { generateBrowserCompletion }] = await Promise.all([
        import('./settings.js'),
        import('./browser-agent.js')
    ]);
    const { apiKey, baseUrl, model, apiVersion, directBrowser } = getLlmConfig();

    if (directBrowser) {
        return await generateBrowserCompletion({
            systemPrompt,
            sampleData,
            codeRegex,
            timeoutMs,
            apiKey,
            baseUrl,
            model,
            apiVersion
        });
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const response = await fetch('/complete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
                prompt: systemPrompt,
                data: Array.isArray(sampleData) ? sampleData.slice(0, 20) : undefined,
                api_key: apiKey || undefined,
                base_url: baseUrl || undefined,
                model: model || undefined,
                api_version: apiVersion || undefined
            })
        });

        clearTimeout(timeoutId);

        if (!response.ok) {
            const errData = await response.json().catch(() => ({}));
            const errDetail = errData.detail || `Server returned ${response.status}`;
            if (response.status === 401 || response.status === 403) {
                throw new LlmAuthError(errDetail);
            }
            throw new Error(errDetail);
        }

        const res = await response.json();
        const answer = res.answer || '';

        if (codeRegex) {
            const extracted = extractCodeFence(answer, res.logs || [], codeRegex);
            if (extracted) return extracted;
        }

        return answer.trim();
    } catch (err) {
        clearTimeout(timeoutId);
        if (err.name === 'AbortError') {
            throw new Error('AI generation request timed out after 45s. Check network or AI provider.');
        }
        throw err;
    }
}

/**
 * Populates select dropdown elements with dataset column names, preserving selection.
 * Supports passing either an HTMLSelectElement or an object { select, includeNone, noneText, defaultVal, defaultIndex }.
 */
export function populateColumnSelects(selectConfigs, columns, defaultIncludeNone = false) {
    const validCols = (columns || []).filter(c => c && !isInternalColumn(c));

    (selectConfigs || []).forEach(item => {
        const select = item?.nodeType ? item : item?.select;
        if (!select) return;

        const includeNone = item?.includeNone !== undefined ? Boolean(item.includeNone) : Boolean(defaultIncludeNone);
        const noneText = item?.noneText || '(None)';
        const currentVal = select.value;

        select.innerHTML = '';
        const appendOption = (value, label) => {
            const opt = document.createElement('option');
            opt.value = value;
            opt.textContent = label;
            select.appendChild(opt);
        };
        if (includeNone) appendOption('', noneText);
        validCols.forEach(col => appendOption(col, col));

        if (currentVal && (validCols.includes(currentVal) || (includeNone && currentVal === ''))) {
            select.value = currentVal;
        } else if (item?.defaultVal && validCols.includes(item.defaultVal)) {
            select.value = item.defaultVal;
        } else if (item?.defaultIndex !== undefined && validCols[item.defaultIndex]) {
            select.value = validCols[item.defaultIndex];
        }
    });
}

/**
 * Binds AI diagram/chart prompt modal events (open, close, submit, keydown).
 */
export function bindAiModal({ aiBtn, modal, input, closeBtn, cancelBtn, submitBtn, onSubmit }) {
    const open = () => {
        if (!modal) {
            if (typeof onSubmit === 'function') onSubmit('');
            return;
        }
        if (input) input.value = '';
        modal.classList.remove('hidden');
        input?.focus();
    };

    const close = () => {
        if (modal) modal.classList.add('hidden');
    };

    const submit = () => {
        const prompt = input?.value?.trim() || '';
        close();
        if (typeof onSubmit === 'function') onSubmit(prompt);
    };

    if (aiBtn) aiBtn.addEventListener('click', open);
    if (closeBtn) closeBtn.addEventListener('click', close);
    if (cancelBtn) cancelBtn.addEventListener('click', close);
    if (submitBtn) submitBtn.addEventListener('click', submit);
    if (input) {
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                submit();
            } else if (e.key === 'Escape') {
                close();
            }
        });
    }

    return { open, close, submit };
}

/**
 * Extracts a code fence matching regex from markdown or log traces
 */
export function extractCodeFence(text, logs = [], regex) {
    if (!regex) return (text || '').trim();
    if (text) {
        const match = text.match(regex);
        if (match) return match[1].trim();
    }
    for (const log of logs) {
        if (typeof log === 'string') {
            const logMatch = log.match(regex);
            if (logMatch) return logMatch[1].trim();
        }
    }
    return null;
}

/**
 * Copies text to clipboard with temporary button checkmark feedback
 */
export function copyToClipboard(text, btn) {
    if (!text) return Promise.resolve();
    return navigator.clipboard.writeText(text).then(() => {
        if (!btn) return;
        const orig = btn.innerHTML;
        btn.innerHTML = '<i class="fa-solid fa-check"></i> Copied';
        setTimeout(() => { btn.innerHTML = orig; }, 2000);
    });
}

/**
 * Wraps an async operation with button spinner and disabled state
 */
export async function withButtonSpinner(btn, asyncFn) {
    if (!btn) return asyncFn();
    const orig = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i><span>Generating...</span>`;
    try {
        return await asyncFn();
    } finally {
        btn.innerHTML = orig;
        btn.disabled = false;
    }
}

/**
 * Extracts, isolates, and sanitizes an SVG element into a standalone vector XML string.
 * Inlines critical computed styles to prevent black silhouettes and CSS bleed when pinned.
 * @param {SVGElement|HTMLElement} svgElement - Root SVG or container element
 * @returns {string} - Clean sanitized SVG XML string
 */
export function extractStandaloneSvg(svgElement) {
    if (!svgElement) return '';

    const targetSvg = svgElement.tagName?.toLowerCase() === 'svg'
        ? svgElement
        : (svgElement.querySelector?.('svg') || svgElement);

    if (!targetSvg || targetSvg.tagName?.toLowerCase() !== 'svg') {
        return '';
    }

    const clone = targetSvg.cloneNode(true);

    // Inline critical computed CSS properties from host DOM
    const CRITICAL_STYLES = ['fill', 'stroke', 'stroke-width', 'font-family', 'font-size'];
    const origElements = [targetSvg, ...targetSvg.querySelectorAll('*')];
    const cloneElements = [clone, ...clone.querySelectorAll('*')];
    const elementCount = Math.min(origElements.length, cloneElements.length);

    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
        for (let i = 0; i < elementCount; i++) {
            const origEl = origElements[i];
            const cloneEl = cloneElements[i];
            try {
                const computed = window.getComputedStyle(origEl);
                if (computed) {
                    for (const prop of CRITICAL_STYLES) {
                        const val = computed.getPropertyValue(prop);
                        if (val) {
                            cloneEl.style.setProperty(prop, val);
                        }
                    }
                }
            } catch (err) {
                // Ignore errors for unattached or non-stylable elements
            }
        }
    }

    // Read bounding box with fallback for disconnected/hidden elements
    let bbox = null;
    try {
        if (typeof targetSvg.getBBox === 'function') {
            bbox = targetSvg.getBBox();
        }
    } catch (err) {
        bbox = null;
    }

    let x = 0;
    let y = 0;
    let width = 0;
    let height = 0;

    if (bbox && bbox.width > 0 && bbox.height > 0) {
        x = bbox.x;
        y = bbox.y;
        width = bbox.width;
        height = bbox.height;
    }

    const existingViewBox = targetSvg.getAttribute('viewBox');
    if (existingViewBox) {
        const parts = existingViewBox.trim().split(/[\s,]+/).map(Number);
        if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
            if (!width || !height) {
                [x, y, width, height] = parts;
            }
        }
    }

    if (!width || !height) {
        width = parseFloat(targetSvg.getAttribute('width')) || targetSvg.clientWidth || 800;
        height = parseFloat(targetSvg.getAttribute('height')) || targetSvg.clientHeight || 600;
    }

    const finalViewBox = existingViewBox || `${x} ${y} ${width} ${height}`;
    clone.setAttribute('viewBox', finalViewBox);
    clone.setAttribute('width', `${width}`);
    clone.setAttribute('height', `${height}`);

    // Ensure standard SVG namespace
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');

    // Serialize node to XML string
    let serializedString = '';
    if (typeof XMLSerializer !== 'undefined') {
        const serializer = new XMLSerializer();
        serializedString = serializer.serializeToString(clone);
    } else {
        serializedString = clone.outerHTML || '';
    }

    // Sanitize serialized SVG
    const domPurify = (typeof window !== 'undefined' && window.DOMPurify)
        || (typeof DOMPurify !== 'undefined' ? DOMPurify : null);

    if (domPurify && typeof domPurify.sanitize === 'function') {
        return domPurify.sanitize(serializedString, { USE_PROFILES: { svg: true } });
    }

    return serializedString;
}
