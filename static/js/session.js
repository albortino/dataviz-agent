/**
 * Session State Management Module
 * Serializes and restores the entire analytics workspace state (LineUp, Graphic-Walker,
 * SandDance, Mermaid, Sankey, Agent) into a portable JSON session file.
 * Validates external datasets against the session's column schema and shape.
 */

import { isInternalColumn } from './studio-utils.js';

export const SESSION_FORMAT = 'dataviz-agent-session';
export const SESSION_VERSION = 2;
export const INTERNAL_TOOL_COLUMNS = new Set(['GL_ORDINAL', '_unit_id', '__row_id', '__index']);

function _isInternal(col) {
    return INTERNAL_TOOL_COLUMNS.has(col) || isInternalColumn(col);
}

function _collectDatasetColumns(dataset, maxSample = 500) {
    const colSet = new Set();
    const limit = Math.min(dataset.length, maxSample);
    for (let i = 0; i < limit; i++) {
        const row = dataset[i];
        if (!row || typeof row !== 'object') continue;
        for (const key of Object.keys(row)) {
            if (!_isInternal(key)) colSet.add(key);
        }
    }
    return Array.from(colSet);
}

/**
 * Validates whether an uploaded candidate dataset satisfies the schema required by a session.
 * Checks required columns and reports shape differences without checking the original filename.
 * 
 * @param {object} session - Parsed session JSON
 * @param {Array<object>} dataset - Array of row objects
 * @returns {object} Validation result { valid, missingColumns, extraColumns, expectedRowCount, actualRowCount, rowCountDiff }
 */
export function validateDatasetForSession(session, dataset) {
    if (!session || typeof session !== 'object') {
        return { valid: false, error: 'Invalid session payload' };
    }
    if (session.format !== SESSION_FORMAT) {
        return { valid: false, error: `Unsupported session format: "${session.format || 'unknown'}"` };
    }
    if (session.version !== undefined && Number(session.version) > SESSION_VERSION) {
        return { valid: false, error: `Unsupported session version: ${session.version} (max supported: ${SESSION_VERSION})` };
    }
    if (!dataset || !Array.isArray(dataset) || dataset.length === 0) {
        return { valid: false, error: 'No dataset provided or dataset is empty' };
    }

    const expectedCols = ((session.datasetSchema && Array.isArray(session.datasetSchema.columns))
        ? session.datasetSchema.columns
        : []).filter(col => !_isInternal(col));
    const actualCols = _collectDatasetColumns(dataset);
    const actualColSet = new Set(actualCols);

    const missingColumns = expectedCols.filter(col => !actualColSet.has(col));
    const extraColumns = actualCols.filter(col => !expectedCols.includes(col));
    const expectedRowCount = Number(session.datasetSchema?.rowCount) || 0;
    const actualRowCount = dataset.length;
    const rowCountDiff = Math.abs(actualRowCount - expectedRowCount);

    return {
        valid: missingColumns.length === 0,
        missingColumns,
        extraColumns,
        expectedRowCount,
        actualRowCount,
        rowCountDiff
    };
}

/**
 * Pure session state serializer.
 */
export function serializeSession({
    currentData,
    datasetName = null,
    activeView,
    activePlotType = null,
    agentOpen = false,
    managers = {},
    lineupInstance = null,
    duckdbEngine = null // eslint-disable-line no-unused-vars
}) {
    if (!currentData || !Array.isArray(currentData) || currentData.length === 0) {
        throw new Error('Cannot export session: No active dataset loaded.');
    }

    const columns = _collectDatasetColumns(currentData);
    const datasetSchema = {
        name: datasetName || 'dataset.csv',
        rowCount: currentData.length,
        columnCount: columns.length,
        columns
    };

    let lineupDump = null;
    if (managers.lineup?.dumpState) {
        try {
            lineupDump = managers.lineup.dumpState();
        } catch (err) {
            console.warn('Failed to dump LineUp state:', err);
        }
    } else if (lineupInstance && typeof lineupInstance.dump === 'function') {
        try {
            lineupDump = lineupInstance.dump();
        } catch (err) {
            console.warn('Failed to dump LineUp state:', err);
        }
    }

    return {
        format: SESSION_FORMAT,
        version: SESSION_VERSION,
        exportedAt: new Date().toISOString(),
        activeView: activeView || 'lineup',
        ...(activePlotType ? { activePlotType } : {}),
        ...(agentOpen ? { agentOpen: true } : {}),
        datasetSchema,
        tools: {
            lineup: lineupDump ? { dump: lineupDump } : null,
            graphicWalker: managers.graphicWalker?.exportState ? managers.graphicWalker.exportState() : null,
            sanddance: managers.sanddance?.exportState ? managers.sanddance.exportState() : null,
            sankey: managers.sankey?.exportState ? managers.sankey.exportState() : null,
            mermaid: managers.mermaid?.exportState ? managers.mermaid.exportState() : null,
            vega: managers.vega?.exportState ? managers.vega.exportState() : null,
            agent: managers.agent?.exportState ? managers.agent.exportState() : null,
            canvas: managers.canvas?.exportState ? managers.canvas.exportState() : null
        }
    };
}

/**
 * Triggers a browser JSON download for a serialized session object.
 */
export function downloadSessionJson(session) {
    const dateStr = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `dataviz-session-${dateStr}.json`;
    const jsonStr = JSON.stringify(session, null, 2);
    const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(link.href);
    return session;
}

/**
 * Extracts and bundles active workspace state into a JSON file download.
 */
export function exportSession(options) {
    const session = serializeSession(options);
    return downloadSessionJson(session);
}

/**
 * Restores workspace tool states and switches to the saved active view tab.
 * Returns structured { ok, restored, skipped, errors } instead of swallowing failures silently.
 */
export async function restoreSessionState(session, { managers = {}, restoreLineup, activateView, resetMissingTools = false } = {}) {
    const restored = [];
    const skipped = [];
    const errors = [];

    if (!session || !session.tools || typeof session.tools !== 'object') {
        return { ok: true, restored, skipped, errors };
    }

    const tools = session.tools;
    const toolOrder = ['sanddance', 'graphicWalker', 'sankey', 'mermaid', 'vega', 'agent', 'canvas'];

    // Restore LineUp
    if (tools.lineup && tools.lineup.dump && typeof restoreLineup === 'function') {
        try {
            await restoreLineup(tools.lineup.dump);
            restored.push('lineup');
        } catch (e) {
            console.warn('Error restoring LineUp from session:', e);
            errors.push({ tool: 'lineup', error: String(e?.message || e) });
        }
    } else {
        skipped.push('lineup');
    }

    for (const key of toolOrder) {
        const mgr = managers[key];
        const state = tools[key];
        if (state && mgr?.importState) {
            try {
                await mgr.importState(state);
                restored.push(key);
            } catch (e) {
                console.warn(`Error restoring ${key} from session:`, e);
                errors.push({ tool: key, error: String(e?.message || e) });
            }
        } else {
            if (resetMissingTools && mgr) {
                try {
                    if (typeof mgr.reset === 'function') mgr.reset();
                    else if (typeof mgr.clear === 'function') mgr.clear();
                } catch (e) {
                    console.warn(`Error resetting ${key} during restore:`, e);
                }
            }
            skipped.push(key);
        }
    }

    // Switch to active view
    if (session.activeView && typeof activateView === 'function') {
        try {
            await activateView(session.activeView);
        } catch (e) {
            console.warn('Error activating view:', e);
            errors.push({ tool: 'activeView', error: String(e?.message || e) });
        }
    }

    return { ok: errors.length === 0, restored, skipped, errors };
}
