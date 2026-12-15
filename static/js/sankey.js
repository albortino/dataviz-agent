/**
 * Sankey Manager Module
 * Handles SankeyMatic DSL parsing, tabular CSV-to-flow transformation,
 * D3 interactive graph layout, node dragging, dynamic colors, annotations, and exports.
 */

import { aggregateValues, detectType, aggregateFlows } from './data-transform.js';
import { formatSankeySyntax } from './spec-formatter.js';
import { exportSvg, extractStandaloneSvg, bindSidebarToggle, populateColumnSelects, CHART_CATEGORICAL } from './studio-utils.js';

export { CHART_CATEGORICAL };
export const CHART_SINGLE = '#0072B2';
export const CHART_HIGHLIGHT = '#D55E00';

export const PALETTES = {
    accessible: CHART_CATEGORICAL,
    category10: d3.schemeCategory10,
    tableau10: d3.schemeTableau10,
    set2: d3.schemeSet2,
    dark2: d3.schemeDark2,
    warm: ['#f97316', '#ef4444', '#eab308', '#f43f5e', '#d97706', '#fb923c'],
    cool: ['#0ea5e9', '#3b82f6', '#6366f1', '#8b5cf6', '#14b8a6', '#06b6d4']
};

export class SankeyManager {
    constructor(options = {}) {
        this.getData = options.getData || (() => []);
        this.customNodeColors = {};
        this.annotations = [];
        this.selectedNode = null;
        this.graphData = { nodes: [], links: [] };

        // DOM Elements
        this.sidebar = document.getElementById('sankey-sidebar');
        this.collapseBtn = document.getElementById('sankey-collapse-btn');
        this.formatBtn = document.getElementById('sankey-format-btn');
        this.textEditor = document.getElementById('sankey-text-editor');
        this.sourceCol = document.getElementById('sankey-source-col');
        this.targetCol = document.getElementById('sankey-target-col');
        this.valCol = document.getElementById('sankey-value-col');
        this.aggFunc = document.getElementById('sankey-agg-func');
        this.disambiguateNodes = document.getElementById('sankey-disambiguate-nodes');
        this.palette = document.getElementById('sankey-palette');
        this.nodeAlign = document.getElementById('sankey-node-align');
        this.selectedColor = document.getElementById('sankey-selected-color');
        this.selectedNodeName = document.getElementById('sankey-selected-node-name');
        this.autoFitCheckbox = document.getElementById('sankey-autofit');
        this.customWidthInput = document.getElementById('sankey-custom-width');
        this.customHeightInput = document.getElementById('sankey-custom-height');
        this.addTextBtn = document.getElementById('sankey-add-text-btn');
        this.pinCanvasBtn = document.getElementById('sankey-pin-canvas-btn');
        this.exportPngBtn = document.getElementById('sankey-export-png-btn');
        this.exportSvgBtn = document.getElementById('sankey-export-svg-btn');
        this.controlsSidebar = document.getElementById('sankey-controls-sidebar');
        this.controlsCollapseBtn = document.getElementById('sankey-controls-collapse-btn');
        this.svg = d3.select('#sankey-svg');
        this.resizeTimeout = null;
        this.getDatasetName = options.getDatasetName || null;
    }

    init() {
        this.leftSidebarToggle = bindSidebarToggle({
            sidebar: this.sidebar,
            collapseBtn: this.collapseBtn,
            storageKey: 'sankey_sidebar_collapsed'
        });
        this.controlsSidebarToggle = bindSidebarToggle({
            sidebar: this.controlsSidebar,
            collapseBtn: this.controlsCollapseBtn,
            storageKey: 'sankey_controls_collapsed'
        });
        if (window.innerWidth < 900) {
            this.setControlsCollapsed(true);
        }
        this.bindEvents();
    }

    initCollapseState() {
        if (window.innerWidth < 900) {
            this.setControlsCollapsed(true);
        }
    }

    setControlsCollapsed(collapsed) {
        this.controlsSidebarToggle?.setCollapsed(collapsed);
        setTimeout(() => this.renderChart(), 230);
    }

