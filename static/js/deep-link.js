/**
 * Deep-Link & View-Link Router Module
 * Routes capture/hydration across Studio snapshots (LineUp, Graphic-Walker)
 * and column validation/rewriting across View-Link, Vega, and Sankey cards.
 */

import { extractLineupColumns, rewriteLineupColumn } from './lineup.js';
import {
    compileExplorerIntent,
    extractExplorerColumns,
    rewriteExplorerColumn
} from './graphic-walker.js';

export { compileExplorerIntent };

function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getCanvasCards(canvasMgr) {
    if (!canvasMgr) return [];
    if (canvasMgr.cards instanceof Map) return Array.from(canvasMgr.cards.values());
    if (Array.isArray(canvasMgr.cards)) return canvasMgr.cards;
    if (typeof canvasMgr.exportState === 'function') return canvasMgr.exportState()?.cards || [];
    return [];
}

function visitVegaPredicate(pred, onField, onExpr) {
    if (!pred) return;
    if (typeof pred === 'string') {
        if (typeof onExpr === 'function') onExpr(pred);
        return;
    }
    if (typeof pred === 'object') {
        if (typeof pred.field === 'string') onField(pred, 'field');
        for (const k of ['and', 'or']) {
            if (Array.isArray(pred[k])) pred[k].forEach(p => visitVegaPredicate(p, onField, onExpr));
        }
        if (pred.not) visitVegaPredicate(pred.not, onField, onExpr);
    }
}

function visitVegaSpec(spec, { onField, onExpr }) {
    if (!spec || typeof spec !== 'object') return;

    const visitChannel = (ch) => {
        if (!ch || typeof ch !== 'object') return;
        if (Array.isArray(ch)) {
            ch.forEach(visitChannel);
            return;
        }
        if (typeof ch.field === 'string') onField(ch, 'field');
        if (ch.sort && typeof ch.sort === 'object' && typeof ch.sort.field === 'string') {
            onField(ch.sort, 'field');
        }
        if (ch.condition) visitChannel(ch.condition);
        if (ch.test) visitVegaPredicate(ch.test, onField, onExpr);
    };

    if (spec.encoding && typeof spec.encoding === 'object') {
        Object.values(spec.encoding).forEach(visitChannel);
    }

    if (spec.facet && typeof spec.facet === 'object') {
        if (typeof spec.facet.field === 'string') onField(spec.facet, 'field');
        if (spec.facet.row) visitChannel(spec.facet.row);
        if (spec.facet.column) visitChannel(spec.facet.column);
    }

    if (Array.isArray(spec.transform)) {
        for (const t of spec.transform) {
            if (!t || typeof t !== 'object') continue;
            if (typeof t.filter === 'string') onExpr(t, 'filter');
            else if (t.filter) visitVegaPredicate(t.filter, onField, onExpr);

            if (typeof t.calculate === 'string') onExpr(t, 'calculate');
            if (typeof t.field === 'string') onField(t, 'field');
            if (t.bin && typeof t.bin === 'object' && typeof t.bin.field === 'string') onField(t.bin, 'field');
            if (t.timeUnit && typeof t.timeUnit === 'object' && typeof t.timeUnit.field === 'string') onField(t.timeUnit, 'field');

            for (const key of ['impute', 'key', 'pivot', 'value', 'lookup']) {
                if (typeof t[key] === 'string') onField(t, key);
            }
            for (const listKey of ['aggregate', 'joinaggregate', 'window', 'sort']) {
                if (Array.isArray(t[listKey])) {
                    t[listKey].forEach(item => {
                        if (item && typeof item === 'object' && typeof item.field === 'string') onField(item, 'field');
                    });
                }
            }
            for (const arrKey of ['groupby', 'fold', 'flatten', 'fields']) {
                if (Array.isArray(t[arrKey])) {
                    t[arrKey].forEach((_, idx) => {
                        if (typeof t[arrKey][idx] === 'string') onField(t[arrKey], idx);
                    });
                }
            }
        }
    }

    if (spec.spec) visitVegaSpec(spec.spec, { onField, onExpr });
    for (const key of ['layer', 'hconcat', 'vconcat', 'concat']) {
        if (Array.isArray(spec[key])) {
            spec[key].forEach(child => visitVegaSpec(child, { onField, onExpr }));
        }
    }
}

