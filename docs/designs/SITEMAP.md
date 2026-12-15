# Design Documents Sitemap

| Design Document | Date | Author | Target Modules | Description |
| :--- | :--- | :--- | :--- | :--- |
| [DuckDB-Wasm SSOT & Streamlined Copilot](./duckdb-ssot-streamlined-copilot.md) | 2026-11-03 | Mats Schneider | `duckdb-engine.js`, `main.js`, `agent.js`, `index.html` | Unifies dataset architecture around DuckDB-Wasm as the authoritative Single Source of Truth with confirmation-gated column additions and streamlines the AI Copilot UI. |
| [Insight Canvas & Workspace Persistence](./insight-canvas.md) | 2026-11-03 | Mats Schneider | `canvas.js`, `storage-db.js`, `session.js`, `style.css` | Spatial 2D canvas with Obsidian-style sticky notes, 8-point boundary resizing, and IndexedDB persistence. |
| [SQL-First Minimal-Egress Charts](./sql-first-minimal-egress-charts.md) | 2026-11-03 | Mats Schneider | `agent.js`, `tools.py`, `agent.py`, `main.py`, `style.css` | Resolves client/backend value discrepancies via atomic SQL projection (`generate_python_chart`), minimal-egress Python rendering, and mandatory sampling visibility. |
| [Workbench Architecture Deepening](./workbench-architecture-deepening.md) | 2026-12-01 | Mats Schneider | `workbench-state.js`, `studio-utils.js`, `deep-link.js`, `duckdb-engine.js`, `settings.js`, `browser-agent.js`, `sandbox.py`, `shell.css`, `studios.css`, `canvas.css`, `agent.css` | Consolidates shell state, 4-tab Inspector Drawer, 4-file CSS split, Studio Snapshot seam, single-table DuckDB cleanup, Anthropic/browser-direct parity, and subprocess Python Sandbox isolation. |
