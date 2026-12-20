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
        this._annotationSeq = 1;
        this.selectedNode = null;
        this.graphData = { nodes: [], links: [] };

        // DOM Elements
        this.canvasWrapper = document.getElementById('sankey-canvas-wrapper');
        this.sidebar = document.getElementById('sankey-sidebar');
        this.collapseBtn = document.getElementById('sankey-collapse-btn');
        this.formatBtn = document.getElementById('sankey-format-btn');
        this.textEditor = document.getElementById('sankey-text-editor');
        this.sourceCol = document.getElementById('sankey-source-col');
        this.targetCol = document.getElementById('sankey-target-col');
        this.valCol = document.getElementById('sankey-value-col');
        this.aggFunc = document.getElementById('sankey-agg-func');
        this.disambiguateNodes = document.getElementById('sankey-disambiguate-nodes');
        this.topNSelect = document.getElementById('sankey-top-n');
        this.nullHandlingSelect = document.getElementById('sankey-null-handling');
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
        this._inputDebounceTimer = null;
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
        clearTimeout(this.resizeTimeout);
        clearTimeout(this._inputDebounceTimer);
        this.resizeTimeout = null;
        this._inputDebounceTimer = null;
        if (this.svg) {
            this.svg.selectAll('*').remove();
        }
        this.graphData = { nodes: [], links: [] };
        this.selectedNode = null;
    }

    reset() {
        this.teardown();
        this.customNodeColors = {};
        this.annotations = [];
        this._annotationSeq = 1;
        this.selectedNode = null;
        this.graphData = { nodes: [], links: [] };
        if (this.selectedNodeName) this.selectedNodeName.textContent = '(Select node)';
        if (this.selectedColor) this.selectedColor.value = '#0072b2';
        if (this.disambiguateNodes) this.disambiguateNodes.checked = true;
        if (this.topNSelect) this.topNSelect.value = '50';
        if (this.nullHandlingSelect) this.nullHandlingSelect.value = 'hide';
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
        let skippedInvalidCount = 0;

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
                const valStr = match[2].trim().replace(/,/g, '');
                const value = parseFloat(valStr);
                const target = match[3].trim();
                const linkColor = match[4] ? match[4].trim() : null;

                if (!Number.isFinite(value) || value <= 0 || source === target) {
                    skippedInvalidCount++;
                    return;
                }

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

        const MAX_PARSED_LINKS = 300;
        let finalLinks = links;
        let finalNodes = Array.from(nodesMap.values());
        let truncatedCount = 0;

        if (links.length > MAX_PARSED_LINKS) {
            truncatedCount = links.length - MAX_PARSED_LINKS;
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
            colors,
            truncatedCount,
            skippedInvalidCount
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
        const topNValue = this.topNSelect?.value || '50';
        const isAllFlows = topNValue === 'all';
        const maxFlows = isAllFlows ? 250 : (parseInt(topNValue, 10) || 50);
        const nullHandling = this.nullHandlingSelect?.value || 'hide';
        const capLabel = isAllFlows ? `first ${maxFlows} (safe cap)` : `top ${maxFlows}`;

        if (!srcCol || !tgtCol || srcCol === tgtCol) {
            return `// SankeyMatic Flow Example\nRevenue [120] Operating Expenses\nRevenue [80] Profit\nOperating Expenses [50] Salaries\nOperating Expenses [40] Marketing\nOperating Expenses [30] R&D\nProfit [20] Taxes\nProfit [60] Net Income\n:Revenue #2563eb\n:Profit #16a34a`;
        }

        const sanitizeLabel = (val) => String(val ?? '')
            .replace(/[\r\n]+/g, ' ')
            .replace(/\[/g, '(')
            .replace(/\]/g, ')')
            .trim()
            .replace(/^:/, '_');
        const roundFlow = (v) => Math.round(v * 10000) / 10000;

        // Fast Path: Zero-copy DuckDB-Wasm columnar aggregation in WebWorker (default hide mode only)
        if (nullHandling === 'hide' && window.duckdbEngine && window.duckdbEngine.isReady()) {
            try {
                const res = await window.duckdbEngine.aggregateSankeyFlows(srcCol, tgtCol, valCol, aggFunc, maxFlows);
                if (res && res.topFlows && res.topFlows.length > 0) {
                    let text = `// Generated from ${srcCol} -> ${tgtCol} (${aggFunc.toUpperCase()} ${valCol || 'rows'}) [DuckDB-Wasm]\n`;
                    if (res.remainingSum > 0) {
                        text += `// Note: Displaying ${capLabel} of ${res.totalFlows} flows for performance and readability\n`;
                    }
                    res.topFlows.forEach(item => {
                        const rounded = roundFlow(item.value);
                        if (!Number.isFinite(rounded) || rounded <= 0) return;
                        let s = sanitizeLabel(item.source);
                        let t = sanitizeLabel(item.target);
                        if (disambiguate) {
                            s = `${s} (${srcCol})`;
                            t = `${t} (${tgtCol})`;
                        } else if (s === t) {
                            t = `${t} (target)`;
                        }
                        text += `${s} [${rounded}] ${t}\n`;
                    });
                    const remRounded = roundFlow(res.remainingSum || 0);
                    if (remRounded > 0) {
                        const otherSource = disambiguate ? `Other (${srcCol})` : 'Other';
                        const otherTarget = disambiguate ? `Other (${tgtCol})` : 'Other (target)';
                        text += `${otherSource} [${remRounded}] ${otherTarget}\n`;
                    }
                    return text;
                }
            } catch (err) {
                console.warn('[DuckDB] Failed to aggregate flows, using in-memory JS:', err);
            }
        }

        // Normalize empty source/target/value before JS aggregation (aggregateFlows drops empty strings and defaults NaN to 1)
        const preparedData = [];
        const isEmpty = (v) => v === null || v === undefined || String(v).trim() === '';
        for (const row of currentData) {
            const rawS = row[srcCol];
            const rawT = row[tgtCol];
            const rawV = valCol ? row[valCol] : undefined;
            const emptyS = isEmpty(rawS);
            const emptyT = isEmpty(rawT);
            if (nullHandling === 'hide') {
                if (emptyS || emptyT || (valCol && (isEmpty(rawV) || Number.isNaN(parseFloat(rawV))))) continue;
                preparedData.push(row);
            } else if (nullHandling === 'label') {
                if (emptyS || emptyT) {
                    preparedData.push({
                        ...row,
                        [srcCol]: emptyS ? '(Empty)' : rawS,
                        [tgtCol]: emptyT ? '(Empty)' : rawT
                    });
                } else {
                    preparedData.push(row);
                }
            } else if (nullHandling === 'zero') {
                if (emptyS || emptyT) continue;
                if (valCol && (isEmpty(rawV) || Number.isNaN(parseFloat(rawV)))) {
                    preparedData.push({ ...row, [valCol]: 0 });
                } else {
                    preparedData.push(row);
                }
            } else {
                preparedData.push(row);
            }
        }

        const flowList = aggregateFlows(preparedData, {
            sourceCol: srcCol,
            targetCol: tgtCol,
            valCol,
            aggFunc,
            disambiguate,
            limit: 0
        });

        const topFlows = flowList.slice(0, maxFlows);
        const remainingFlows = flowList.slice(maxFlows);

        let text = `// Generated from ${srcCol} -> ${tgtCol} (${aggFunc.toUpperCase()} ${valCol || 'rows'})\n`;
        if (remainingFlows.length > 0) {
            text += `// Note: Displaying ${capLabel} of ${flowList.length} flows for performance and readability\n`;
        }

        topFlows.forEach(item => {
            const rounded = roundFlow(item.value);
            if (!Number.isFinite(rounded) || rounded <= 0) return;
            const s = sanitizeLabel(item.source);
            let t = sanitizeLabel(item.target);
            if (s === t) t = `${t} (target)`;
            text += `${s} [${rounded}] ${t}\n`;
        });

        if (remainingFlows.length > 0) {
            const otherVal = roundFlow(remainingFlows.reduce((sum, item) => sum + item.value, 0));
            if (otherVal > 0) {
                const otherSource = disambiguate ? `Other (${srcCol})` : 'Other';
                const otherTarget = disambiguate ? `Other (${tgtCol})` : 'Other (target)';
                text += `${otherSource} [${otherVal}] ${otherTarget}\n`;
            }
        }

        return text;
    }

    updateColumnOptions() {
        const currentData = this.getData() || [];
        const hasData = currentData.length > 0;
        const columns = hasData ? Object.keys(currentData[0] || {}) : [];

        const sampleSize = Math.min(50, currentData.length);
        const numCol = hasData ? columns.find(c => {
            let sawNonEmpty = false;
            for (let i = 0; i < sampleSize; i++) {
                const v = currentData[i]?.[c];
                if (v === null || v === undefined || v === '') continue;
                sawNonEmpty = true;
                if (detectType(v) !== 'Number') return false;
            }
            return sawNonEmpty;
        }) : '';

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
        let height = Math.max(this.canvasWrapper ? this.canvasWrapper.clientHeight : 480, 480);

        const isAutoFit = this.autoFitCheckbox ? this.autoFitCheckbox.checked : false;
        if (!isAutoFit) {
            const customW = parseInt(this.customWidthInput?.value, 10);
            const customH = parseInt(this.customHeightInput?.value, 10);
            if (customW && customW >= 100) width = Math.max(260, customW);
            if (customH && customH >= 100) height = customH;
        } else {
            if (this.customWidthInput && (!this.customWidthInput.value || document.activeElement !== this.customWidthInput)) {
                this.customWidthInput.value = Math.round(width);
            }
            if (this.customHeightInput && (!this.customHeightInput.value || document.activeElement !== this.customHeightInput)) {
                this.customHeightInput.value = Math.round(height);
            }
        }

        const horizMargin = width < 360 ? Math.max(24, Math.floor(width * 0.18)) : 120;
        const margin = { top: 25, right: horizMargin, bottom: 25, left: horizMargin };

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
            this.graphData = { nodes: [], links: [] };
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
            })
            .on('mouseenter', function (_event, d) {
                const connectedNodes = new Set([d.name]);
                link.each(l => {
                    if (l.source.name === d.name || l.target.name === d.name) {
                        connectedNodes.add(l.source.name);
                        connectedNodes.add(l.target.name);
                    }
                });
                link.style('stroke-opacity', l => (l.source.name === d.name || l.target.name === d.name) ? 0.55 : 0.08);
                node.style('opacity', n => connectedNodes.has(n.name) ? 1 : 0.35);
            })
            .on('mouseleave', function () {
                link.style('stroke-opacity', 0.28);
                node.style('opacity', 1);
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

        // Non-blocking canvas notice if flows were truncated or invalid
        const notices = [];
        if (parsed.truncatedCount > 0) {
            notices.push(`Showing top 100 flows (${parsed.truncatedCount} truncated)`);
        }
        if (parsed.skippedInvalidCount > 0) {
            notices.push(`${parsed.skippedInvalidCount} zero/negative/self-loop flow${parsed.skippedInvalidCount > 1 ? 's' : ''} skipped`);
        }
        if (notices.length > 0) {
            this.svg.append('text')
                .attr('class', 'sankey-status-notice')
                .attr('x', width - 12)
                .attr('y', height - 8)
                .attr('text-anchor', 'end')
                .attr('font-family', 'Inter, system-ui, sans-serif')
                .attr('font-size', 10)
                .attr('fill', '#b45309')
                .text(notices.join(' · '));
        }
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

            const bgRect = gEl.append('rect')
                .attr('class', 'sankey-annotation-box')
                .attr('x', -10)
                .attr('y', -15);

            const textEl = gEl.append('text')
                .attr('class', 'annotation-text')
                .attr('x', 0)
                .attr('y', 2)
                .text(d.text)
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
            textEl.append('title').text('Double-click to edit text');

            let bboxWidth = Math.max(40, d.text.length * 7.5);
            let bboxHeight = 16;
            try {
                const bbox = textEl.node().getBBox();
                if (bbox && bbox.width > 0) {
                    bboxWidth = bbox.width;
                    bboxHeight = bbox.height;
                }
            } catch (_) {
                // Fallback when SVG is detached or hidden
            }

            const boxWidth = Math.max(70, bboxWidth + 36);
            const boxHeight = Math.max(26, bboxHeight + 10);
            bgRect.attr('width', boxWidth).attr('height', boxHeight);

            const deleteBtn = gEl.append('g')
                .attr('class', 'delete-btn-group')
                .attr('transform', `translate(${boxWidth - 18}, -2)`)
                .on('click', function (event) {
                    event.stopPropagation();
                    self.annotations = self.annotations.filter(a => a.id !== d.id);
                    self.renderChart();
                });
            deleteBtn.append('title').text('Delete text box');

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

        [this.sourceCol, this.targetCol, this.valCol, this.aggFunc, this.disambiguateNodes, this.topNSelect, this.nullHandlingSelect].forEach(el => {
            if (el) {
                el.addEventListener('change', async () => {
                    if (this.textEditor) this.textEditor.value = await this.generateFromCSV();
                    this.renderChart();
                });
            }
        });

        if (this.palette) this.palette.addEventListener('change', () => this.renderChart());
        if (this.nodeAlign) this.nodeAlign.addEventListener('change', () => this.renderChart());
        if (this.textEditor) {
            this.textEditor.addEventListener('input', () => {
                clearTimeout(this._inputDebounceTimer);
                this._inputDebounceTimer = setTimeout(() => this.renderChart(), 150);
            });
        }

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
                        id: this._annotationSeq++,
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
            topN: (this.topNSelect && this.topNSelect.value) || '50',
            nullHandling: (this.nullHandlingSelect && this.nullHandlingSelect.value) || 'hide',
            palette: (this.palette && this.palette.value) || 'accessible',
            nodeAlign: (this.nodeAlign && this.nodeAlign.value) || 'justify',
            autoFit: !!(this.autoFitCheckbox && this.autoFitCheckbox.checked),
            customWidth: (this.customWidthInput && this.customWidthInput.value) || '',
            customHeight: (this.customHeightInput && this.customHeightInput.value) || '',
            customNodeColors: { ...this.customNodeColors },
            annotations: Array.isArray(this.annotations) ? this.annotations.map(a => ({ ...a })) : []
        };
    }

    importState(state) {
        if (!state) return;
        this.updateColumnOptions();
        if (this.sourceCol && state.sourceCol !== undefined) this.sourceCol.value = state.sourceCol;
        if (this.targetCol && state.targetCol !== undefined) this.targetCol.value = state.targetCol;
        if (this.valCol && state.valCol !== undefined) this.valCol.value = state.valCol;
        if (state.aggFunc && this.aggFunc) this.aggFunc.value = state.aggFunc;
        if (this.disambiguateNodes && state.disambiguateNodes !== undefined) {
            this.disambiguateNodes.checked = !!state.disambiguateNodes;
        }
        if (state.topN && this.topNSelect) this.topNSelect.value = state.topN;
        if (state.nullHandling && this.nullHandlingSelect) this.nullHandlingSelect.value = state.nullHandling;
        if (state.palette && this.palette) this.palette.value = state.palette;
        if (state.nodeAlign && this.nodeAlign) this.nodeAlign.value = state.nodeAlign;
        if (this.autoFitCheckbox && state.autoFit !== undefined) {
            this.autoFitCheckbox.checked = !!state.autoFit;
        }
        if (this.customWidthInput && state.customWidth !== undefined) this.customWidthInput.value = state.customWidth;
        if (this.customHeightInput && state.customHeight !== undefined) this.customHeightInput.value = state.customHeight;
        this.customNodeColors = state.customNodeColors ? { ...state.customNodeColors } : {};
        if (Array.isArray(state.annotations)) {
            this.annotations = state.annotations.map(a => ({ ...a }));
            const maxId = this.annotations.reduce((m, a) => Math.max(m, Number(a.id) || 0), 0);
            this._annotationSeq = Math.max(this._annotationSeq, maxId + 1);
        } else {
            this.annotations = [];
        }
        if (state.text !== undefined && this.textEditor) {
            this.textEditor.value = state.text;
        }
        this.renderChart();
    }
}
