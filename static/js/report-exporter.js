/**
 * External IDE Hand-Off Bridge Module
 * Compiles an AI-ready analytical memo (REPORT.md) containing:
 * - Executive BLUF summary
 * - Complete data dictionary & missingness profile
 * - Verbatim DuckDB SQL lineage for all virtual views
 * - Documented cohort effect sizes (Cohen's d and distribution shifts)
 * - Next-stage prompt for Cursor, Antigravity, or Claude Code
 * Packages the memo with clean data extracts for production engineering.
 */

export class ReportExporter {
    constructor(duckdbEngine, options = {}) {
        this.duckdb = duckdbEngine;
        this.getCanvasItems = options.getCanvasItems || (() => []);
    }

    /**
     * Generate structured analytical markdown memo string
     */
    async generateMarkdownReport(metadata = {}) {
        if (!this.duckdb || !this.duckdb.conn) {
            throw new Error('DuckDB engine is not initialized');
        }

        const activeTable = this.duckdb.activeViewName || this.duckdb.tableName || 'dataset';
        const schema = await this.duckdb.getSchema(activeTable);
        const rowCount = await this.duckdb.getRowCount(activeTable);
        const lineage = this.duckdb.getSchemaLineage ? this.duckdb.getSchemaLineage(activeTable) : [];

        const timestamp = new Date().toISOString().replace('T', ' ').slice(0, 19);
        const datasetName = metadata.datasetName || 'Active Dataset';

        let md = `# Analytical Exploration Report: ${datasetName}\n\n`;
        md += `* **Generated At:** ${timestamp} UTC\n`;
        md += `* **Active View:** \`${activeTable}\` (${rowCount.toLocaleString()} rows, ${schema.length} columns)\n`;
        md += `* **Author / Tool:** Dataviz-Agent Workbench\n\n`;
        md += `---\n\n`;

        // 1. Executive BLUF Summary
        md += `## 1. Executive Summary (BLUF)\n\n`;
        md += `This exploratory data analysis was conducted in Dataviz-Agent using in-browser DuckDB-Wasm and visual profiling. `;
        md += `The active analytical session represents ${rowCount.toLocaleString()} records across ${schema.length} feature attributes. `;
        if (lineage.length > 1) {
            md += `Data was segmented through a ${lineage.length}-stage virtual view DAG to isolate high-variance cohorts.\n\n`;
        } else {
            md += `Initial exploratory profiling was conducted on the complete root table.\n\n`;
        }

        // 2. Data Dictionary & Profile
        md += `## 2. Dataset Schema & Column Profile\n\n`;
        md += `| Column Name | Inferred SQL Type |\n`;
        md += `| :--- | :--- |\n`;
        schema.forEach(col => {
            md += `| \`${col.name}\` | \`${col.type}\` |\n`;
        });
        md += `\n`;

        // 3. Transformation & Virtual View Lineage
        md += `## 3. SQL Transformation & Cohort Lineage\n\n`;
        if (lineage.length > 0) {
            lineage.forEach((node, idx) => {
                if (node.isRoot) {
                    md += `### Step 1: Base Table (\`${node.name}\`)\n`;
                    md += `Root ingestion containing full source records.\n\n`;
                } else {
                    md += `### Step ${idx + 1}: Virtual Cohort View (\`${node.name}\`)\n`;
                    md += `* **Parent View:** \`${node.parent}\`\n`;
                    md += `* **Filter Predicate:** \`${node.whereClause}\`\n`;
                    md += `* **Active Cohort Rows:** ${node.rowCount ? node.rowCount.toLocaleString() : 'N/A'}\n\n`;
                    md += `\`\`\`sql\nCREATE VIEW ${node.name} AS \nSELECT * FROM ${node.parent} \nWHERE ${node.whereClause};\n\`\`\`\n\n`;
                }
            });
        } else {
            md += `No virtual view filters applied; active table operates on raw root data.\n\n`;
        }

        // 4. Documented Cohort Drivers (if stored)
        if (Array.isArray(metadata.cohortDrivers) && metadata.cohortDrivers.length > 0) {
            md += `## 4. Statistically Significant Cohort Drivers\n\n`;
            md += `The following attributes exhibited the largest statistical divergence between the selected cohort and baseline:\n\n`;
            md += `| Driver Metric | Effect Size (Cohen's d / TVD) | Magnitude | Finding Description |\n`;
            md += `| :--- | :--- | :--- | :--- |\n`;
            metadata.cohortDrivers.forEach(d => {
                md += `| **${d.column}** | \`${d.effectSize}σ\` | *${d.magnitude}* | ${d.summaryText} |\n`;
            });
            md += `\n`;
        }

        // 5. Pinned Canvas Insights
        const canvasItems = this.getCanvasItems();
        if (Array.isArray(canvasItems) && canvasItems.length > 0) {
            md += `## 5. Pinned Canvas Insights & Visual Takeaways\n\n`;
            canvasItems.forEach((item, idx) => {
                md += `### Finding ${idx + 1}: ${item.title || 'Pinned Finding'}\n`;
                if (item.type === 'view-link') {
                    const p = item.payload || {};
                    const targetLabel = p.targetView === 'table' ? 'Table' : 'Explorer';
                    md += `> **View Link (${targetLabel}):** ${p.description || p.ctaLabel || `Open in ${targetLabel}`}\n`;
                    if (Array.isArray(p.chips) && p.chips.length > 0) {
                        md += `> *Context:* ${p.chips.map(c => `\`${typeof c === 'string' ? c : (c?.label || c?.column || '')}\``).filter(Boolean).join(', ')}\n`;
                    }
                    md += `\n`;
                    return;
                }
                const bodyText = item.content ?? item.payload?.content;
                if (bodyText) md += `${bodyText}\n\n`;
                const vegaSpec = item.vegaSpec ?? item.payload?.spec;
                if (vegaSpec) {
                    md += `<details><summary>View Vega-Lite Specification</summary>\n\n\`\`\`json\n${JSON.stringify(vegaSpec, null, 2)}\n\`\`\`\n</details>\n\n`;
                }
            });
        }

        // 6. Pre-Composed Prompt for Next-Stage Coding Agents
        md += `## 6. Prompt for Coding Assistant (Cursor / Antigravity / Claude Code)\n\n`;
        md += `Copy and paste the prompt below into your coding assistant to productionize this analysis:\n\n`;
        md += `\`\`\`markdown\n`;
        md += `I have completed exploratory data analysis on \`${datasetName}\` using Dataviz-Agent. `;
        md += `The active cohort has ${rowCount.toLocaleString()} rows and ${schema.length} columns. `;
        if (metadata.cohortDrivers && metadata.cohortDrivers.length > 0) {
            md += `Key drivers identified: ${metadata.cohortDrivers.map(d => d.column).join(', ')}. `;
        }
        md += `Using the attached report and dataset slice:\n`;
        md += `1. Build a clean, reproducible Python pipeline (using Polars or Pandas) that reproduces the transformations.\n`;
        md += `2. Implement predictive modeling or hypothesis tests evaluating the primary drivers.\n`;
        md += `3. Produce publication-grade Seaborn / Plotly visual graphics.\n`;
        md += `\`\`\`\n`;

        return md;
    }

    /**
     * Download the REPORT.md file directly in the browser
     */
    async downloadReport(metadata = {}) {
        const md = await this.generateMarkdownReport(metadata);
        const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        const dateStr = new Date().toISOString().slice(0, 10);
        link.href = url;
        link.download = `REPORT-${dateStr}.md`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
    }
}
