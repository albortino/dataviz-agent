/**
 * External IDE Hand-Off Bridge Module
 * Compiles an AI-ready analytical memo (REPORT.md) containing:
 * - Executive BLUF summary
 * - Complete data dictionary & missingness profile
 * - Pinned Canvas insights & visual takeaways
 * - Next-stage prompt for Cursor, Antigravity, or Claude Code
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

        const tableName = this.duckdb.tableName || 'dataset';
        const schema = await this.duckdb.getSchema();
        const rowCount = await this.duckdb.getRowCount();

        const timestamp = new Date().toISOString().replace('T', ' ').slice(0, 19);
        const datasetName = metadata.datasetName || 'Active Dataset';

        let md = `# Analytical Exploration Report: ${datasetName}\n\n`;
        md += `* **Generated At:** ${timestamp} UTC\n`;
        md += `* **Active Table:** \`${tableName}\` (${rowCount.toLocaleString()} rows, ${schema.length} columns)\n`;
        md += `* **Author / Tool:** Dataviz-Agent Workbench\n\n`;
        md += `---\n\n`;

        // 1. Executive BLUF Summary
        md += `## 1. Executive Summary (BLUF)\n\n`;
        md += `This exploratory data analysis was conducted in Dataviz-Agent using in-browser DuckDB-Wasm and visual profiling. `;
        md += `The active analytical session represents ${rowCount.toLocaleString()} records across ${schema.length} feature attributes.\n\n`;

        // 2. Data Dictionary & Profile
        md += `## 2. Dataset Schema & Column Profile\n\n`;
        md += `| Column Name | Inferred SQL Type |\n`;
        md += `| :--- | :--- |\n`;
        schema.forEach(col => {
            md += `| \`${col.name}\` | \`${col.type}\` |\n`;
        });
        md += `\n`;

        // 3. Pinned Canvas Insights
        const canvasItems = (this.getCanvasItems() || []).filter(item => item && item.type !== 'shape');
        if (canvasItems.length > 0) {
            md += `## 3. Pinned Canvas Insights & Visual Takeaways\n\n`;
            canvasItems.forEach((item, idx) => {
                md += `### Finding ${idx + 1}: ${item.title || 'Pinned Finding'}\n`;
                if (item.type === 'view-link') {
                    const p = item.payload || {};
                    const rawTarget = String(p.view || p.targetView || p.target || '').toLowerCase();
                    const isExplorer = rawTarget === 'explorer' || rawTarget === 'graphic-walker' || rawTarget === 'graphicwalker' || rawTarget === 'walker';
                    const targetLabel = isExplorer ? 'Explorer' : 'Table';
                    md += `> **View Link (${targetLabel}):** ${p.description || p.ctaLabel || `Open in ${targetLabel}`}\n`;
                    if (Array.isArray(p.chips) && p.chips.length > 0) {
                        const chipLabels = p.chips
                            .map(c => typeof c === 'string' ? c : (c?.label || c?.column || ''))
                            .filter(Boolean)
                            .map(c => `\`${c}\``);
                        if (chipLabels.length > 0) {
                            md += `> *Context:* ${chipLabels.join(', ')}\n`;
                        }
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
                if (item.type === 'mermaid' && item.payload?.code) {
                    md += `\`\`\`mermaid\n${item.payload.code}\n\`\`\`\n\n`;
                }
                if (item.type === 'sankey' && item.payload?.state?.text) {
                    md += `\`\`\`text\n${item.payload.state.text}\n\`\`\`\n\n`;
                }
            });
        }

        // 4. Pre-Composed Prompt for Next-Stage Coding Agents
        md += `## 4. Prompt for Coding Assistant (Cursor / Antigravity / Claude Code)\n\n`;
        md += `Copy and paste the prompt below into your coding assistant to productionize this analysis:\n\n`;
        md += `\`\`\`markdown\n`;
        md += `I have completed exploratory data analysis on \`${datasetName}\` using Dataviz-Agent. `;
        md += `The active dataset has ${rowCount.toLocaleString()} rows and ${schema.length} columns. `;
        md += `Using the attached report and dataset:\n`;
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
