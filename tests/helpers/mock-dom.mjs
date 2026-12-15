/**
 * Lightweight shared mock DOM helpers for Node-based frontend unit tests.
 */

export class MockClassList {
    constructor() {
        this.classes = new Set();
    }

    add(...cls) {
        cls.forEach(c => c && this.classes.add(c));
    }

    remove(...cls) {
        cls.forEach(c => this.classes.delete(c));
    }

    contains(c) {
        return this.classes.has(c);
    }

    toggle(c, force) {
        if (force === undefined) {
            if (this.classes.has(c)) {
                this.classes.delete(c);
                return false;
            }
            this.classes.add(c);
            return true;
        }
        if (force) {
            this.classes.add(c);
            return true;
        }
        this.classes.delete(c);
        return false;
    }
}

export class MockStyle {
    constructor(props = {}) {
        this.props = { ...props };
    }

    getPropertyValue(prop) {
        return this.props[prop] || '';
    }

    setProperty(prop, val) {
        this.props[prop] = val;
    }
}

function toDatasetKey(attrName) {
    return attrName.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

const VOID_TAGS = new Set(['img', 'input', 'hr', 'br']);

export class MockElement {
    constructor(tagName = 'div', ownerDoc = null) {
        this.tagName = tagName ? tagName.toUpperCase() : 'DIV';
        this._doc = ownerDoc;
        this._id = '';
        this.classList = new MockClassList();
        this.style = new MockStyle();
        this.children = [];
        this.parentElement = null;
        this.listeners = new Map();
        this.attributes = new Map();
        this.dataset = {};
        this.value = '';
        this.src = '';
        this.textContent = '';
        this._innerHTML = '';
        this.shadowRoot = null;
        this.clientWidth = 1000;
        this.clientHeight = 700;
        this.offsetWidth = 440;
        this.offsetHeight = 320;
        this.capturedPointerId = null;
    }

    _setDoc(doc) {
        this._doc = doc;
        if (doc && this._id) {
            doc.elementsById.set(this._id, this);
        }
        for (const child of this.children) {
            child._setDoc(doc);
        }
        if (this.shadowRoot) {
            this.shadowRoot._setDoc(doc);
        }
    }

    get id() {
        return this._id;
    }

    set id(val) {
        this._id = val;
        if (this._doc && val) {
            this._doc.elementsById.set(val, this);
        }
    }

    get className() {
        return Array.from(this.classList.classes).join(' ');
    }

    set className(val) {
        this.classList.classes.clear();
        if (val) {
            String(val).split(/\s+/).forEach(c => c && this.classList.add(c));
        }
    }

    get innerHTML() {
        return this._innerHTML;
    }

    set innerHTML(html) {
        const raw = String(html ?? '');
        this._innerHTML = raw;
        this.children = [];

        const tagRegex = /<(\/?[a-zA-Z0-9-]+)([^>]*)>/g;
        const stack = [this];
        let match;
        while ((match = tagRegex.exec(raw)) !== null) {
            const rawTag = match[0];
            const tagName = match[1];
            const attrs = match[2] || '';
            if (tagName.startsWith('/')) {
                if (stack.length > 1) stack.pop();
                continue;
            }
            const el = new MockElement(tagName, this._doc);
            const attrRegex = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)=["']([^"']*)["']/g;
            let attrMatch;
            while ((attrMatch = attrRegex.exec(attrs)) !== null) {
                el.setAttribute(attrMatch[1], attrMatch[2]);
            }
            if (tagName.toLowerCase() === 'textarea') {
                const textMatch = raw.slice(tagRegex.lastIndex).match(/^([\s\S]*?)<\/textarea>/i);
                if (textMatch) el.value = textMatch[1];
            }
            stack[stack.length - 1].appendChild(el);
            if (!rawTag.endsWith('/>') && !VOID_TAGS.has(tagName.toLowerCase())) {
                stack.push(el);
            }
        }
    }

    setAttribute(name, val) {
        const strVal = String(val);
        this.attributes.set(name, strVal);
        if (name === 'id') {
            this.id = strVal;
        } else if (name === 'class') {
            this.className = strVal;
        } else if (name === 'src') {
            this.src = strVal;
        } else if (name.startsWith('data-') && name.length > 5) {
            this.dataset[toDatasetKey(name)] = strVal;
        }
    }

    getAttribute(name) {
        return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    hasAttribute(name) {
        return this.attributes.has(name);
    }

    appendChild(child) {
        child.parentElement = this;
        if (this._doc) {
            child._setDoc(this._doc);
        }
        this.children.push(child);
        return child;
    }

    remove() {
        if (this.parentElement) {
            const idx = this.parentElement.children.indexOf(this);
            if (idx !== -1) {
                this.parentElement.children.splice(idx, 1);
            }
            this.parentElement = null;
        }
    }

    cloneNode(deep = false) {
        const copy = new MockElement(this.tagName, this._doc);
        for (const [k, v] of this.attributes.entries()) {
            copy.setAttribute(k, v);
        }
        for (const [k, v] of Object.entries(this.style.props || {})) {
            copy.style.setProperty(k, v);
        }
        if (deep) {
            for (const c of this.children) {
                copy.appendChild(c.cloneNode(true));
            }
        }
        return copy;
    }

    getBBox() {
        return { x: 0, y: 0, width: 200, height: 150 };
    }

    get outerHTML() {
        const attrs = Array.from(this.attributes.entries()).map(([k, v]) => `${k}="${v}"`).join(' ');
        const styles = Object.entries(this.style.props || {}).map(([k, v]) => `${k}: ${v}`).join('; ');
        const styleAttr = styles ? ` style="${styles}"` : '';
        const inner = this.children.length > 0 ? this.children.map(c => c.outerHTML).join('') : this._innerHTML;
        const tag = this.tagName.toLowerCase();
        return `<${tag}${attrs ? ' ' + attrs : ''}${styleAttr}>${inner}</${tag}>`;
    }

    addEventListener(event, fn) {
        if (!this.listeners.has(event)) {
            this.listeners.set(event, []);
        }
        this.listeners.get(event).push(fn);
    }

    removeEventListener(event, fn) {
        if (!this.listeners.has(event)) return;
        const list = this.listeners.get(event);
        const idx = list.indexOf(fn);
        if (idx !== -1) {
            list.splice(idx, 1);
        }
    }

    setPointerCapture(id) {
        this.capturedPointerId = id;
    }

    releasePointerCapture() {
        this.capturedPointerId = null;
    }

    dispatchEvent(evt) {
        if (!evt.target) evt.target = this;
        let stopped = false;
        const origStop = typeof evt.stopPropagation === 'function' ? evt.stopPropagation.bind(evt) : null;
        evt.stopPropagation = () => {
            stopped = true;
            if (origStop) origStop();
        };

        let cur = this;
        while (cur) {
            evt.currentTarget = cur;
            const list = cur.listeners.get(evt.type) || [];
            for (const fn of [...list]) {
                fn.call(cur, evt);
            }
            if (stopped) break;
            cur = cur.parentElement;
        }
        return true;
    }

    click() {
        if (typeof this.onclick === 'function') {
            this.onclick({ target: this, currentTarget: this });
        }
        this.dispatchEvent({ type: 'click', target: this });
    }

    _matchesSelector(selector) {
        if (!selector) return false;
        if (selector === '*') return true;
        if (selector.startsWith('#')) return this.id === selector.slice(1);
        if (selector.startsWith('.')) {
            const classes = selector.slice(1).split('.');
            return classes.every(c => this.classList && this.classList.contains(c));
        }
        if (selector.startsWith('[')) {
            const attrMatch = selector.match(/\[([a-zA-Z0-9_-]+)(?:=["']?([^"']+)["']?)?\]/);
            if (attrMatch) {
                const [, attrName, attrVal] = attrMatch;
                return attrVal ? this.getAttribute(attrName) === attrVal : this.getAttribute(attrName) !== null;
            }
            return false;
        }
        return Boolean(this.tagName && this.tagName.toLowerCase() === selector.toLowerCase());
    }

    querySelector(selector) {
        return this.querySelectorAll(selector)[0] || null;
    }

    querySelectorAll(selector) {
        const results = [];
        const traverse = (node) => {
            for (const child of node.children) {
                if (child._matchesSelector(selector)) results.push(child);
                traverse(child);
            }
            if (node.shadowRoot) {
                for (const child of node.shadowRoot.children) {
                    if (child._matchesSelector(selector)) results.push(child);
                    traverse(child);
                }
            }
        };
        traverse(this);
        return results;
    }

    closest(selector) {
        let cur = this;
        while (cur) {
            if (cur._matchesSelector?.(selector)) return cur;
            cur = cur.parentElement;
        }
        return null;
    }

    attachShadow() {
        this.shadowRoot = new MockElement('shadow-root', this._doc);
        return this.shadowRoot;
    }

    focus() {}
    scrollIntoView() {}
    scrollTo() {}
}

export class MockSVGElement extends MockElement {
    constructor(tagName = 'svg', ownerDoc = null, bbox = { x: 10, y: 15, width: 620, height: 410 }) {
        super(tagName, ownerDoc);
        this._bbox = bbox;
    }

    getBBox() {
        return { ...this._bbox };
    }
}

export class MockDocument {
    constructor() {
        this.elementsById = new Map();
        this.body = this.createElement('body');
    }

    createElement(tag) {
        return new MockElement(tag, this);
    }

    createElementNS(_ns, tag) {
        return new MockElement(tag, this);
    }

    getElementById(id) {
        return this.elementsById.get(id) || null;
    }

    registerElement(el) {
        if (el) el._setDoc(this);
        return el;
    }
}

export class MockCustomEvent {
    constructor(type, options = {}) {
        this.type = type;
        this.detail = options.detail ?? null;
    }
}

export function createMockStorage(initial = {}) {
    const store = new Map(Object.entries(initial).map(([k, v]) => [k, String(v)]));
    return {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k),
        clear: () => store.clear()
    };
}
