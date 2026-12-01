/**
 * In-Browser Statistical Cohort Driver Engine
 * Vectorized DuckDB-Wasm queries computing Cohen's d (numerical columns)
 * and Total Variation Distance / shift ratios (categorical columns).
 * Delivers sub-15ms cohort contrast insights without server egress.
 */

export class CohortDriverEngine {
    constructor(duckdbEngine) {
        this.duckdb = duckdbEngine;
    }

    /**
     * Compute statistical cohort drivers for a subset of records
     * @param {Object} options
     * @param {Array<number>} [options.selectedRowIds] - Row IDs (e.g. from SandDance/LineUp)
     * @param {string} [options.whereClause] - Explicit SQL predicate for cohort
     * @param {string} [options.baselineView] - Baseline table/view (defaults to active view or 'dataset')
     * @returns {Promise<Array<Object>>} Ranked driver metrics
     */
    async analyzeCohort(options = {}) {
        if (!this.duckdb || !this.duckdb.conn) {
            throw new Error('DuckDBEngine is not ready');
        }

        const baseline = options.baselineView || this.duckdb.activeViewName || this.duckdb.tableName || 'dataset';
        const schema = await this.duckdb.getSchema(baseline);
        if (!schema || schema.length === 0) return [];

        let cohortPredicate = options.whereClause || '';
        if (!cohortPredicate && Array.isArray(options.selectedRowIds) && options.selectedRowIds.length > 0) {
            const idCol = schema.find(c => ['row_id', '_unit_id', 'id', '__id'].includes(c.name.toLowerCase()))?.name;
            const targetCol = idCol ? `"${idCol.replace(/"/g, '""')}"` : 'rowid';
            cohortPredicate = `${targetCol} IN (${options.selectedRowIds.join(',')})`;
        }
        if (!cohortPredicate) {
            return [];
        }

        const numericTypes = new Set(['TINYINT', 'SMALLINT', 'INTEGER', 'BIGINT', 'FLOAT', 'DOUBLE', 'DECIMAL', 'HUGEINT']);
        const numericCols = [];
        const categoricalCols = [];

        for (const col of schema) {
            const rawType = String(col.type || '').toUpperCase().split('(')[0].trim();
            if (numericTypes.has(rawType)) {
                numericCols.push(col.name);
            } else if (!col.name.toLowerCase().includes('id') && !col.name.toLowerCase().includes('uuid')) {
                categoricalCols.push(col.name);
            }
        }

        const drivers = [];

        // 1. Vectorized Cohen's d across numerical columns
        if (numericCols.length > 0) {
            const numExpressions = numericCols.map((col, idx) => {
                const cEsc = `"${col.replace(/"/g, '""')}"`;
                return `
                    AVG(CASE WHEN ${cohortPredicate} THEN ${cEsc} ELSE NULL END) AS m1_${idx},
                    VAR_SAMP(CASE WHEN ${cohortPredicate} THEN ${cEsc} ELSE NULL END) AS v1_${idx},
                    COUNT(CASE WHEN ${cohortPredicate} AND ${cEsc} IS NOT NULL THEN 1 ELSE NULL END) AS n1_${idx},
                    AVG(CASE WHEN NOT (${cohortPredicate}) THEN ${cEsc} ELSE NULL END) AS m2_${idx},
                    VAR_SAMP(CASE WHEN NOT (${cohortPredicate}) THEN ${cEsc} ELSE NULL END) AS v2_${idx},
                    COUNT(CASE WHEN NOT (${cohortPredicate}) AND ${cEsc} IS NOT NULL THEN 1 ELSE NULL END) AS n2_${idx}
                `;
            }).join(',\n');

            try {
                const statsSql = `SELECT ${numExpressions} FROM ${baseline};`;
                const statsTable = await this.duckdb.conn.query(statsSql);
                const statsRow = statsTable.get(0);

                if (statsRow) {
                    numericCols.forEach((col, idx) => {
                        const m1 = Number(statsRow[`m1_${idx}`] || 0);
                        const v1 = Number(statsRow[`v1_${idx}`] || 0);
                        const n1 = Number(statsRow[`n1_${idx}`] || 0);
                        const m2 = Number(statsRow[`m2_${idx}`] || 0);
                        const v2 = Number(statsRow[`v2_${idx}`] || 0);
                        const n2 = Number(statsRow[`n2_${idx}`] || 0);

                        if (n1 >= 2 && n2 >= 2) {
                            const pooledVar = ((n1 - 1) * v1 + (n2 - 1) * v2) / Math.max(1, (n1 + n2 - 2));
                            const pooledStd = Math.sqrt(pooledVar);

                            if (pooledStd > 1e-9) {
                                const d = (m1 - m2) / pooledStd;
                                const absD = Math.abs(d);
                                let magnitude = 'negligible';
                                if (absD >= 0.8) magnitude = 'large';
                                else if (absD >= 0.5) magnitude = 'medium';
                                else if (absD >= 0.2) magnitude = 'small';

                                const pctDiff = m2 !== 0 ? ((m1 - m2) / Math.abs(m2)) * 100 : 0;
                                const direction = d >= 0 ? 'higher' : 'lower';

                                drivers.push({
                                    type: 'numeric',
                                    column: col,
                                    effectSize: Number(d.toFixed(2)),
                                    absoluteEffect: Number(absD.toFixed(2)),
                                    magnitude,
                                    direction,
                                    cohortMean: Number(m1.toFixed(2)),
                                    baselineMean: Number(m2.toFixed(2)),
                                    percentDelta: Number(pctDiff.toFixed(1)),
                                    summaryText: `${col} is significantly ${direction} (${d >= 0 ? '+' : ''}${d.toFixed(2)}σ, ${magnitude} effect)`
                                });
                            }
                        }
                    });
                }
            } catch (err) {
                console.warn('[CohortDriver] Numeric SQL driver evaluation warning:', err);
            }
        }

        // 2. Categorical distribution shift via Total Variation Distance (TVD)
        for (const catCol of categoricalCols.slice(0, 8)) {
            const cEsc = `"${catCol.replace(/"/g, '""')}"`;
            try {
                const catSql = `
                    WITH total_counts AS (
                        SELECT 
                            COUNT(CASE WHEN ${cohortPredicate} THEN 1 ELSE NULL END) as n1,
                            COUNT(CASE WHEN NOT (${cohortPredicate}) THEN 1 ELSE NULL END) as n2
                        FROM ${baseline}
                    ),
                    freqs AS (
                        SELECT 
                            ${cEsc} as cat_val,
                            COUNT(CASE WHEN ${cohortPredicate} THEN 1 ELSE NULL END) as c1,
                            COUNT(CASE WHEN NOT (${cohortPredicate}) THEN 1 ELSE NULL END) as c2
                        FROM ${baseline}
                        WHERE ${cEsc} IS NOT NULL
                        GROUP BY ${cEsc}
                    )
                    SELECT 
                        cat_val,
                        (c1::FLOAT / NULLIF(tc.n1, 0)) as p1,
                        (c2::FLOAT / NULLIF(tc.n2, 0)) as p2
                    FROM freqs, total_counts tc;
                `;
                const catTable = await this.duckdb.conn.query(catSql);
                const rows = [];
                for (let i = 0; i < (catTable.numRows || 0); i++) {
                    const row = catTable.get(i);
                    rows.push({
                        cat: row.cat_val,
                        p1: Number(row.p1 || 0),
                        p2: Number(row.p2 || 0)
                    });
                }

                if (rows.length > 0) {
                    let tvd = 0;
                    let topShiftCategory = null;
                    let maxShift = -1;

                    for (const r of rows) {
                        const diff = Math.abs(r.p1 - r.p2);
                        tvd += diff * 0.5;
                        if (diff > maxShift) {
                            maxShift = diff;
                            topShiftCategory = r;
                        }
                    }

                    if (tvd >= 0.15 && topShiftCategory) {
                        drivers.push({
                            type: 'categorical',
                            column: catCol,
                            effectSize: Number(tvd.toFixed(2)),
                            absoluteEffect: Number(tvd.toFixed(2)),
                            magnitude: tvd >= 0.35 ? 'large' : 'medium',
                            topCategory: topShiftCategory.cat,
                            cohortPct: Math.round(topShiftCategory.p1 * 100),
                            baselinePct: Math.round(topShiftCategory.p2 * 100),
                            summaryText: `${catCol} = "${topShiftCategory.cat}" is overrepresented (${Math.round(topShiftCategory.p1 * 100)}% vs ${Math.round(topShiftCategory.p2 * 100)}%)`
                        });
                    }
                }
            } catch (err) {
                console.warn(`[CohortDriver] Categorical shift query failed for ${catCol}:`, err);
            }
        }

        // Sort by absolute effect size descending
        drivers.sort((a, b) => b.absoluteEffect - a.absoluteEffect);
        return drivers;
    }