export function extractVegaColumns(spec) {
    const out = new Set();
    const dotRe = /\bdatum\.([A-Za-z_][A-Za-z0-9_]*)/g;
    const bracketRe = /\bdatum\[(['"])([^'"\\]+)\1\]/g;
    visitVegaSpec(spec, {
        onField: (obj, key) => { if (obj[key]) out.add(obj[key]); },
        onExpr: (obj, key) => {
            const expr = obj[key];
            for (const m of expr.matchAll(dotRe)) out.add(m[1]);
            for (const m of expr.matchAll(bracketRe)) out.add(m[2]);
        }
    });
    return [...out];
}

export function rewriteVegaColumn(spec, oldName, newName) {
    if (!spec || typeof spec !== 'object' || !oldName || !newName || oldName === newName) return false;
    const escaped = escapeRegExp(oldName);
    const dotRe = new RegExp(`(\\bdatum\\.)${escaped}(?![A-Za-z0-9_])`, 'g');
    const bracketRe = new RegExp(`(\\bdatum\\[(['"]))${escaped}(\\2\\])`, 'g');
    const isSimpleIdent = /^[A-Za-z_][A-Za-z0-9_]*$/.test(newName);
    let changed = false;

    visitVegaSpec(spec, {
        onField: (obj, key) => {
            if (obj[key] === oldName) {
                obj[key] = newName;
                changed = true;
            }
        },
        onExpr: (obj, key) => {
            const prev = obj[key];
            let next = prev.replace(bracketRe, (_, pfx, _q, sfx) => `${pfx}${newName}${sfx}`);
            next = next.replace(dotRe, () => (isSimpleIdent ? `datum.${newName}` : `datum['${newName}']`));
            if (next !== prev) {
                obj[key] = next;
                changed = true;
            }
        }
    });
    return changed;
}

export function extractSankeyColumns(payload) {
    const st = payload?.state;
    if (!st || typeof st !== 'object') return [];
    const out = new Set();
    for (const k of ['sourceCol', 'targetCol', 'valCol']) {
        if (typeof st[k] === 'string' && st[k]) out.add(st[k]);
    }
    return [...out];
}

export function rewriteSankeyColumn(payload, oldName, newName) {
    const st = payload?.state;
    if (!st || typeof st !== 'object' || !oldName || !newName || oldName === newName) return false;
    let changed = false;
    for (const k of ['sourceCol', 'targetCol', 'valCol']) {
        if (st[k] === oldName) {
            st[k] = newName;
            changed = true;
        }
    }
    return changed;
}

/**
 * Extract unique column names referenced by a Canvas card (view-link, vega, or sankey).
 */
export function extractCardColumns(card) {
    if (!card || typeof card !== 'object') return [];
    const payload = (card.payload && typeof card.payload === 'object') ? card.payload : card;
    const type = card.type || (payload?.spec ? 'vega' : (payload?.state?.sourceCol !== undefined ? 'sankey' : 'view-link'));

    if (type === 'vega') return extractVegaColumns(payload?.spec);
    if (type === 'sankey') return extractSankeyColumns(payload);
    if (type !== 'view-link') return [];

    return [...new Set([
        ...extractLineupColumns(payload),
        ...extractExplorerColumns(payload)
    ])];
}

export const extractReferencedColumns = extractCardColumns;

/**
 * Validate whether all columns referenced by a card exist in liveColumns.
 */
export function validateCardColumns(card, liveColumns = []) {
    const liveSet = new Set(
        (Array.isArray(liveColumns) ? liveColumns : [])
            .map(c => (typeof c === 'string' ? c : c?.name))
            .filter(Boolean)
    );
    const referenced = extractCardColumns(card);
    const missingColumns = referenced.filter(col => !liveSet.has(col));
    return {
        valid: missingColumns.length === 0,
        missingColumns
    };
}

export const validateViewLink = validateCardColumns;

/**
 * Count how many cards on Canvas (view-link, vega, sankey) reference a given column name.
 */
export function countCardsReferencingColumn(canvasMgr, colName) {
    if (!colName) return 0;
    return getCanvasCards(canvasMgr).filter(
        card => (card?.type === 'view-link' || card?.type === 'vega' || card?.type === 'sankey')
            && extractCardColumns(card).includes(colName)
    ).length;
}

export const countViewLinksReferencingColumn = countCardsReferencingColumn;

export function normalizeViewLinkTarget(payload) {
    const raw = String(payload?.view || payload?.targetView || payload?.target || '').toLowerCase();
    if (raw === 'explorer' || raw === 'graphic-walker' || raw === 'graphicwalker' || raw === 'walker') {
        return 'explorer';
    }
    return 'table';
}

/**
 * Rewrite column references across View-Link, Vega, and Sankey Canvas cards and refresh mounted cards.
 */
export function rewriteCanvasColumn(canvasMgr, oldName, newName) {
    if (!oldName || !newName || oldName === newName) return 0;
    const cards = getCanvasCards(canvasMgr);
    let updatedCount = 0;

    for (const card of cards) {
        const payload = card?.payload;
        if (!payload || typeof payload !== 'object') continue;
        let changed = false;

        if (card.type === 'view-link') {
            if (rewriteLineupColumn(payload, oldName, newName)) changed = true;
            if (rewriteExplorerColumn(payload, oldName, newName)) changed = true;
            if (Array.isArray(payload.previewRows)) {
                for (const row of payload.previewRows) {
                    if (row && typeof row === 'object' && Object.prototype.hasOwnProperty.call(row, oldName)) {
                        row[newName] = row[oldName];
                        delete row[oldName];
                        changed = true;
                    }
                }
            }
        } else if (card.type === 'vega' && payload.spec) {
            if (rewriteVegaColumn(payload.spec, oldName, newName)) changed = true;
            if (Array.isArray(payload.spec?.data?.values)) {
                for (const row of payload.spec.data.values) {
                    if (row && typeof row === 'object' && Object.prototype.hasOwnProperty.call(row, oldName)) {
                        row[newName] = row[oldName];
                        delete row[oldName];
                        changed = true;
                    }
                }
            }
        } else if (card.type === 'sankey') {
            if (rewriteSankeyColumn(payload, oldName, newName)) changed = true;
        }

        if (changed) {
            updatedCount++;
            canvasMgr?.rerenderCard?.(card);
        }
    }

    return updatedCount;
}

export const rewriteViewLinkColumn = rewriteCanvasColumn;

/**
 * Build a portable Canvas view-link card capturing a Table or Explorer snapshot.
 */
export function buildViewLinkSnapshotCard({ targetView, title, description, chips, state, previewRows }) {
    const view = targetView === 'table' ? 'table' : 'explorer';
    const payload = {
        targetView: view,
        description: description || '',
        ctaLabel: view === 'table' ? 'Open in Table' : 'Open in Explorer',
        chips: chips || [],
        stateKind: 'snapshot',
        state
    };
    if (Array.isArray(previewRows) && previewRows.length > 0) {
        payload.previewRows = previewRows.slice(0, 5);
    }
    return {
        type: 'view-link',
        title: title || (view === 'table' ? 'Table Snapshot' : 'Explorer Snapshot'),
        payload,
        source: {
            origin: 'user',
            timestamp: Date.now()
        }
    };
}

/**
 * Hydrate a Table or Explorer view from a Canvas view-link card.
 */
export async function hydrateViewLink(
    card,
    { liveColumns, datasetSchema, switchToView, lineupMgr, restoreLineup, explorerMgr, showToast, onHydrated } = {}
) {
    const payload = card?.payload || {};
    const targetView = normalizeViewLinkTarget(payload);
    const viewKey = targetView === 'table' ? 'lineup' : 'graphicwalker';

    const validationCols = liveColumns || datasetSchema;
    const missingSet = new Set(
        validationCols ? validateCardColumns(card, validationCols).missingColumns : []
    );

    const snap = payload.state ?? payload.snapshot;
    const isSnapshot = payload.stateKind === 'snapshot' || Boolean(snap);

    let explorerSpecToApply = null;
    if (targetView === 'explorer') {
        if (isSnapshot && snap) {
            explorerSpecToApply = snap.spec || snap;
        } else if (payload.intent) {
            const { spec, skippedColumns } = compileExplorerIntent(payload.intent, datasetSchema || []);
            skippedColumns.forEach(c => missingSet.add(c));
            explorerSpecToApply = spec;
        }
        // Pre-seed pending spec before switching views so lazy Graphic-Walker mount renders it directly
        explorerMgr?.prepareSpecBeforeMount?.(explorerSpecToApply);
    }

    if (typeof switchToView === 'function') {
        await switchToView(viewKey);
    }

    if (targetView === 'table') {
        if (isSnapshot && snap) {
            if (typeof restoreLineup === 'function') {
                restoreLineup(snap);
            } else if (lineupMgr && typeof lineupMgr.restore === 'function') {
                lineupMgr.restore(snap);
            }
        } else if (payload.intent?.actions && lineupMgr && typeof lineupMgr.applyIntentActions === 'function') {
            const res = lineupMgr.applyIntentActions(payload.intent.actions);
            (res?.skippedColumns || []).forEach(c => missingSet.add(c));
        }
    } else if (explorerSpecToApply && explorerMgr) {
        if (typeof explorerMgr.restore === 'function') {
            const res = explorerMgr.restore({ spec: explorerSpecToApply }, validationCols);
            (res?.skippedColumns || []).forEach(c => missingSet.add(c));
        } else if (typeof explorerMgr.importState === 'function') {
            explorerMgr.importState({ spec: explorerSpecToApply });
        }
    }

    const missingColumns = [...missingSet];
    if (missingColumns.length > 0 && typeof showToast === 'function') {
        showToast(`Missing referenced columns: ${missingColumns.join(', ')}`, 'warning');
    }

    onHydrated?.(card);
    return { hydrated: true, viewKey, missingColumns };
}
