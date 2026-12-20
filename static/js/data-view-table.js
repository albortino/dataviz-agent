/**
 * Data View & Preparation Table Manager
 * Implements a lightweight, Power-Query-inspired modal for in-place schema
 * transformations: rename, cast, drop, and add columns via DuckDB-Wasm,
 * rendering a 1,000-row sample in Tabulator.
 */

import { duckdbEngine, tableToObjects, sanitizeSqlDivision } from './duckdb-engine.js';
import { fetchAiDiagram, withButtonSpinner } from './studio-utils.js';

export class DataViewManager {
    constructor(options = {}) {
        this.workbenchState = options.workbenchState || null;
        this.onCountColumnRefs = typeof options.onCountColumnRefs === 'function' ? options.onCountColumnRefs : null;
        this.onColumnsRenamed = typeof options.onColumnsRenamed === 'function' ? options.onColumnsRenamed : null;
        this.onAuthError = typeof options.onAuthError === 'function' ? options.onAuthError : null;
        this.modal = null;
        this.tabulatorTable = null;
        this.openBtn = null;
        this.closeBtn = null;
        this.cancelBtn = null;
        this.applyBtn = null;
        this.exportCsvBtn = null;
        this.resetBtn = null;
        this.undoBtn = null;
        this.searchInput = null;
        this.clearSearchBtn = null;
        this.addColToggleBtn = null;
        this.aiToggleBtn = null;
        this.formulaBar = null;
        this.tabSql = null;
        this.tabAi = null;
        this.paneSql = null;
        this.paneAi = null;
        this.newColNameInput = null;
        this.sqlExprInput = null;
        this.applyColBtn = null;
        this.aiPromptInput = null;
        this.aiGenerateBtn = null;
        this.formulaMsg = null;
        this.statsBadge = null;
        this.stagedStepsPill = null;
        this.footerSummary = null;
        this.castWarningBanner = null;

        this.stagingTable = '__dataview_staging';
        this.stagedSteps = []; // List of { type, description, sql }
        this.undoHistory = []; // List of SQL sequences to re-materialize
        this.originalRowCount = 0;
        this.activeFilter = '';
        this.activeMode = 'sql'; // 'sql' or 'ai'
    }