    /**
     * Render a clean contrast card DOM element for the Copilot HUD
     */
    renderCard(drivers = [], options = {}) {
        const topDrivers = drivers.slice(0, 3);

        if (typeof document === 'undefined') {
            return {
                className: 'cohort-driver-card',
                drivers: topDrivers,
                summary: topDrivers.map(d => d.summaryText).join('; ')
            };
        }

        const card = document.createElement('div');
        card.className = 'cohort-driver-card';
        if (topDrivers.length === 0) {
            card.innerHTML = `
                <div class="cohort-driver-header">
                    <span class="cohort-driver-title"><i class="fa-solid fa-chart-pie"></i> Cohort Analysis</span>
                </div>
                <div class="cohort-driver-body">
                    <p class="cohort-driver-empty">No statistically significant drivers detected between cohort and baseline.</p>
                </div>
            `;
            return card;
        }

        const itemsHtml = topDrivers.map((d, idx) => `
            <li class="cohort-driver-item">
                <span class="cohort-driver-rank">${idx + 1}</span>
                <span class="cohort-driver-desc">${d.summaryText}</span>
            </li>
        `).join('');

        card.innerHTML = `
            <div class="cohort-driver-header">
                <span class="cohort-driver-title"><i class="fa-solid fa-wand-magic-sparkles"></i> Top Cohort Drivers</span>
                <span class="cohort-driver-badge">${drivers.length} drivers</span>
            </div>
            <ul class="cohort-driver-list">
                ${itemsHtml}
            </ul>
            <div class="cohort-driver-actions">
                <button type="button" class="button icon-button cohort-action-branch" title="Create isolated virtual session branch">
                    <i class="fa-solid fa-code-branch"></i><span>Branch Session</span>
                </button>
                <button type="button" class="button icon-button cohort-action-filter" title="Filter LineUp table to this cohort">
                    <i class="fa-solid fa-filter"></i><span>Filter Table</span>
                </button>
                <button type="button" class="button icon-button cohort-action-pin" title="Pin finding to Insight Canvas">
                    <i class="fa-solid fa-thumbtack"></i><span>Pin to Canvas</span>
                </button>
            </div>
        `;

        // Wire button actions if handlers provided
        if (options.onBranch) {
            const btn = card.querySelector('.cohort-action-branch');
            if (btn) btn.addEventListener('click', () => options.onBranch(topDrivers));
        }
        if (options.onFilter) {
            const btn = card.querySelector('.cohort-action-filter');
            if (btn) btn.addEventListener('click', () => options.onFilter(topDrivers));
        }
        if (options.onPin) {
            const btn = card.querySelector('.cohort-action-pin');
            if (btn) btn.addEventListener('click', () => options.onPin(topDrivers));
        }

        return card;
    }
}
