/**
 * Pure Active Dataset & DuckDB Mutation State
 * Owns the canonical JS dataset snapshot and single-dispatch schema updates.
 */

import { tableToObjects } from './duckdb-engine.js';
import { isInternalColumn } from './studio-utils.js';

export function createWorkbenchState({ duckdbEngine, onSchemaUpdated, onColumnsRenamed } = {}) {
    let _records = [];
    let _datasetName = null;

    const getSnapshot = () => _records;
    const getDatasetName = () => _datasetName;
    const getLiveColumns = () => (
        _records.length > 0
            ? Object.keys(_records[0]).filter(c => !isInternalColumn(c))
            : []
    );

    const emitSchemaUpdated = (detail) => {
        if (typeof onSchemaUpdated === 'function') {
            onSchemaUpdated(detail);
        }
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
            window.dispatchEvent(new CustomEvent('dataset:schema-updated', { detail }));
        }
    };

    const reloadRecordsFromDuckDB = async () => {
        const table = await duckdbEngine.query(`SELECT * FROM ${duckdbEngine.tableName};`);
        _records = tableToObjects(table);
        const schema = typeof duckdbEngine.getSchema === 'function' ? await duckdbEngine.getSchema() : [];
        const newColumns = Array.isArray(schema) && schema.length > 0
            ? schema.map(c => c.name).filter(c => !isInternalColumn(c))
            : getLiveColumns();
        return { newColumns, totalRows: _records.length };
    };

    async function replaceDataset(records, { datasetName = null, alreadyInDuckDB = false } = {}) {
        _records = Array.isArray(records) ? records : [];
        _datasetName = datasetName || _datasetName || 'dataset.csv';

        if (!alreadyInDuckDB && duckdbEngine && typeof duckdbEngine.loadJSON === 'function' && _records.length > 0) {
            try {
                await duckdbEngine.loadJSON(_records);
            } catch (err) {
                console.warn('DuckDB loadJSON unavailable; continuing with JS dataset:', err);
            }
        }

        const detail = {
            mutationType: 'replace',
            datasetName: _datasetName,
            newColumns: getLiveColumns(),
            totalRows: _records.length
        };
        emitSchemaUpdated(detail);
        return detail;
    }

    async function commitColumnExpression(columnName, sqlExpr) {
        if (!duckdbEngine || typeof duckdbEngine.isReady !== 'function' || !duckdbEngine.isReady()) {
            throw new Error('DuckDB engine is not initialized or ready.');
        }
        await duckdbEngine.addColumnExpression(columnName, sqlExpr);
        const { newColumns, totalRows } = await reloadRecordsFromDuckDB();
        const detail = {
            mutationType: 'add-column',
            columnName,
            newColumns,
            totalRows
        };
        emitSchemaUpdated(detail);
        return detail;
    }

    async function commitStagingTable(stagingTable, { stagedSteps = [], renames = [] } = {}) {
        if (!duckdbEngine || typeof duckdbEngine.isReady !== 'function' || !duckdbEngine.isReady()) {
            throw new Error('DuckDB engine is not initialized or ready.');
        }
        await duckdbEngine.query(`CREATE OR REPLACE TABLE ${duckdbEngine.tableName} AS SELECT * FROM ${stagingTable};`);
        await duckdbEngine.query(`DROP TABLE IF EXISTS ${stagingTable};`);

        const { newColumns, totalRows } = await reloadRecordsFromDuckDB();
        if (Array.isArray(renames) && renames.length > 0 && typeof onColumnsRenamed === 'function') {
            onColumnsRenamed(renames);
        }

        const detail = {
            mutationType: 'batch-transform',
            stagedCount: Array.isArray(stagedSteps) ? stagedSteps.length : 0,
            newColumns,
            totalRows
        };
        emitSchemaUpdated(detail);
        return detail;
    }

    function clear() {
        _records = [];
        _datasetName = null;
    }

    return {
        replaceDataset,
        commitColumnExpression,
        commitStagingTable,
        clear,
        getSnapshot,
        getDatasetName,
        getLiveColumns
    };
}