    init() {
        this.modal = document.getElementById('data-view-modal');
        this.openBtn = document.getElementById('open-data-view-btn');
        this.closeBtn = document.getElementById('close-data-view-modal-btn');
        this.cancelBtn = document.getElementById('dataview-cancel-btn');
        this.applyBtn = document.getElementById('dataview-apply-btn');
        this.exportCsvBtn = document.getElementById('dataview-export-csv-btn');
        this.resetBtn = document.getElementById('dataview-reset-btn');
        this.undoBtn = document.getElementById('dataview-undo-btn');
        this.searchInput = document.getElementById('dataview-search-input');
        this.clearSearchBtn = document.getElementById('dataview-clear-search-btn');
        this.addColToggleBtn = document.getElementById('dataview-add-col-toggle-btn');
        this.aiToggleBtn = document.getElementById('dataview-ai-toggle-btn');
        this.formulaBar = document.getElementById('dataview-formula-bar');
        this.tabSql = document.getElementById('dataview-tab-sql');
        this.tabAi = document.getElementById('dataview-tab-ai');
        this.paneSql = document.getElementById('dataview-pane-sql');
        this.paneAi = document.getElementById('dataview-pane-ai');
        this.newColNameInput = document.getElementById('dataview-new-col-name');
        this.sqlExprInput = document.getElementById('dataview-sql-expr');
        this.applyColBtn = document.getElementById('dataview-apply-col-btn');
        this.aiPromptInput = document.getElementById('dataview-ai-prompt-input');
        this.aiGenerateBtn = document.getElementById('dataview-ai-generate-btn');
        this.formulaMsg = document.getElementById('dataview-formula-msg');
        this.statsBadge = document.getElementById('dataview-stats-badge');
        this.stagedStepsPill = document.getElementById('dataview-staged-steps-pill');
        this.footerSummary = document.getElementById('dataview-footer-summary');
        this.castWarningBanner = document.getElementById('dataview-cast-warning-banner');

        if (this.openBtn) {
            this.openBtn.addEventListener('click', (e) => {
                e.preventDefault();
                this.open();
            });
        }

        if (this.closeBtn) this.closeBtn.addEventListener('click', () => this.handleCancel());
        if (this.cancelBtn) this.cancelBtn.addEventListener('click', () => this.handleCancel());
        if (this.applyBtn) this.applyBtn.addEventListener('click', () => this.handleApply());
        if (this.exportCsvBtn) this.exportCsvBtn.addEventListener('click', () => this.handleExportCsv());
        if (this.resetBtn) this.resetBtn.addEventListener('click', () => this.handleReset());
        if (this.undoBtn) this.undoBtn.addEventListener('click', () => this.handleUndo());

        if (this.addColToggleBtn) {
            this.addColToggleBtn.addEventListener('click', () => {
                if (this.formulaBar) {
                    const isHidden = this.formulaBar.classList.contains('hidden');
                    if (isHidden || this.activeMode !== 'sql') {
                        this.setFormulaMode('sql');
                        this.formulaBar.classList.remove('hidden');
                        if (this.newColNameInput) this.newColNameInput.focus();
                    } else {
                        this.formulaBar.classList.add('hidden');
                    }
                }
            });
        }

        if (this.aiToggleBtn) {
            this.aiToggleBtn.addEventListener('click', () => {
                if (this.formulaBar) {
                    const isHidden = this.formulaBar.classList.contains('hidden');
                    if (isHidden || this.activeMode !== 'ai') {
                        this.setFormulaMode('ai');
                        this.formulaBar.classList.remove('hidden');
                        if (this.aiPromptInput) this.aiPromptInput.focus();
                    } else {
                        this.formulaBar.classList.add('hidden');
                    }
                }
            });
        }

        if (this.tabSql) this.tabSql.addEventListener('click', () => this.setFormulaMode('sql'));
        if (this.tabAi) this.tabAi.addEventListener('click', () => this.setFormulaMode('ai'));

        if (this.applyColBtn) {
            this.applyColBtn.addEventListener('click', () => this.handleAddCalculatedColumn());
        }

        if (this.aiGenerateBtn) {
            this.aiGenerateBtn.addEventListener('click', () => this.handleGenerateAiColumn());
        }

        if (this.sqlExprInput) {
            this.sqlExprInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    this.handleAddCalculatedColumn();
                }
            });
        }

        if (this.aiPromptInput) {
            this.aiPromptInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    this.handleGenerateAiColumn();
                }
            });
        }

        if (this.searchInput) {
            this.searchInput.addEventListener('input', (e) => {
                this.activeFilter = e.target.value.trim();
                if (this.clearSearchBtn) {
                    this.clearSearchBtn.classList.toggle('hidden', !this.activeFilter);
                }
                clearTimeout(this._searchDebounceTimer);
                this._searchDebounceTimer = setTimeout(() => this.applySearchFilter(), 150);
            });
        }

        if (this.clearSearchBtn) {
            this.clearSearchBtn.addEventListener('click', () => {
                if (this.searchInput) this.searchInput.value = '';
                this.activeFilter = '';
                this.clearSearchBtn.classList.add('hidden');
                this.applySearchFilter();
            });
        }

        // Close on ESC
        window.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && this.modal && !this.modal.classList.contains('hidden')) {
                this.handleCancel();
            }
        });
    }

    setFormulaMode(mode) {
        this.activeMode = mode;
        if (this.tabSql) this.tabSql.classList.toggle('active', mode === 'sql');
        if (this.tabAi) this.tabAi.classList.toggle('active', mode === 'ai');
        if (this.paneSql) this.paneSql.classList.toggle('hidden', mode !== 'sql');
        if (this.paneAi) this.paneAi.classList.toggle('hidden', mode !== 'ai');
        this.showFormulaMsg('', 'info');

        if (mode === 'sql' && this.newColNameInput) {
            this.newColNameInput.focus();
        } else if (mode === 'ai' && this.aiPromptInput) {
            this.aiPromptInput.focus();
        }
    }

    enable() {
        if (this.openBtn) this.openBtn.disabled = false;
    }

    disable() {
        if (this.openBtn) this.openBtn.disabled = true;
    }

    async open() {
        if (!duckdbEngine || !duckdbEngine.isReady()) {
            alert('DuckDB engine is not initialized or no dataset is loaded.');
            return;
        }

        try {
            // 1. Establish isolated staging table
            await duckdbEngine.query(
                `CREATE OR REPLACE TABLE ${this.stagingTable} AS SELECT * FROM ${duckdbEngine.tableName};`
            );

            this.originalRowCount = await duckdbEngine.getRowCount();
            this.stagedSteps = [];
            this.undoHistory = [];
            this.activeFilter = '';
            if (this.searchInput) this.searchInput.value = '';
            if (this.clearSearchBtn) this.clearSearchBtn.classList.add('hidden');
            if (this.formulaBar) this.formulaBar.classList.add('hidden');
            if (this.castWarningBanner) this.castWarningBanner.classList.add('hidden');

            this.updateStagedUI();

            // 2. Show modal
            if (this.modal) this.modal.classList.remove('hidden');

            // 3. Render grid with 1,000-row sample
            await this.refreshGrid();
        } catch (err) {
            console.error('Failed to initialize Data View staging table:', err);
            alert(`Error opening Data View table: ${err.message}`);
        }
    }

    async refreshGrid() {
        if (!duckdbEngine || !duckdbEngine.isReady()) return;
        const seq = (this._refreshSeq = (this._refreshSeq || 0) + 1);

        try {
            const schema = await this.getStagingSchema();
            let whereClause = '';
            if (this.activeFilter) {
                const escapedLike = this.activeFilter
                    .replace(/\\/g, '\\\\')
                    .replace(/%/g, '\\%')
                    .replace(/_/g, '\\_')
                    .replace(/'/g, "''");
                const likeClauses = schema.map(col =>
                    `CAST("${col.name.replace(/"/g, '""')}" AS VARCHAR) ILIKE '%${escapedLike}%' ESCAPE '\\'`
                );
                if (likeClauses.length > 0) {
                    whereClause = ` WHERE (${likeClauses.join(' OR ')})`;
                }
            }
            const query = `SELECT * FROM ${this.stagingTable}${whereClause} LIMIT 1000;`;
            const table = await duckdbEngine.query(query);
            if (seq !== this._refreshSeq) return;
            const rows = tableToObjects(table);

            let totalMatching = this.originalRowCount;
            if (whereClause) {
                const cntTbl = await duckdbEngine.query(`SELECT COUNT(*) AS cnt FROM ${this.stagingTable}${whereClause};`);
                if (seq !== this._refreshSeq) return;
                totalMatching = Number(cntTbl.getChild('cnt')?.get(0) || 0);
            }

            this.renderTabulator(rows, schema);

            if (this.statsBadge) {
                const sampled = Math.min(rows.length, 1000);
                this.statsBadge.textContent = whereClause
                    ? `${sampled.toLocaleString()} shown · ${totalMatching.toLocaleString()} matching (${this.originalRowCount.toLocaleString()} total)`
                    : `${sampled.toLocaleString()} rows previewed · ${this.originalRowCount.toLocaleString()} total in dataset`;
            }
        } catch (err) {
            console.error('Failed to refresh Data View grid:', err);
        }
    }

    async getStagingSchema() {
        const table = await duckdbEngine.query(`PRAGMA table_info('${this.stagingTable}');`);
        return tableToObjects(table).map(c => ({
            name: c.name,
            type: c.type
        }));
    }

    renderTabulator(data, schema) {
        const container = document.getElementById('dataview-tabulator-table');
        if (!container) return;

        const columns = schema.map(col => {
            const typeLabel = this.getTypeCategory(col.type);
            const typeIcon = this.getTypeIcon(typeLabel);

            return {
                title: `<div class="dataview-col-header" data-col="${this.escapeHtml(col.name)}">
                            <span class="dataview-type-tag" title="Type: ${this.escapeHtml(col.type)}">${typeIcon}</span>
                            <span class="dataview-col-title" title="${this.escapeHtml(col.name)}">${this.escapeHtml(col.name)}</span>
                        </div>`,
                field: col.name,
                headerSort: true,
                headerMenu: () => this.buildColumnMenu(col),
                resizable: true,
                minWidth: 120,
                formatter: (cell) => {
                    const val = cell.getValue();
                    if (val === null || val === undefined) {
                        return '<span class="dataview-null-cell">NULL</span>';
                    }
                    return this.escapeHtml(String(val));
                }
            };
        });

        // Add index column
        columns.unshift({
            title: '#',
            formatter: 'rownum',
            headerSort: false,
            resizable: false,
            width: 55,
            frozen: true,
            cssClass: 'dataview-index-col'
        });

        if (window.Tabulator) {
            if (this.tabulatorTable) {
                this.tabulatorTable.destroy();
            }

            this.tabulatorTable = new window.Tabulator(container, {
                data: data,
                columns: columns,
                nestedFieldSeparator: false,
                layout: 'fitDataFill',
                height: '100%',
                renderVertical: 'virtual',
                placeholder: 'No matching rows in preview',
                movableColumns: false
            });
        } else {
            // Fallback plain table if CDN hasn't loaded
            container.innerHTML = `<div style="padding: 1rem; color: var(--c-danger);">Tabulator library not loaded.</div>`;
        }
    }

    buildColumnMenu(col) {
        return [
            {
                label: '<i class="fa-solid fa-pen"></i> Rename Column',
                action: (e, column) => this.promptRenameColumn(col.name)
            },
            {
                label: '<i class="fa-solid fa-arrow-right-arrow-left"></i> Change Type...',
                menu: [
                    { label: '<i class="fa-solid fa-hashtag"></i> Integer (BIGINT)', action: () => this.handleCastColumn(col.name, 'BIGINT') },
                    { label: '<i class="fa-solid fa-calculator"></i> Decimal (DOUBLE)', action: () => this.handleCastColumn(col.name, 'DOUBLE') },
                    { label: '<i class="fa-solid fa-font"></i> Text (VARCHAR)', action: () => this.handleCastColumn(col.name, 'VARCHAR') },
                    { label: '<i class="fa-regular fa-calendar"></i> Date (DATE)', action: () => this.handleCastColumn(col.name, 'DATE') },
                    { label: '<i class="fa-regular fa-clock"></i> Timestamp (TIMESTAMP)', action: () => this.handleCastColumn(col.name, 'TIMESTAMP') },
                    { label: '<i class="fa-solid fa-toggle-on"></i> Boolean (BOOLEAN)', action: () => this.handleCastColumn(col.name, 'BOOLEAN') }
                ]
            },
            { separator: true },
            {
                label: '<i class="fa-solid fa-trash-can" style="color: var(--c-danger);"></i> Drop Column',
                action: (e, column) => this.handleDropColumn(col.name)
            }
        ];
    }

    getTypeCategory(duckType) {
        const t = String(duckType || '').toUpperCase();
        if (t.includes('INT') || t.includes('HUGEINT')) return 'Integer';
        if (t.includes('DOUBLE') || t.includes('FLOAT') || t.includes('DECIMAL') || t.includes('REAL')) return 'Decimal';
        if (t.includes('DATE') && !t.includes('TIME')) return 'Date';
        if (t.includes('TIME')) return 'DateTime';
        if (t.includes('BOOL')) return 'Boolean';
        return 'Text';
    }

    getTypeIcon(typeCategory) {
        switch (typeCategory) {
            case 'Integer': return '<i class="fa-solid fa-hashtag"></i>';
            case 'Decimal': return '<i class="fa-solid fa-calculator"></i>';
            case 'Date': return '<i class="fa-regular fa-calendar"></i>';
            case 'DateTime': return '<i class="fa-regular fa-clock"></i>';
            case 'Boolean': return '<i class="fa-solid fa-toggle-on"></i>';
            default: return '<i class="fa-solid fa-font"></i>';
        }
    }

    resolveOriginalColumnName(colName) {
        let name = colName;
        for (let i = this.stagedSteps.length - 1; i >= 0; i--) {
            const step = this.stagedSteps[i];
            if (step?.type === 'rename' && step.newName === name && step.oldName) {
                name = step.oldName;
            }
        }
        return name;
    }

    async promptRenameColumn(oldName) {
        const origName = this.resolveOriginalColumnName(oldName);
        const refCount = this.onCountColumnRefs ? this.onCountColumnRefs(origName) : 0;
        const refHint = refCount > 0
            ? `\n(${refCount} Canvas View Link${refCount === 1 ? '' : 's'} reference this column and will update on Apply.)`
            : '';
        const newName = prompt(`Enter new column name for "${oldName}":${refHint}`, oldName);
        if (!newName || newName.trim() === '' || newName.trim() === oldName) return;

        const cleanName = newName.trim();
        try {
            await this.recordSnapshot();
            const sql = `ALTER TABLE ${this.stagingTable} RENAME COLUMN "${oldName.replace(/"/g, '""')}" TO "${cleanName.replace(/"/g, '""')}";`;
            await duckdbEngine.query(sql);

            this.stagedSteps.push({
                type: 'rename',
                oldName,
                newName: cleanName,
                description: `Rename "${oldName}" → "${cleanName}"`,
                sql
            });

            this.updateStagedUI();
            await this.refreshGrid();
        } catch (err) {
            alert(`Rename failed: ${err.message}`);
        }
    }

    async handleCastColumn(colName, targetType) {
        try {
            // Pre-flight check: count how many rows would convert to NULL
            const checkSql = `
                SELECT 
                    COUNT(*) FILTER (WHERE "${colName.replace(/"/g, '""')}" IS NOT NULL AND TRY_CAST("${colName.replace(/"/g, '""')}" AS ${targetType}) IS NULL) AS err_cnt,
                    COUNT(*) as total_rows
                FROM ${this.stagingTable};
            `;
            const checkRes = await duckdbEngine.queryRows(checkSql);
            const errCnt = Number(checkRes[0]?.err_cnt || 0);

            if (errCnt > 0) {
                const confirmed = confirm(
                    `Warning: ${errCnt.toLocaleString()} non-null values in "${colName}" cannot be converted to ${targetType} and will become NULL.\n\nDo you want to proceed?`
                );
                if (!confirmed) return;
            }

            await this.recordSnapshot();

            // Use DuckDB REPLACE to preserve column order when casting types.
            const quotedCol = `"${colName.replace(/"/g, '""')}"`;
            const castSql = `
                CREATE OR REPLACE TABLE ${this.stagingTable} AS 
                SELECT * REPLACE (TRY_CAST(${quotedCol} AS ${targetType}) AS ${quotedCol})
                FROM ${this.stagingTable};
            `;
            await duckdbEngine.query(castSql);

            this.stagedSteps.push({
                type: 'cast',
                description: `Cast "${colName}" to ${targetType} (${errCnt} nulls)`,
                sql: castSql
            });

            this.updateStagedUI();
            await this.refreshGrid();
        } catch (err) {
            alert(`Type cast failed: ${err.message}`);
        }
    }

    async handleDropColumn(colName) {
        const confirmed = confirm(`Are you sure you want to drop column "${colName}"?`);
        if (!confirmed) return;

        try {
            await this.recordSnapshot();
            const sql = `ALTER TABLE ${this.stagingTable} DROP COLUMN "${colName.replace(/"/g, '""')}";`;
            await duckdbEngine.query(sql);

            this.stagedSteps.push({
                type: 'drop',
                description: `Drop "${colName}"`,
                sql
            });

            this.updateStagedUI();
            await this.refreshGrid();
        } catch (err) {
            alert(`Drop column failed: ${err.message}`);
        }
    }

    async handleAddCalculatedColumn() {
        const colName = this.newColNameInput ? this.newColNameInput.value.trim() : '';
        const rawExpr = this.sqlExprInput ? this.sqlExprInput.value.trim() : '';

        if (!colName) {
            this.showFormulaMsg('Please enter a column name.', 'error');
            return;
        }
        if (!rawExpr) {
            this.showFormulaMsg('Please enter a SQL expression.', 'error');
            return;
        }

        const sanitizedExpr = sanitizeSqlDivision(rawExpr);

        // Pre-execution validation check
        try {
            const testSql = `SELECT *, (${sanitizedExpr}) AS "${colName.replace(/"/g, '""')}" FROM ${this.stagingTable} LIMIT 1;`;
            await duckdbEngine.query(testSql);
        } catch (err) {
            this.showFormulaMsg(`SQL Error: ${err.message}`, 'error');
            return;
        }

        try {
            await this.recordSnapshot();
            const addSql = `
                CREATE OR REPLACE TABLE ${this.stagingTable} AS 
                SELECT *, (${sanitizedExpr}) AS "${colName.replace(/"/g, '""')}" 
                FROM ${this.stagingTable};
            `;
            await duckdbEngine.query(addSql);

            this.stagedSteps.push({
                type: 'add',
                description: `Add "${colName}" = ${rawExpr}`,
                sql: addSql
            });

            if (this.newColNameInput) this.newColNameInput.value = '';
            if (this.sqlExprInput) this.sqlExprInput.value = '';
            if (this.formulaBar) this.formulaBar.classList.add('hidden');
            this.showFormulaMsg('', 'info');

            this.updateStagedUI();
            await this.refreshGrid();
        } catch (err) {
            this.showFormulaMsg(`Execution failed: ${err.message}`, 'error');
        }
    }

    async handleGenerateAiColumn() {
        const userPrompt = this.aiPromptInput ? this.aiPromptInput.value.trim() : '';
        if (!userPrompt) {
            this.showFormulaMsg('Please enter an instruction for the AI (e.g. "Calculate 15% discount on price").', 'error');
            return;
        }

        try {
            const schema = await this.getStagingSchema();
            const schemaList = schema.map(c => `"${c.name}" (${c.type})`).join(', ');

            const systemPrompt = `You are a DuckDB SQL scalar expression generator for tabular data preparation.
Dataset columns available: ${schemaList}

User instruction: "${userPrompt}"

Generate a valid DuckDB SQL scalar expression and a suggested clean column name to compute this calculated column.
Return ONLY valid JSON wrapped in a \`\`\`json ... \`\`\` code block with this exact shape:
{
  "column_name": "suggested_clean_name",
  "expression": "scalar DuckDB SQL expression"
}

Rules:
1. "expression" must be a scalar expression suitable for evaluation inside: SELECT *, (<expression>) AS "column_name" FROM table.
2. Quote all column references with double quotes (e.g. "price" * 0.85, UPPER("name"), COALESCE("tax", 0)).
3. Use standard DuckDB SQL functions (e.g. TRY_CAST, COALESCE, CONCAT, CASE WHEN, ROUND, date_diff).
4. Do NOT output any markdown, explanations, or conversational filler outside the \`\`\`json fence.`;

            await withButtonSpinner(this.aiGenerateBtn, async () => {
                const raw = await fetchAiDiagram({
                    systemPrompt,
                    sampleData: [],
                    codeRegex: /```(?:json)?\s*([\s\S]*?)\s*```/i
                });

                let parsed = null;
                try {
                    parsed = JSON.parse(raw);
                } catch {
                    const match = String(raw).match(/\{[\s\S]*\}/);
                    if (match) parsed = JSON.parse(match[0]);
                }

                if (!parsed || !parsed.expression) {
                    throw new Error('AI did not return a valid expression: ' + String(raw).slice(0, 80));
                }

                const colName = (parsed.column_name || 'ai_calc_col').trim().replace(/[^a-zA-Z0-9_]/g, '_');
                const sqlExpr = sanitizeSqlDivision(parsed.expression.trim());

                // Pre-execution validation check
                const testSql = `SELECT *, (${sqlExpr}) AS "${colName.replace(/"/g, '""')}" FROM ${this.stagingTable} LIMIT 1;`;
                await duckdbEngine.query(testSql);

                // Execute & add to staging table
                await this.recordSnapshot();
                const addSql = `
                    CREATE OR REPLACE TABLE ${this.stagingTable} AS 
                    SELECT *, (${sqlExpr}) AS "${colName.replace(/"/g, '""')}" 
                    FROM ${this.stagingTable};
                `;
                await duckdbEngine.query(addSql);

                this.stagedSteps.push({
                    type: 'add',
                    description: `AI: Add "${colName}" = ${sqlExpr}`,
                    sql: addSql
                });

                // Populate SQL inputs so the user has full transparency and can edit if desired
                if (this.newColNameInput) this.newColNameInput.value = colName;
                if (this.sqlExprInput) this.sqlExprInput.value = sqlExpr;
                if (this.aiPromptInput) this.aiPromptInput.value = '';

                this.showFormulaMsg(`AI successfully added column "${colName}": ${sqlExpr}`, 'info');

                this.updateStagedUI();
                await this.refreshGrid();
            });
        } catch (err) {
            console.error('AI column generation failed:', err);
            this.showFormulaMsg(`AI generation failed: ${err.message}`, 'error');
            if (err?.code === 'LLM_AUTH_ERROR') {
                this.onAuthError?.(err);
            }
        }
    }

    async recordSnapshot() {
        // Save previous step state count for simple undo
        this.undoHistory.push(this.stagedSteps.length);
        if (this.undoHistory.length > 20) this.undoHistory.shift();
    }

    async handleUndo() {
        if (this.stagedSteps.length === 0) return;
        const remaining = this.stagedSteps.slice(0, -1);

        try {
            // Re-materialize staging table from original dataset and replay remaining steps before mutating state.
            const safeBase = `"${String(duckdbEngine.tableName).replace(/"/g, '""')}"`;
            await duckdbEngine.query(
                `CREATE OR REPLACE TABLE ${this.stagingTable} AS SELECT * FROM ${safeBase};`
            );

            for (const step of remaining) {
                await duckdbEngine.query(step.sql);
            }

            this.stagedSteps = remaining;
            this.updateStagedUI();
            await this.refreshGrid();
        } catch (err) {
            console.error('Failed to undo step:', err);
            alert(`Undo failed: ${err.message}`);
        }
    }

    async handleReset() {
        if (this.stagedSteps.length === 0) return;
        const confirmed = confirm('Discard all staged transformations and reset to source dataset?');
        if (!confirmed) return;

        try {
            await duckdbEngine.query(
                `CREATE OR REPLACE TABLE ${this.stagingTable} AS SELECT * FROM ${duckdbEngine.tableName};`
            );
            this.stagedSteps = [];
            this.undoHistory = [];
            this.updateStagedUI();
            await this.refreshGrid();
        } catch (err) {
            alert(`Reset failed: ${err.message}`);
        }
    }

    async handleExportCsv() {
        try {
            const table = await duckdbEngine.query(`SELECT * FROM ${this.stagingTable};`);
            const allRecords = tableToObjects(table);

            if (window.Papa) {
                const csvString = window.Papa.unparse(allRecords);
                const blob = new Blob([csvString], { type: 'text/csv;charset=utf-8;' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `transformed_dataset_${Date.now()}.csv`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                URL.revokeObjectURL(url);
            } else {
                alert('CSV export utility not ready.');
            }
        } catch (err) {
            alert(`Export failed: ${err.message}`);
        }
    }

    async handleApply() {
        if (!duckdbEngine || !duckdbEngine.isReady()) return;

        try {
            const renames = this.stagedSteps
                .filter(s => s?.type === 'rename' && s.oldName && s.newName)
                .map(s => ({ oldName: s.oldName, newName: s.newName }));

            if (this.workbenchState && typeof this.workbenchState.commitStagingTable === 'function') {
                await this.workbenchState.commitStagingTable(this.stagingTable, {
                    stagedSteps: this.stagedSteps,
                    renames
                });
            } else {
                const safeBase = `"${String(duckdbEngine.tableName).replace(/"/g, '""')}"`;
                await duckdbEngine.query(
                    `CREATE OR REPLACE TABLE ${safeBase} AS SELECT * FROM ${this.stagingTable};`
                );
                await duckdbEngine.query(`DROP TABLE IF EXISTS ${this.stagingTable};`);
                if (renames.length > 0 && this.onColumnsRenamed) {
                    this.onColumnsRenamed(renames);
                }
            }

            if (this.tabulatorTable) {
                this.tabulatorTable.destroy();
                this.tabulatorTable = null;
            }
            this.stagedSteps = [];
            this.undoHistory = [];
            if (this.modal) this.modal.classList.add('hidden');
        } catch (err) {
            alert(`Failed to apply changes: ${err.message}`);
        }
    }

    async handleCancel() {
        if (this.stagedSteps.length > 0) {
            const confirmed = confirm(`Discard ${this.stagedSteps.length} unapplied transformation(s) and close?`);
            if (!confirmed) return;
        }

        try {
            await duckdbEngine.query(`DROP TABLE IF EXISTS ${this.stagingTable};`);
        } catch { }

        if (this.tabulatorTable) {
            this.tabulatorTable.destroy();
            this.tabulatorTable = null;
        }
        this.stagedSteps = [];
        this.undoHistory = [];
        if (this.modal) this.modal.classList.add('hidden');
    }

    applySearchFilter() {
        this.refreshGrid();
    }

    updateStagedUI() {
        const count = this.stagedSteps.length;
        if (this.stagedStepsPill) {
            this.stagedStepsPill.textContent = `${count} staged change${count === 1 ? '' : 's'}`;
            this.stagedStepsPill.classList.toggle('active', count > 0);
        }

        if (this.undoBtn) {
            this.undoBtn.disabled = count === 0;
        }
        if (this.resetBtn) {
            this.resetBtn.disabled = count === 0;
        }

        if (this.footerSummary) {
            if (count === 0) {
                this.footerSummary.textContent = 'No unapplied changes.';
            } else {
                const latest = this.stagedSteps[this.stagedSteps.length - 1];
                this.footerSummary.textContent = `${count} change(s) staged. Latest: ${latest.description}`;
            }
        }
    }

    showFormulaMsg(text, type = 'info') {
        if (!this.formulaMsg) return;
        this.formulaMsg.textContent = text;
        this.formulaMsg.className = `dataview-formula-msg ${type}`;
        this.formulaMsg.classList.toggle('hidden', !text);
    }

    escapeHtml(str) {
        if (!str) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }
}