    teardown() {
        if (this.svg) {
            this.svg.selectAll('*').remove();
        }
        this.graphData = null;
        this.selectedNode = null;
    }

    reset() {
        this.teardown();
        this.customNodeColors = {};
        this.annotations = [];
        this.selectedNode = null;
        if (this.selectedNodeName) this.selectedNodeName.textContent = '(Select node)';
        if (this.textEditor) this.textEditor.value = '';
        if (this.sourceCol) this.sourceCol.value = '';
        if (this.targetCol) this.targetCol.value = '';
        if (this.valCol) this.valCol.value = '';
    }

    setSidebarCollapsed(collapsed) {
        this.leftSidebarToggle?.setCollapsed(collapsed);
        setTimeout(() => this.renderChart(), 230);
    }

    parseSankeyMaticText(text) {
        const lines = text.split('\n');
        const flowRegex = /^\s*(.+?)\s*\[\s*([\d\.,]+)\s*\]\s*(.+?)(?:\s*(#[0-9a-fA-F]{3,6}))?\s*$/;
        const nodeColorRegex = /^\s*:(.+?)\s+(#[0-9a-fA-F]{3,6})\s*$/;

        const nodesMap = new Map();
        const links = [];
        const colors = { ...this.customNodeColors };

        lines.forEach(line => {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('//')) return;

            const nodeColorMatch = trimmed.match(nodeColorRegex);
            if (nodeColorMatch) {
                const nodeName = nodeColorMatch[1].trim();
                const colorVal = nodeColorMatch[2].trim();
                colors[nodeName] = colorVal;
                return;
            }

            const match = trimmed.match(flowRegex);
            if (match) {
                const source = match[1].trim();
                let valStr = match[2].trim().replace(/,/g, '');
                const value = parseFloat(valStr) || 1;
                const target = match[3].trim();
                const linkColor = match[4] ? match[4].trim() : null;

                if (!nodesMap.has(source)) nodesMap.set(source, { name: source, id: source });
                if (!nodesMap.has(target)) nodesMap.set(target, { name: target, id: target });

                links.push({
                    source,
                    target,
                    value,
                    color: linkColor
                });
            }
        });

        const MAX_PARSED_LINKS = 100;
        let finalLinks = links;
        let finalNodes = Array.from(nodesMap.values());

        if (links.length > MAX_PARSED_LINKS) {
            links.sort((a, b) => b.value - a.value);
            finalLinks = links.slice(0, MAX_PARSED_LINKS);
            const activeNodeNames = new Set();
            finalLinks.forEach(l => {
                activeNodeNames.add(l.source);
                activeNodeNames.add(l.target);
            });
            finalNodes = finalNodes.filter(n => activeNodeNames.has(n.name));
        }

        return {
            nodes: finalNodes,
            links: finalLinks,
            colors
        };
    }

    async generateFromCSV() {
        const currentData = this.getData();
        if (!currentData || currentData.length === 0) return '';
        const srcCol = this.sourceCol?.value;
        const tgtCol = this.targetCol?.value;
        const valCol = this.valCol?.value;
        const aggFunc = this.aggFunc ? this.aggFunc.value : 'sum';
        const disambiguate = this.disambiguateNodes ? this.disambiguateNodes.checked : true;

        if (!srcCol || !tgtCol || srcCol === tgtCol) {
            return `// SankeyMatic Flow Example\nRevenue [120] Operating Expenses\nRevenue [80] Profit\nOperating Expenses [50] Salaries\nOperating Expenses [40] Marketing\nOperating Expenses [30] R&D\nProfit [20] Taxes\nProfit [60] Net Income\n:Revenue #2563eb\n:Profit #16a34a`;
        }

        // Fast Path: Zero-copy DuckDB-Wasm columnar aggregation in WebWorker
        if (window.duckdbEngine && window.duckdbEngine.isReady()) {
            try {
                const res = await window.duckdbEngine.aggregateSankeyFlows(srcCol, tgtCol, valCol, aggFunc, 50);
                if (res && res.topFlows && res.topFlows.length > 0) {
                    let text = `// Generated from ${srcCol} -> ${tgtCol} (${aggFunc.toUpperCase()} ${valCol || 'rows'}) [DuckDB-Wasm]\n`;
                    if (res.remainingSum > 0) {
                        text += `// Note: Displaying top 50 of ${res.totalFlows} flows for performance and readability\n`;
                    }
                    res.topFlows.forEach(item => {
                        let s = item.source;
                        let t = item.target;
                        if (disambiguate) {
                            s = `${s} (${srcCol})`;
                            t = `${t} (${tgtCol})`;
                        }
                        text += `${s} [${Math.round(item.value * 100) / 100}] ${t}\n`;
                    });
                    if (res.remainingSum > 0) {
                        const otherSource = disambiguate ? `Other (${srcCol})` : 'Other';
                        const otherTarget = disambiguate ? `Other (${tgtCol})` : 'Other';
                        text += `${otherSource} [${Math.round(res.remainingSum * 100) / 100}] ${otherTarget}\n`;
                    }
                    return text;
                }
            } catch (err) {
                console.warn('[DuckDB] Failed to aggregate flows, using in-memory JS:', err);
            }
        }

        const flowList = aggregateFlows(currentData, {
            sourceCol: srcCol,
            targetCol: tgtCol,
            valCol,
            aggFunc,
            disambiguate
        });

        const MAX_FLOWS = 50;
        const topFlows = flowList.slice(0, MAX_FLOWS);
        const remainingFlows = flowList.slice(MAX_FLOWS);

        let text = `// Generated from ${srcCol} -> ${tgtCol} (${aggFunc.toUpperCase()} ${valCol || 'rows'})\n`;
        if (remainingFlows.length > 0) {
            text += `// Note: Displaying top ${MAX_FLOWS} of ${flowList.length} flows for performance and readability\n`;
        }

        topFlows.forEach(item => {
            text += `${item.source} [${item.value}] ${item.target}\n`;
        });

        if (remainingFlows.length > 0) {
            const otherVal = Math.round(remainingFlows.reduce((sum, item) => sum + item.value, 0) * 100) / 100;
            if (otherVal > 0) {
                const otherSource = disambiguate ? `Other (${srcCol})` : 'Other';
                const otherTarget = disambiguate ? `Other (${tgtCol})` : 'Other';
                text += `${otherSource} [${otherVal}] ${otherTarget}\n`;
            }
        }

        return text;
    }

    updateColumnOptions() {
        const currentData = this.getData();
        if (!currentData || currentData.length === 0) return;
        const columns = Object.keys(currentData[0]);

        const numCol = columns.find(c => detectType(currentData[0][c]) === 'Number');
        populateColumnSelects([
            { select: this.sourceCol, defaultIndex: 0 },
            { select: this.targetCol, defaultIndex: 1 },
            { select: this.valCol, includeNone: true, noneText: 'Row Count (1 per row)', defaultVal: numCol || '' }
        ], columns);
    }

    async renderChart() {
        if (!window.d3 || !d3.sankey) return;

        let text = this.textEditor ? this.textEditor.value.trim() : '';
        if (!text) {
            text = await this.generateFromCSV();
            if (this.textEditor) this.textEditor.value = text;
        }

        const parsed = this.parseSankeyMaticText(text);
        if (!parsed.nodes.length || !parsed.links.length) {
            this.svg.selectAll('*').remove();
            this.svg.append('text')
                .attr('x', '50%')
                .attr('y', '50%')
                .attr('text-anchor', 'middle')
                .attr('fill', '#94a3b8')
                .text('No valid Sankey flow. Upload CSV or enter "Source [Value] Target" syntax in editor.');
            return;
        }

        let width = Math.max(this.canvasWrapper ? this.canvasWrapper.clientWidth : 600, 600);
        let height = Math.min(Math.max(this.canvasWrapper ? this.canvasWrapper.clientHeight : 450, 450), 700);

        const isAutoFit = this.autoFitCheckbox ? this.autoFitCheckbox.checked : false;
        if (!isAutoFit) {
            const customW = parseInt(this.customWidthInput?.value, 10);
            const customH = parseInt(this.customHeightInput?.value, 10);
            if (customW && customW >= 100) width = customW;
            if (customH && customH >= 100) height = customH;
        } else {
            if (this.customWidthInput && (!this.customWidthInput.value || document.activeElement !== this.customWidthInput)) {
                this.customWidthInput.value = Math.round(width);
            }
            if (this.customHeightInput && (!this.customHeightInput.value || document.activeElement !== this.customHeightInput)) {
                this.customHeightInput.value = Math.round(height);
            }
        }

        const margin = { top: 25, right: 120, bottom: 25, left: 120 };

        this.svg.selectAll('*').remove();
        this.svg.attr('viewBox', `0 0 ${width} ${height}`);
        this.svg.attr('width', isAutoFit ? '100%' : width);
        this.svg.attr('height', isAutoFit ? '100%' : height);
        this.svg.style('width', isAutoFit ? '100%' : `${width}px`);
        this.svg.style('height', isAutoFit ? '100%' : `${height}px`);
        this.svg.style('max-width', isAutoFit ? '100%' : 'none');
        this.svg.style('max-height', isAutoFit ? '100%' : 'none');

        const alignMap = {
            justify: d3.sankeyJustify,
            left: d3.sankeyLeft,
            right: d3.sankeyRight,
            center: d3.sankeyCenter
        };
        const alignFunc = alignMap[this.nodeAlign?.value] || d3.sankeyJustify;

        const nodesData = parsed.nodes.map(d => ({ ...d }));
        const linksData = parsed.links.map(d => ({ ...d }));

        const sankeyGen = d3.sankey()
            .nodeId(d => d.name)
            .nodeAlign(alignFunc)
            .nodeWidth(20)
            .nodePadding(18)
            .extent([[margin.left, margin.top], [width - margin.right, height - margin.bottom]]);

        let graph;
        try {
            graph = sankeyGen({
                nodes: nodesData,
                links: linksData
            });
        } catch (err) {
            console.warn("Sankey layout error:", err);
            this.svg.append('text')
                .attr('x', '50%')
                .attr('y', '50%')
                .attr('text-anchor', 'middle')
                .attr('fill', '#ef4444')
                .text('Layout Error: Sankey diagram cannot contain circular loops.');
            return;
        }

        this.graphData = graph;

        const paletteName = this.palette?.value || 'accessible';
        const colorScheme = PALETTES[paletteName] || CHART_CATEGORICAL;
        const colorScale = d3.scaleOrdinal(colorScheme);

        const getNodeColor = (d) => {
            if (parsed.colors[d.name]) return parsed.colors[d.name];
            if (this.customNodeColors[d.name]) return this.customNodeColors[d.name];
            return colorScale(d.name);
        };

        const g = this.svg.append('g');

        // Draw Links
        const link = g.append('g')
            .attr('class', 'links')
            .selectAll('.sankey-link')
            .data(graph.links)
            .enter().append('path')
            .attr('class', 'sankey-link')
            .attr('d', d3.sankeyLinkHorizontal())
            .attr('stroke', d => d.color || getNodeColor(d.source))
            .attr('stroke-width', d => Math.max(1, d.width))
            .style('stroke-opacity', 0.28);

        link.append('title')
            .text(d => `${d.source.name} → ${d.target.name}\n${d.value.toLocaleString('en-US')}`);

        // Draw Nodes
        const self = this;
        const node = g.append('g')
            .attr('class', 'nodes')
            .selectAll('.sankey-node')
            .data(graph.nodes)
            .enter().append('g')
            .attr('class', d => `sankey-node${self.selectedNode && self.selectedNode.name === d.name ? ' selected' : ''}`)
            .attr('transform', d => `translate(${d.x0},${d.y0})`);

        const selectNode = (d, nodeGroupEl) => {
            self.selectedNode = d;
            if (self.selectedColor) {
                const c = getNodeColor(d);
                self.selectedColor.value = /^#[0-9a-fA-F]{3}$/.test(c)
                    ? `#${c[1]}${c[1]}${c[2]}${c[2]}${c[3]}${c[3]}`
                    : c;
            }
            if (self.selectedNodeName) self.selectedNodeName.textContent = `(${d.name})`;
            node.classed('selected', false);
            d3.select(nodeGroupEl).classed('selected', true);
        };

        let raisedOnDrag = false;
        const dragBehavior = d3.drag()
            .clickDistance(4)
            .subject((event, d) => ({ x: d.x0, y: d.y0 }))
            .on('start', function () {
                // Defer DOM reparenting until actual drag movement so click events are not cancelled
                raisedOnDrag = false;
            })
            .on('drag', function (event, d) {
                if (!raisedOnDrag) {
                    this.parentNode.appendChild(this);
                    raisedOnDrag = true;
                }
                const nodeH = d.y1 - d.y0;
                const nodeW = d.x1 - d.x0;
                d.x0 = Math.max(margin.left, Math.min(width - margin.right - nodeW, event.x));
                d.x1 = d.x0 + nodeW;
                d.y0 = Math.max(margin.top, Math.min(height - margin.bottom - nodeH, event.y));
                d.y1 = d.y0 + nodeH;

                const nodeEl = d3.select(this);
                nodeEl.attr('transform', `translate(${d.x0},${d.y0})`);
                nodeEl.select('text')
                    .attr('x', d.x0 < width / 2 ? nodeW + 6 : -6)
                    .attr('text-anchor', d.x0 < width / 2 ? 'start' : 'end');
                sankeyGen.update(graph);
                link.attr('d', d3.sankeyLinkHorizontal());
            });

        node.call(dragBehavior)
            .on('click', function (event, d) {
                event.stopPropagation();
                selectNode(d, this);
            });

        const rect = node.append('rect')
            .attr('height', d => Math.max(1, d.y1 - d.y0))
            .attr('width', d => d.x1 - d.x0)
            .attr('fill', d => getNodeColor(d))
            .attr('stroke', 'rgba(15,23,42,0.12)')
            .attr('stroke-width', 1)
            .attr('rx', 3)
            .attr('ry', 3);

        rect.append('title')
            .text(d => `${d.name}\n${d.value.toLocaleString('en-US')}`);

        node.append('text')
            .attr('x', d => d.x0 < width / 2 ? (d.x1 - d.x0) + 6 : -6)
            .attr('y', d => (d.y1 - d.y0) / 2)
            .attr('dy', '0.35em')
            .attr('text-anchor', d => d.x0 < width / 2 ? 'start' : 'end')
            .attr('font-family', 'Inter, system-ui, sans-serif')
            .attr('font-size', 11)
            .attr('fill', '#475569')
            .style('font-feature-settings', '"tnum" "lnum"')
            .text(d => `${d.name} (${Math.round(d.value * 100) / 100})`);

        // Annotations
        const annotationGroup = g.append('g').attr('class', 'annotations');
        this.renderAnnotations(annotationGroup);
    }

    renderAnnotations(group) {
        group.selectAll('.sankey-annotation').remove();
        const self = this;

        const annSel = group.selectAll('.sankey-annotation')
            .data(this.annotations)
            .enter().append('g')
            .attr('class', 'sankey-annotation')
            .attr('transform', d => `translate(${d.x},${d.y})`)
            .call(d3.drag()
                .on('drag', function (event, d) {
                    d.x = event.x;
                    d.y = event.y;
                    d3.select(this).attr('transform', `translate(${d.x},${d.y})`);
                })
            );

        annSel.each(function (d) {
            const gEl = d3.select(this);
            const boxWidth = Math.max(70, (d.text.length * 7.5) + 36);
            const boxHeight = 26;

            gEl.append('rect')
                .attr('class', 'sankey-annotation-box')
                .attr('x', -10)
                .attr('y', -15)
                .attr('width', boxWidth)
                .attr('height', boxHeight);

            gEl.append('text')
                .attr('class', 'annotation-text')
                .attr('x', 0)
                .attr('y', 2)
                .text(d.text)
                .attr('title', 'Double-click to edit text')
                .on('dblclick', function (event) {
                    event.stopPropagation();
                    const newText = prompt('Edit annotation text (or leave blank to delete):', d.text);
                    if (newText !== null) {
                        if (newText.trim() === '') {
                            self.annotations = self.annotations.filter(a => a.id !== d.id);
                        } else {
                            d.text = newText.trim();
                        }
                        self.renderChart();
                    }
                });

            const deleteBtn = gEl.append('g')
                .attr('class', 'delete-btn-group')
                .attr('transform', `translate(${boxWidth - 18}, -2)`)
                .attr('title', 'Delete text box')
                .on('click', function (event) {
                    event.stopPropagation();
                    self.annotations = self.annotations.filter(a => a.id !== d.id);
                    self.renderChart();
                });

            deleteBtn.append('circle')
                .attr('r', 7)
                .attr('fill', '#fee2e2')
                .attr('stroke', '#fca5a5')
                .attr('stroke-width', 0.8);

            deleteBtn.append('text')
                .attr('text-anchor', 'middle')
                .attr('dy', '0.35em')
                .attr('font-size', '9px')
                .attr('font-weight', 'bold')
                .attr('fill', '#ef4444')
                .text('×');
        });
    }

    bindEvents() {
        if (this.formatBtn) {
            this.formatBtn.addEventListener('click', () => {
                if (this.textEditor) {
                    this.textEditor.value = formatSankeySyntax(this.textEditor.value);
                    this.renderChart();
                }
            });
        }

        [this.sourceCol, this.targetCol, this.valCol, this.aggFunc, this.disambiguateNodes].forEach(el => {
            if (el) {
                el.addEventListener('change', async () => {
                    if (this.textEditor) this.textEditor.value = await this.generateFromCSV();
                    this.renderChart();
                });
            }
        });

        if (this.palette) this.palette.addEventListener('change', () => this.renderChart());
        if (this.nodeAlign) this.nodeAlign.addEventListener('change', () => this.renderChart());
        if (this.textEditor) this.textEditor.addEventListener('input', () => this.renderChart());

        if (this.autoFitCheckbox) {
            this.autoFitCheckbox.addEventListener('change', () => {
                this.renderChart();
            });
        }

        [this.customWidthInput, this.customHeightInput].forEach(el => {
            if (el) {
                el.addEventListener('focus', () => {
                    if (this.autoFitCheckbox && this.autoFitCheckbox.checked) {
                        this.autoFitCheckbox.checked = false;
                    }
                });
                el.addEventListener('input', () => {
                    if (this.autoFitCheckbox && this.autoFitCheckbox.checked) {
                        this.autoFitCheckbox.checked = false;
                    }
                    clearTimeout(this.resizeTimeout);
                    this.resizeTimeout = setTimeout(() => this.renderChart(), 150);
                });
                el.addEventListener('change', () => {
                    if (this.autoFitCheckbox && this.autoFitCheckbox.checked) {
                        this.autoFitCheckbox.checked = false;
                    }
                    this.renderChart();
                });
            }
        });

        if (this.selectedColor) {
            this.selectedColor.addEventListener('input', (e) => {
                if (!this.selectedNode) return;
                const nodeName = this.selectedNode.name;
                const color = e.target.value;
                this.customNodeColors[nodeName] = color;

                if (this.textEditor) {
                    const escapedName = nodeName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                    const nodeLineRegex = new RegExp(`^\\s*:${escapedName}\\s+.*$`, 'm');
                    let text = this.textEditor.value;
                    if (nodeLineRegex.test(text)) {
                        text = text.replace(nodeLineRegex, `:${nodeName} ${color}`);
                    } else {
                        text += (text && !text.endsWith('\n') ? '\n' : '') + `:${nodeName} ${color}`;
                    }
                    this.textEditor.value = text;
                }

                // Update SVG colors in-place so dragged node positions are preserved
                this.svg.selectAll('.sankey-node')
                    .filter(d => d.name === nodeName)
                    .select('rect')
                    .attr('fill', color);
                this.svg.selectAll('.sankey-link')
                    .filter(d => d.source?.name === nodeName && !d.color)
                    .attr('stroke', color);
            });
        }

        if (this.addTextBtn) {
            this.addTextBtn.addEventListener('click', () => {
                const text = prompt('Enter annotation text to place on chart:');
                if (text) {
                    this.annotations.push({
                        id: Date.now(),
                        text,
                        x: 150 + Math.random() * 200,
                        y: 100 + Math.random() * 150
                    });
                    this.renderChart();
                }
            });
        }

        if (this.exportPngBtn) {
            this.exportPngBtn.addEventListener('click', () => {
                exportSvg(document.getElementById('sankey-svg'), 'png', 'sankey-chart');
            });
        }

        if (this.exportSvgBtn) {
            this.exportSvgBtn.addEventListener('click', () => {
                exportSvg(document.getElementById('sankey-svg'), 'svg', 'sankey-chart');
            });
        }

        if (this.pinCanvasBtn) {
            this.pinCanvasBtn.addEventListener('click', () => {
                const svgEl = document.getElementById('sankey-svg');
                const svgString = svgEl ? extractStandaloneSvg(svgEl) : '';
                const currentDatasetName = (typeof this.getDatasetName === 'function' ? this.getDatasetName() : null) || window.currentDatasetName || 'dataset.csv';

                window.dispatchEvent(new CustomEvent('dataviz:pin-card', {
                    detail: {
                        type: 'sankey',
                        title: 'Sankey Flow Diagram',
                        payload: { svgString, state: this.exportState() },
                        source: { origin: 'sankey', datasetName: currentDatasetName, timestamp: Date.now() }
                    }
                }));
            });
        }
    }

    exportState() {
        return {
            text: (this.textEditor && this.textEditor.value) || '',
            sourceCol: (this.sourceCol && this.sourceCol.value) || '',
            targetCol: (this.targetCol && this.targetCol.value) || '',
            valCol: (this.valCol && this.valCol.value) || '',
            aggFunc: (this.aggFunc && this.aggFunc.value) || 'sum',
            disambiguateNodes: !!(this.disambiguateNodes && this.disambiguateNodes.checked),
            palette: (this.palette && this.palette.value) || 'accessible',
            nodeAlign: (this.nodeAlign && this.nodeAlign.value) || 'justify',
            autoFit: !!(this.autoFitCheckbox && this.autoFitCheckbox.checked),
            customWidth: (this.customWidthInput && this.customWidthInput.value) || '',
            customHeight: (this.customHeightInput && this.customHeightInput.value) || '',
            customNodeColors: { ...this.customNodeColors },
            annotations: Array.isArray(this.annotations) ? [...this.annotations] : []
        };
    }

    importState(state) {
        if (!state) return;
        this.updateColumnOptions();
        if (state.sourceCol && this.sourceCol) this.sourceCol.value = state.sourceCol;
        if (state.targetCol && this.targetCol) this.targetCol.value = state.targetCol;
        if (state.valCol && this.valCol) this.valCol.value = state.valCol;
        if (state.aggFunc && this.aggFunc) this.aggFunc.value = state.aggFunc;
        if (this.disambiguateNodes && state.disambiguateNodes !== undefined) {
            this.disambiguateNodes.checked = !!state.disambiguateNodes;
        }
        if (state.palette && this.palette) this.palette.value = state.palette;
        // Migrate legacy rainbow defaults to accessible palette once
        if (this.palette && ['category10', 'tableau10'].includes(this.palette.value)) {
            this.palette.value = 'accessible';
        }
        if (state.nodeAlign && this.nodeAlign) this.nodeAlign.value = state.nodeAlign;
        if (this.autoFitCheckbox && state.autoFit !== undefined) {
            this.autoFitCheckbox.checked = !!state.autoFit;
        }
        if (state.customWidth && this.customWidthInput) this.customWidthInput.value = state.customWidth;
        if (state.customHeight && this.customHeightInput) this.customHeightInput.value = state.customHeight;
        if (state.customNodeColors) this.customNodeColors = { ...state.customNodeColors };
        if (Array.isArray(state.annotations)) this.annotations = [...state.annotations];
        if (state.text !== undefined && this.textEditor) {
            this.textEditor.value = state.text;
        }
        this.renderChart();
    }
}
