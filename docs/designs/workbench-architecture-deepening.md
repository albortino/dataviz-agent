# Workbench Architecture Deepening & UI Simplification

* **Author:** Mats Schneider
* **Status:** Draft
* **Date:** 2026-12-01

---

## Overview

`dataviz-agent` combines six interactive visualization studios, an insight storyboard (`Insight Canvas`), an in-browser DuckDB-Wasm analytical engine, and a dual-route `AI Copilot`. Iterative delivery concentrated shell state and routing in a 2,272-line closure (`static/main.js`), stranded navigation menus alongside duplicated modal headers, leaked engine internals across `Studio` and `View-Link` seams, fragmented `AI Copilot` tool execution (`static/js/agent.js` vs `static/js/browser-agent.js`), and left Python execution unprotected against concurrent global state races and permissive imports (`src/tools.py`).

This document specifies a subtraction-first architecture refactor across seven sequential slices grounded in [CONTEXT.md](../../CONTEXT.md). It removes dead subsystems (including the unreferenced Cohort View DAG, `jupyter-bridge.js`, `cohort-driver.js`, IndexedDB `sessions`, unused CSS, and redundant server pandas tools), establishes narrow interfaces (`Workbench State`, `Studio Snapshot`, `View-Link Router`, `Python Sandbox`), adds Anthropic browser-direct parity, and eliminates duplicated validation and test shims. A potential evaluation of an MCP server or external agent harness protocol is recorded in [IDEAS.md](../../IDEAS.md).

---

## The Problem

1. **Fragmented Shell State & Duplicated Store Wiring (`static/main.js`, `static/js/data-view-table.js`)**:
   * `static/main.js` places data ingestion, modal routing, sidebar toggles, and DOM listeners inside one 2,272-line `DOMContentLoaded` closure with 122 direct DOM ID queries and three JS dataset array mirrors (`currentData`, `window.currentData`, `window.globalData`) alongside `duckdbEngine`.
   * `window.datasetStore` and its `dataset:schema-updated` listener are duplicated at `static/main.js:432-488` and `575-630`, re-rendering all six Visual Studios twice on every schema edit; `dummyDataButton` is also bound twice (`L1652, 1715`).
   * `DataViewManager.handleApply` (`static/js/data-view-table.js:718-733`) mutates globals directly, and `agent.js:1817` bypasses store hooks when falling back to `addColumnExpression`.
   * `main.js:1317` invokes `duckdbEngine.loadJSON(data)` without `await`, racing `restoreSessionState` (`main.js:2165`).

2. **Stranded Chrome, Dead DOM Queries & Dead Modules (`static/index.html`, `static/style.css`)**:
   * Clicking `#workspace-dropdown-btn` (`static/main.js:1596-1603`) opens `#settings-modal` directly instead of toggling `#workspace-dropdown-menu` (`static/index.html:246-326`), stranding `ReportExporter` (`#export-report-btn`) and `Quick Tour` (`#workspace-menu-tutorial-btn`), while `<nav class="inspector-drawer-nav">` is copy-pasted five times across five modals (`static/index.html:1268,1384,1575,1623,1702`).
   * Twenty DOM IDs queried across JS no longer exist in `static/index.html`, and `#canvas-toast-msg` is driven by two competing timers (`static/main.js:250-299` vs `static/js/canvas.js:1338-1356`).
   * Several modules and stores have zero active production paths:
     * `static/js/jupyter-bridge.js` (205 LOC, instantiated once at `main.js:492` with zero callers and a broken `dataset.__row_id` join).
     * `static/js/cohort-driver.js` (266 LOC, emits unhandled `canvas:pin` at `main.js:552` instead of `dataviz:pin-card`, wires `onFilter` as a no-op `showLineup()`, and interpolates unescaped `summaryText` via `innerHTML` at `L225`).
     * The DuckDB Cohort View DAG (`createCohortView`, `switchActiveView`, `viewRegistry`, `sessionDAG`, `getSchemaLineage`, `validateColumnModification`, `exportArrowIPCBuffer`), whose only app caller is the broken `CohortDriver` handler (`main.js:543-544`), while `duckdbEngine.clear()` never clears `viewRegistry`.
     * `static/js/storage-db.js` `sessions` store (`L43-45, 186-230`, zero production callers), `AutoExploreController.refreshStrip()` (`static/js/auto-explore.js:165-244`, 80 LOC with `stripEl: null` and a `this.timerId` leak on error at `L405-412`), and unused methods in `ClientDataTools` (`static/js/data-transform.js:183-293`).
   * `static/style.css` (7,548 lines) retains 52 unused class selectors (including `.tab-intro-*` at `L5006-5216`, `.auto-explore-*` strip at `L6388-6526`, `.cohort-driver-*` at `L7293-7427`), 34 unused variables in `static/variables.css`, and references 8 undefined CSS tokens (`--border-radius-button`, `--c-text`, `--c-text-muted`, `--c-warning`, `--color-background-hover`, `--fs-11`, `--fw-bold`, `--shadow-md`).

3. **Shallow Studio Interfaces & Leaky View-Link Serialization**:
   * Five UI modules (`mermaid.js` 58, `vega.js` 53, `sanddance.js` 42, `data-view-table.js` 28, `sankey.js` 27) bind 208 raw DOM IDs with inconsistent panel/refresh methods, forcing `main.js:704-765` into manual switches and `setTimeout(..., 20)` polling.
   * Internal-column filtering (`isInternalColumn`) and `escapeHtml` are re-implemented 5–8 times across JS modules, while `sanddance.js:600-650` and `mermaid.js:604` miss internal-column filtering and `populateColumnSelects` (`studio-utils.js:182-186`) injects unescaped HTML.
   * LineUp descriptors (`type@col`, `col14` IDs in `deep-link.js:17-73`) and Graphic-Walker internals (`GW_SHELF_KEYS`, `GW_SYNTHETIC_FIDS`, `storeRef`, direct `pendingSpec` mutation at `deep-link.js:488-490`) leak into `deep-link.js`.
   * `static/js/canvas.js:33-133` duplicates chip extraction (`extractViewLinkChips`) and column validation (`defaultValidateViewLinkColumns`); `sankey.js:626-633` omits `state` when pinning; `rewriteViewLinkColumn` (`deep-link.js:195-269`) ignores `payload.state`/`snapshot` and never updates Vega or Sankey cards.
   * `tests/test_insight_canvas_phase1..3.mjs` repeat ~800 lines of `MockElement` DOM shims to construct managers tied to DOM IDs.

4. **LLM Transport Parity, DuckDB Bugs & Persistence Bloat**:
   * `fetchAiDiagram` (`studio-utils.js:112-164`) ignores `Direct Browser` mode (always posting to `/chat`), while `DataViewManager` passes `sampleData: []`, triggering HTTP 400 at `src/main.py:259`; `browser-agent.js` omits Anthropic `/v1/messages` CORS support despite `PROVIDER_PRESETS` advertising Anthropic Claude Sonnet.
   * Six files read `localStorage` `ai_*` keys directly; `settings.js:335,354` mutates `ai_direct_browser` on click before Save; `agent.js:1628-1638` drops `api_version` on `/chat` tool continuations; `agent.js:1453-1615` duplicates all 12 DuckDB tool branches from `browser-agent.js:327-403`.
   * `DuckDBEngine.getStatistics(col)` (`duckdb-engine.js:525-527`) calls `col.replace(...)` on arrays/null passed by `agent.js:1578` and `browser-agent.js:357`; `executeSQL` (`L572-576`) materializes all rows before slicing `limit`.
   * Unescaped HTML appears in `agent.js:391,417,420,937,1739,2012`, `main.js:1207-1213,1817,1989,2017,2041`, and `graphic-walker.js:282`; `agent.js:1722-1729` duplicates base64 PNGs across `plots`, `images`, and `codeBlocks`; Vega pinning in `vega.js:375`, `auto-explore.js:388`, and `agent.js:897` clones full datasets into every card.
   * `src/tools.py` holds 10 unused pandas stats functions, 3 stubs (`execute_sql`, `propose_column`, `generate_python_chart`), dead `TOOL_DESCRIPTIONS` (`L933-955`), and 7 server-only tools (`apply_filter` + 6 `generate_mermaid_*`) that silently execute on 50-row `previewData` (`agent.js:1354`).

5. **Backend Sandbox Escape, Concurrency Race & Startup Pings**:
   * `ALLOWED_ROOT_MODULES` (`src/tools.py:95`) includes `'src'`, so `_check_module_allowed` (`L102-103`) permits `import src.main` before reaching `src.vizkit` (`L106`).
   * `execute_python_code` (`src/tools.py:263-340`) mutates process-global `sys.stdout`/`sys.stderr` and `matplotlib.pyplot` without a lock in FastAPI's threadpool.
   * `GET /health` and `GET /models` (`src/main.py:155-165, 233-255`), plus `main.js:427` and `agent.js:158` on page load, fire synchronous 6s outbound LLM `"ping"` requests; `src/agent.py:398` hits `UnboundLocalError` on max-step exhaustion.

---

## Goals

* **Minimal Shell & Single State Owner**: Centralize dataset mutation and snapshot state in `Workbench State` with single-dispatch updates and confirmation-gated Canvas clearing on new CSV loads.
* **Unified 4-Tab Inspector Drawer**: Consolidate `#session-modal`, `#settings-modal`, `#agent-skills-modal`, and `#docs-modal` into `#inspector-drawer` (`Session | Model | Skills | Docs`), relocating `Export Memo` and `Quick Tour` inside it while keeping the top-left **Data** dropdown separate.
* **Dead-Code Removal & 4-File CSS Split**: Delete `jupyter-bridge.js`, `cohort-driver.js`, the unreferenced DuckDB Cohort View DAG, `storage-db.js` `sessions`, `ClientDataTools`, `refreshStrip()`, and 52 dead CSS selectors; split CSS into `shell.css`, `studios.css`, `canvas.css`, `agent.css` aligned with `DESIGN.md`.
* **Deep Studio & Snapshot Seams**: Confine LineUp and Graphic-Walker serialization/rename internals inside `lineup.js` and `graphic-walker.js`; unify Canvas card validation/renaming across `view-link`, `vega`, and `sankey`; bind pinned Vega charts by reference.
* **Uniform LLM Config, Anthropic Browser-Direct & Tool Parity**: Share one `getLlmConfig`/`saveLlmConfig` source, add Anthropic `/v1/messages` browser-direct support, route Studio AI through browser-direct or a tool-free `/complete` endpoint, reuse `executeBrowserTool`, and fix all live DuckDB/XSS/persistence bugs.
* **Isolated Subprocess Sandbox & Local Health**: Run Python charts/ML in a scrubbed `-I` subprocess (`src/sandbox.py`) allowing only `src.vizkit`, eliminate page-load LLM pings, prune dead server tools from `src/tools.py`, and achieve full regression coverage across `pytest` and `node --test`.

---

## Non-Goals

* **MCP Server / External Agent Harness Pivot**: Queued in [IDEAS.md](../../IDEAS.md); both `/chat` and browser-direct modes stay supported here.
* **Removing the Single JS Dataset Snapshot**: `LineUpJS`, `Graphic-Walker`, and `Vega-Lite` require in-memory JS object arrays; `Workbench State` retains one canonical snapshot backed by DuckDB-Wasm.
* **Dropping Any Visual Studio or Introducing a JS Bundler**: All six studios remain native ES modules alongside static CSS.

---

## Resolved Design Decisions

| Topic | Settled Choice | Alternative Not Taken |
| :--- | :--- | :--- |
| **MCP / External Harness Pivot** | Defer to `IDEAS.md`; apply cleanup across existing routes now. | Immediate `/chat` deletion (breaks DeepSeek CORS & hosted server keys). |
| **Header Data vs Inspector Drawer** | Keep top-left **Data** dropdown; collapse 4 right-side inspector modals into 4-tab `#inspector-drawer` (`Session \| Model \| Skills \| Docs`); delete `#workspace-dropdown-menu`. | Move Data actions into Inspector Drawer or restore dropdown menu. |
| **Dead & Orphaned Subsystems** | Delete `jupyter-bridge.js`, `cohort-driver.js`, unused DuckDB Cohort View DAG, `storage-db.js` `sessions`, `ClientDataTools`, and `refreshStrip()`. | Keep and repair broken Cohort HUD / `jupyter-bridge.js`. |
| **Module File Footprint** | Keep minimal module set: fold sandbox worker into `src/sandbox.py`, drawer setup into `main.js`, studio helpers into `studio-utils.js`, config/completion into `settings.js` + `browser-agent.js`, and keep `workbench-state.js` pure data/DuckDB. | Create 4 additional JS/Python files (`inspector-drawer.js`, `studio-host.js`, `llm-config.js`, `sandbox_worker.py`). |
| **CSS Architecture** | Split `style.css` into `shell.css`, `studios.css`, `canvas.css`, `agent.css` + pruned `variables.css`. | Keep one pruned `style.css`. |
| **Visual Studios & Snapshot Seam** | Keep all 6 engines; confine `LineUp` and `Graphic-Walker` snapshots behind `Studio Snapshot`; keep `Sankey` pinning `type: 'sankey'` with `state: this.exportState()`. | Prune engines or coerce `Sankey` into `type: 'view-link'`. |
| **Vega Data & View-Link Lifecycle** | Bind pinned Vega cards by reference (`data: { name: 'source' }`); rewrite snapshots on rename; mark missing-column cards stale on delete; **Cancel** on CSV reload confirmation aborts load, **Confirm** clears Canvas and loads new CSV. | Clone full dataset into each card or load CSV behind cancelled confirmation. |
| **Anthropic Browser-Direct** | Implement Anthropic `/v1/messages` adapter (`anthropic-dangerous-direct-browser-access: true` + tool schema mapping) in `browser-agent.js`. | Restrict Anthropic preset to Server Proxy only. |
| **Python Sandbox & Startup Health** | Single-file subprocess `src/sandbox.py` with scrubbed `env` and strict `src.vizkit`-only allowlist; pure local `/health` and `/models`; no automatic `/validate_key` ping on page load. | In-process `threading.Lock` or live startup LLM pings. |
| **Test Architecture** | Direct DOM-free tests for pure modules; consolidate UI shims into `tests/helpers/mock-dom.mjs`. | Keep 3 separate ~300-line mock DOM definitions. |

---

## Critical User Journeys (CUJs)

### CUJ 1: Opening the 4-Tab Inspector Drawer & Accessing Export Memo / Quick Tour
* **Given**: Any workspace view is open.
* **When**: The user clicks the top-right Settings trigger (`#workspace-dropdown-btn`).
* **Then**: `#inspector-drawer` opens directly on the `Model` tab (`Session | Model | Skills | Docs`). `Session` contains `Export Session (.json)`, `Export Memo (REPORT.md)`, and the session JSON dropzone; `Docs` contains `Launch Quick Tour` above the rendered README. Top-left **Data** dropdown handles `Load / Change Data`, `Try Demo Data`, `Transform & Edit Columns`, and `Reset Dataset`.

### CUJ 2: Schema Mutations, Pinned Cards & CSV Replacement Confirmation
* **Given**: `Insight Canvas` contains pinned `View-Link` (`Table` / `Explorer`), `Sankey`, and `Vega` cards referencing `revenue`.
* **When**: The user renames `revenue` to `net_revenue` in **Data View** -> **Apply**, then deletes `region` in a second apply, and later uploads a new CSV.
* **Then**: Rename commits once via `WorkbenchState.commitStagingTable`, updating `View-Link` snapshots/chips, `Sankey` state, and `Vega` specs in place before re-validating badges. Deleting `region` renders warning badges (`Missing: region`) on affected cards. Uploading a new CSV while Canvas has cards opens `#reset-confirm-modal`: cancelling aborts the CSV load and leaves current data and Canvas intact; confirming clears Canvas and loads the new CSV.

### CUJ 3: Direct Browser Mode with Anthropic, Tools & Studio AI Generators
* **Given**: The user switches **Routing Mode** to `Direct Browser` in `Inspector Drawer -> Model` (with OpenAI, Azure, or Anthropic Claude Sonnet) and clicks Cancel or Save appropriately.
* **When**: The user asks Copilot to analyze numeric/categorical columns or invokes **AI Generate** in `Vega`, `Mermaid`, or **Data View**.
* **Then**: Cancelling does not alter saved routing mode. In `Direct Browser`, Copilot and all Studio AI generators execute through `browser-agent.js` (including Anthropic `/v1/messages`), `getStatistics` handles string/array/null columns without crashing, and clicking **Apply to active dataset** commits through `WorkbenchState`. In `Server Proxy` mode, Studio AI uses tool-free `POST /complete` with zero HTTP 400 on empty `sampleData`.

### CUJ 4: Concurrent Sandboxed Python Charts & Local Page Load
* **Given**: Two parallel `/execute_code` requests (one plotting with `src.vizkit` and one attempting `import src.main`) run while a browser opens `/`.
* **When**: `/` fetches `GET /models`, and both `/execute_code` requests execute concurrently.
* **Then**: `GET /models` and `GET /health` return within `<10 ms` target latency with zero outbound LLM requests; the valid plot returns isolated `stdout` + PNGs, while `import src.main` fails validation without accessing `DEFAULT_API_KEY` or corrupting the concurrent chart's figures.

---

## Technical Plan (Architecture)

### 1. Target Module Topology

```mermaid
flowchart LR
  subgraph Shell["Shell & Chrome"]
    MAIN["static/main.js (bootstrap + Inspector Drawer)"] --> WS["WorkbenchState (workbench-state.js)"]
    MAIN --> SU["Studio Utils (studio-utils.js)"]
    DVT["DataViewManager"] -->|commitStagingTable| WS
    SES["session.js (async restore)"] -->|await replaceDataset| WS
    WS --> DDB["DuckDBEngine (dataset root only)"]
  end

  subgraph Studios["6 Visual Studios + Snapshot Seam"]
    SU --> LU["LineUpManager (Snapshot seam)"]
    SU --> GW["GraphicWalkerManager (Snapshot seam)"]
    SU --> VG["VegaManager (by-ref data)"]
    SU --> MM["MermaidManager"]
    SU --> SK["SankeyManager (pins type='sankey' + state)"]
    SU --> SD["SandDanceManager"]
  end

  subgraph CanvasRoute["Canvas & View-Links"]
    LU & GW -.->|View-Link| VLR["View-Link Router (deep-link.js)"]
    SK & VG -.->|column validation & rename| VLR
    VLR <--> CV["CanvasManager (canvas.js)"]
  end

  subgraph AI["Unified Agent & Compute Seams"]
    ST["settings.js (getLlmConfig / saveLlmConfig)"] --> BA["browser-agent.js (OpenAI / Azure / Anthropic + generateBrowserCompletion)"]
    SU -->|"fetchAiDiagram (browser or /complete)"| BA
    AG["agent.js"] -->|DuckDB tools| BA
    BA --> DDB
    AG -->|POST /chat + /execute_code| BE["src/main.py"]
    BE --> SB["src/sandbox.py (single-file subprocess)"]
  end
```

### 2. Subprocess Sandbox Execution Sequence

```mermaid
sequenceDiagram
  participant BE as src/main.py /execute_code
  participant SB as src/sandbox.py (parent)
  participant WK as src/sandbox.py -I (worker)
  BE->>SB: execute_python_code(df, code, timeout_sec=10)
  SB->>SB: acquire Semaphore(3) and AST validate
  SB->>WK: spawn -I with scrubbed env, temp cwd, orient="table" stdin, result path argv
  alt import src.main or gi_frame or str.format
    WK-->>SB: ValueError / ImportError captured in result file
  else valid chart or ML script
    WK->>WK: Matplotlib Agg render -> base64 PNGs + stdout
    WK-->>SB: write JSON {output, images} to temp result file
  else timeout exceeded
    SB->>WK: os.killpg(SIGKILL) -> timeout error string
  end
  SB-->>BE: {output, images}
```

### 3. Module Interfaces & Contracts

#### A. Pure `WorkbenchState` (`static/js/workbench-state.js`) & `session.js`
* **Interface**:
  * `createWorkbenchState({ duckdbEngine, onSchemaUpdated, onColumnsRenamed })` -> returns state instance with **zero** DOM dependencies (`showToast` lives in `studio-utils.js`; view routing stays in `main.js`).
  * `async replaceDataset(records, { datasetName, alreadyInDuckDB = false })` -> awaits `duckdbEngine.loadJSON(records)` when `!alreadyInDuckDB` (eliminating `window._duckdbLoadedFromCSV`), sets single `_records` and `_datasetName`, emits `dataset:schema-updated`, returns `{ newColumns, totalRows }`.
  * `async commitColumnExpression(columnName, sqlExpr)` -> calls `duckdbEngine.addColumnExpression(columnName, sqlExpr)`, reloads `_records` once from `SELECT * FROM "dataset"`, emits `dataset:schema-updated`, returns `{ columnName, newColumns, totalRows }`. Injected into `AgentManager` via `onApplyColumn` callback (`agent.js:1817` no longer queries `window.datasetStore`).
  * `async commitStagingTable(stagingTable, { stagedSteps, renames = [] })` -> replaces `dataset` from `stagingTable`, drops `stagingTable`, reloads `_records` once, calls `onColumnsRenamed(renames)` (`renames: Array<{ oldName: string, newName: string }>`) BEFORE dispatching `dataset:schema-updated`, returns `{ newColumns, totalRows, stagedCount }`.
  * `getSnapshot()` -> returns active JS row array; `getDatasetName()` -> returns string; `getLiveColumns()` -> returns `Object.keys(_records[0] || {}).filter(c => !isInternalColumn(c))` using `isInternalColumn` from `studio-utils.js`.
* **CSV Reload Confirmation (`static/main.js`)**:
  * Helper `confirmDatasetReplacement(loadAction)` wraps CSV file upload, Demo Data button (`dummyDataButton` bound once), and clipboard paste (never JSON session restore). When `canvasMgr.cards.size > 0`, it opens `#reset-confirm-modal`: **Cancel** aborts loading (preserving active data and Canvas); **Confirm** calls `canvasMgr.clear()`, executes `loadAction()`, runs `await workbenchState.replaceDataset(...)`, and activates `lineup`.
* **`static/js/session.js`**:
  * `serializeSession({ records, datasetName, activeView, managers, lineupMgr })` -> pure JSON object builder (removes `sessionDAG`). `downloadSessionJson(session)` triggers browser download.
  * `async restoreSessionState(session, { managers, restoreLineup, activateView })` -> executes strictly after `await workbenchState.replaceDataset(...)` completes (`main.js:2165` `setTimeout(..., 150)` removed), restores all studio managers and awaits `activateView(session.activeView)`, ignoring any legacy `session.sessionDAG` property on imported files.

#### B. 4-Tab Inspector Drawer (`setupInspectorDrawer()` in `static/main.js`) & Deletions
* **HTML Structure (`static/index.html`)**:
  * Delete `#workspace-dropdown-menu` (`L246-326`); strip `aria-haspopup`/`aria-controls` from `#workspace-dropdown-btn` and bind it to open `#inspector-drawer` on the default `'model'` tab.
  * Replace `#settings-modal`, `#agent-skills-modal`, `#session-modal`, and `#docs-modal` with one `#inspector-drawer` modal containing:
    * Header with title, `#close-inspector-drawer-btn`, and one `<nav class="inspector-drawer-nav">` with four tabs: `data-tab="session"`, `data-tab="model"`, `data-tab="skills"`, `data-tab="docs"` (no `Data` tab).
    * Four `<section data-panel="session|model|skills|docs">` panels, each encapsulating its own `.modal-body` and `.modal-footer`.
    * `session` panel: keeps `#export-session-btn` (replacing duplicate `#settings-export-session-btn`), adds `#export-report-btn` (`Export Memo (REPORT.md)`), keeps session file dropzone, removes redundant `#load-session-btn` (`#empty-load-session-btn` opens `'session'` tab).
    * `docs` panel: places `#workspace-menu-tutorial-btn` (`Launch Quick Tour`) above lazy `/readme` markdown container; `#ok-docs-modal-btn` closes `#inspector-drawer`.
  * Keep `#set-data-modal` as a standalone modal opened by `#data-dropdown-menu` (`#set-data-btn`), removing its `.inspector-drawer-nav`.
* **`setupInspectorDrawer()` in `static/main.js`**:
  * Returns `{ open(tab = 'model'), close(), getActiveTab() }`. Handles Escape, backdrop clicks, scroll reset, and lifecycle hooks (`model` -> `settingsMgr.loadSavedSettings()`, `skills` -> `agentMgr.prepareSkillsPanel()`, `session` -> resets dropzone status, `docs` -> loads `/readme` once).
  * **Caller migration in Slice 1**:
    * `SettingsManager`: remove `this.settingsModal`; accept `onClose` callback invoked by Save/Cancel.
    * `AgentManager`: replace `this.skillsModal` and `openSettingsModal()` with injected `onOpenInspector(tab)` and `onCloseInspector()`; fix `static/js/agent-skills.js:109` so toggling checkboxes updates draft UI state only and `setActiveSkills()` writes `localStorage` strictly on Save.
    * `fetchAiDiagram`: throws `LlmAuthError` (`err.code = 'LLM_AUTH_ERROR'`) on 401/403 instead of touching `#settings-modal`; `main.js` wires studio `onAuthError` -> `inspectorDrawer.open('model')`.
    * Update `static/js/tutorial.js:44-45` step 6 copy to `"Open Settings -> Model to switch between server-based or browser-only inference..."`.
* **Immediate Dead Code & Cache-Buster Deletions**:
  * Delete `static/js/jupyter-bridge.js`, `static/js/cohort-driver.js`, `tests/test_cohort_driver.mjs`, `#copilot-floating-hud`, `#copilot-floating-toggle`, all 20 dead DOM ID queries, and `?v=20261020_v6`/`_v7` query strings (`index.html:10,11,1911`, `main.js:21`, `agent.js:8`).
  * **`static/js/storage-db.js` (IDB v2)**: Bump `DB_VERSION = 2`. In `onupgradeneeded`, call `if (db.objectStoreNames.contains('sessions')) db.deleteObjectStore('sessions');` while preserving `'chat_history'`. Delete `SESSIONS_STORE`, `saveSession`, `getSession`, `listSessions`, `deleteSession`. Cache in-flight `pendingOpenPromise`, attach `request.onblocked` with a 3-second fallback timeout so `agentMgr.init()` never hangs, and show a non-blocking reload toast on cross-tab `VersionError`.

#### C. 4-File CSS Split & Design Token Hygiene (`static/variables.css`)
* Replace `static/style.css` with four `<link>` stylesheets loaded in `static/index.html`:
  * `static/shell.css`: workspace shell, header, dropdowns, `#inspector-drawer` (migrating `#settings-modal`, `#session-modal`, `#agent-skills-modal`, `#docs-modal` rules), `#set-data-modal`, `#data-view-modal`, tutorial overlay, toasts, and `<=768px` responsive shell rules.
  * `static/studios.css`: `.studio-config-details` / `.studio-config-summary` (renamed across `static/index.html:949-950,991-992,1056-1057` AND `static/js/mermaid.js:393,415,422`), sidebars, and LineUp, Graphic-Walker, Vega, Mermaid, Sankey, SandDance rules.
  * `static/canvas.css`: Canvas viewport, cards, sticky text notes, floating dock, zoom controls, View-Link & stale badges.
  * `static/agent.css`: Copilot drawer, composer, chat history, inline plot/chart/proposal cards, bottom preview bar.
* **Token Hygiene**: Retain `--badge-mermaid` and `--badge-mermaid-bg` (used in `canvas.js:422-423`); prune truly unused tokens from `static/variables.css`; resolve all 8 undefined tokens (`--border-radius-button` -> `--r-full`, `--c-text` -> `--c-ink`, `--c-text-muted` -> `--c-muted`, `--c-warning` -> `--c-warn`, `--color-background-hover` -> `--c-canvas`, `--fs-11` -> `--fs-12`, `--fw-bold` -> `--fw-semi`, `--shadow-md` -> `--shadow-pop`); remove the 52 dead selectors (including `.tab-intro-*` `L5006-5216`, `.auto-explore-*` strip `L6388-6526`, `.cohort-driver-*` `L7293-7427`).

#### D. `studio-utils.js`, `Studio Snapshot` Seam & Canvas Binding
* **Consolidated `static/js/studio-utils.js`**:
  * Export `isInternalColumn(name)`, `escapeHtml(str)`, DOM-safe `populateColumnSelects` (`document.createElement('option')`, escaping `noneText` via `textContent`), `bindSidebarToggle({ sidebar, collapseBtn, storageKey, onToggle })` (removing dead `expandBtn` branch), single workspace `showToast(message, actionOrVariant)` (passed to `CanvasManager({ onToast: showToast })`), and `syncStudioChrome({ activeView, hasData, panels, headerSpecBtn, headerControlsBtn, pinBtn })` using a declarative `STUDIO_PANELS` map (replacing `getActiveChartInfo`, `setTimeout(..., 20)` polling, and 4 manual view switches in `main.js:704-765`).
  * Ensure `sanddance.js:600-650` and `mermaid.js:604` filter internal columns via `isInternalColumn`.
  * Move `getInitialViewColumns` (`studio-utils.js:202-322`) directly to `static/js/data-transform.js` alongside `detectType` and update `tests/test_initial_view_columns.mjs`.
* **`Studio Snapshot` Seam (`static/js/lineup.js`, `static/js/graphic-walker.js`)**:
  * Move LineUp dump/ID internals (`parseLineUpColDesc`, `buildLineUpIdMap`, `resolveLineUpRef`, `collectLineUpColumns`) into `static/js/lineup.js`, exporting `summarizeLineupDump(dump, liveCols)`, `extractLineupColumns(snapshotOrIntent)`, and `rewriteLineupColumn(payload, oldName, newName)` (rewriting column descriptors, `idMap` targets, `intent.actions`, and `chips`). Inject `getDatasetName` into `LineUpManager` and `GraphicWalkerManager`.
  * Move Graphic-Walker constants/helpers (`GW_SYNTHETIC_FIDS`, `GW_SHELF_KEYS`, `NUMERIC_SQL_TYPE_RE`, `TEMPORAL_SQL_TYPE_RE`) into `static/js/graphic-walker.js`, exporting `compileExplorerIntent(intent, datasetSchema)`, `summarizeExplorerState(state, liveCols)`, `extractExplorerColumns(snapshotOrIntent)`, and `rewriteExplorerColumn(payload, oldName, newName)` (rewriting `encodings` shelf `fid`/`name`, `intent`, and `chips`). Add `prepareSpecBeforeMount(spec)` on `GraphicWalkerManager` so `hydrateViewLink` never mutates `explorerMgr.pendingSpec` or reads `explorerMgr.storeRef` (`deep-link.js:488-490`); `restore` returns `{ skippedColumns }`.
  * Keep `SankeyManager` pinning `type: 'sankey'` with 1-line addition `state: this.exportState()` (`sankey.js:630`) so `onOpenSankey` restores cleanly.
* **`View-Link Router` (`static/js/deep-link.js`) & `CanvasManager` (`static/js/canvas.js`)**:
  * `deep-link.js` routes `captureViewLink` (`'table' | 'explorer'`), `hydrateViewLink` (pre-seeding `GraphicWalkerManager.prepareSpecBeforeMount` before `await switchToView`), `validateCardColumns(card, liveCols)`, and `rewriteCanvasColumn(canvasMgr, oldName, newName)` across `view-link`, `vega` (inspecting/rewriting `encoding`, `layer`, `facet`, `transform`), and `sankey` (`sourceCol`, `targetCol`, `valCol`) cards—triggering Canvas card re-render on affected mounted cards.
  * Delete `extractViewLinkChips` and `defaultValidateViewLinkColumns` from `static/js/canvas.js:33-133`; render `card.payload.chips` (both strings and `{ label }`) directly, delegate badge validation to `validateCardColumns`, and render warning stale badges uniformly on `view-link`, `vega`, and `sankey` cards.
* **Vega By-Reference Binding (`vega.js`, `auto-explore.js`, `agent.js`, `canvas.js`)**:
  * Across all three Vega pin sites (`vega.js:374`, `auto-explore.js:387`, `agent.js:896`), strip `spec.data.values` and emit `data: { name: 'source' }` whenever `spec.data?.values` is absent or matches raw dataset columns (preserving inline `values` only for pre-aggregated SQL-derived specs explicitly tagged `{ isAggregated: true }` or `values.length <= 200` with aggregated column shapes).
  * `CanvasManager` accepts `getData()` and clones `{ ...card.payload.spec, data: { values: getData() } }` during `vegaEmbed` (never mutating `card.payload.spec` in place, while honoring inline `values` on legacy imported `.json` sessions).

#### E. Single-Table `DuckDBEngine` (`static/js/duckdb-engine.js`) & Dead Helper Cleanup
* Delete Cohort View DAG (`activeViewName`, `viewRegistry`, `createCohortView`, `switchActiveView`, `getSchemaLineage`, `validateColumnModification`, `exportArrowIPCBuffer`), `session.js` `sessionDAG`, `graphic-walker.js` `session:view-changed` listener, `report-exporter.js` cohort/lineage dead blocks, and `tests/test_view_dag.mjs`.
* Add `quoteIdent(ident)` (`"${String(ident).replace(/"/g, '""')}"`) and apply it in `getStatistics`, `calculateCorrelation`, `aggregateSankeyFlows`, `auditDataset`, `summarizeDataset`, `dryRunExpression`, and `addColumnExpression` (keeping `PRAGMA table_info('dataset')` valid).
* Fix `getStatistics(colOrCols)`: return `{ total_count, non_null_count, unique_count, mean_val, std_val, min_val, median_val, max_val }` when passed a `string`, or `{ [col]: statsObj }` map when passed `string[]` or `null` (when `null`/`[]`, query all non-internal columns from `getSchema()`).
* Fix `executeSQL(query, limit = 100)`: call `tableToObjects(table, limit)` directly and use `table.numRows ?? rows.length` for truncation reporting.
* Delete `ClientDataTools` (`static/js/data-transform.js:183-293`), replacing `agent.js:1308-1314` with an inline 3-line `Object.keys(data[0])` check when DuckDB isn't initialized.
* Delete `AutoExploreController.refreshStrip()` (`auto-explore.js:165-244`) and all calls (`main.js:336`, `auto-explore.js:156,316,362,409,422`); wrap `startRun` timer in `try/finally { clearInterval(this.timerId); this.timerId = null; }`.

#### F. LLM Settings, Anthropic Adapter & Agent Cleanup (`settings.js`, `browser-agent.js`, `agent.js`)
* **`static/js/settings.js`**:
  * Export `getLlmConfig(serverDefaults = {})` -> `{ apiKey, baseUrl, model, apiVersion: '2024-10-21', preset, directBrowser: false }` (inheriting `serverDefaults` when `localStorage` is empty, guarded against `localStorage` exceptions) and `saveLlmConfig(patch)` (preserving explicit empty `apiKey` resets).
  * Remove premature `localStorage` writes on preset/route clicks (`settings.js:335,354`); escape error text in `pingStatus` (`L280,308,318`); align connection validation timeout to `6000ms` matching backend `requests.post(..., timeout=6.0)`.
* **`static/js/browser-agent.js`**:
  * Add **Anthropic `/v1/messages` adapter**: `isAnthropicEndpoint(url)` (`url.includes('anthropic.com')`), headers `{ 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true', 'Content-Type': 'application/json' }`, system-message extraction, OpenAI `tools` <-> Anthropic `input_schema` conversion, and `tool_use` / `tool_result` loop handling inside `runBrowserDirectAgent`, `validateBrowserDirectConnection`, and `generateBrowserCompletion`.
  * Export `generateBrowserCompletion({ systemPrompt, sampleData = [], codeRegex, timeoutMs = 45000 })` appending schema + `sampleData.slice(0, 20)` context cleanly so Mermaid/Vega/DataView retain dataset context in browser-direct mode.
  * Quote and escape column identifiers in `executeBrowserTool` (`L368-388`) and validate `agg_func` against `['AVG', 'SUM', 'COUNT', 'MIN', 'MAX', 'MEDIAN']`.
* **`fetchAiDiagram` (`static/js/studio-utils.js`)**:
  * Read `getLlmConfig()`; route `directBrowser === true` to `generateBrowserCompletion`, and `directBrowser === false` to `POST /complete` (tool-free backend endpoint). Throw `LlmAuthError` (`err.code = 'LLM_AUTH_ERROR'`) on 401/403 so callers trigger `onAuthError` -> `inspectorDrawer.open('model')`. Delete dead `openAiModal`/`closeAiModal` (`vega.js:932-942`) and dead `localStorage` reads (`vega.js:951-954`, `mermaid.js:824-827`).
* **`static/js/agent.js`**:
  * Delegate all DuckDB tool branches (`L1453-1615`, excluding `generate_python_chart` and `execute_python_code`) to `executeBrowserTool(callName, callArgs, window.duckdbEngine)`; parse valid JSON outputs for `propose_column` into `collectedProposals`.
  * Include `api_version` on `/chat` `requires_action` continuations (`L1628-1638`).
  * Derive initial status chip locally from `getLlmConfig()` + `/models` on startup (removing page-load `/validate_key` pings at `agent.js:158` and `main.js:427`—execute live validation only on explicit "Test Connection" or message send).
  * `await agentMgr.init()` in `main.js:411` and initialize `_chatHistoryCache = []` when IndexedDB returns empty.
  * Extract `buildNoApiKeyHtml()` replacing 3 duplicates (`L1337-1348, 1377-1388, 1421-1432`); store plots once in `plots` (removing duplicate `images`/`codeBlocks` copies); omit `vegaData` only when `vegaSpec` contains inline aggregated `values`; import `AGENT_SKILLS_STORAGE_KEY`; escape error/history/preview strings with `escapeHtml` (`agent.js:391,417,420,937,1739,2012`, `main.js:1207-1213,1817,1989,2017,2041`, `graphic-walker.js:282`).

#### G. Single-File Subprocess `src/sandbox.py`, `ReActAgent` & Local Health
* **`src/sandbox.py` (Parent + `if __name__ == "__main__":` Worker)**:
  * Replace in-process `exec()` with `[sys.executable, "-I", __file__, result_path]` launched inside a temp `cwd` with `start_new_session=True`, `threading.Semaphore(3)`, POSIX `RLIMIT_CPU`/`RLIMIT_FSIZE`/`RLIMIT_NOFILE`, and scrubbed `env={"MPLBACKEND": "Agg", "MPLCONFIGDIR": tmp_dir, "OPENBLAS_NUM_THREADS": "1", "OMP_NUM_THREADS": "1", "PATH": "/usr/bin:/bin"}` (zero `LLM_API_KEY`).
  * Worker bootstrap temporarily inserts repo root on `sys.path` to load `src.vizkit`, `VK_*` tokens, `vizkit.linter.inspect`, and `sys.modules["helpers"]`, then removes repo root from `sys.path` and purges `src.main`/`src.agent`/`src.tools` before compiling/executing user code.
  * **Allowlist & AST Guards**: Remove `'src'` from `ALLOWED_ROOT_MODULES`. Permit `src.vizkit` / `src.vizkit.*` explicitly in `_check_module_allowed` AND handle `from src import vizkit` in `_validate_and_compile` and `_safe_import` (rejecting `import src.main`, `from src import main`). Block non-dunder frame/code attributes (`gi_frame`, `gi_code`, `cr_frame`, `ag_frame`, `f_back`, `f_globals`, `f_locals`, `f_builtins`, `tb_frame`, `func_globals`), block `str.format`/`format` attribute access, and block `pd.eval`/`df.eval`/`df.query`. Preserve existing `ValueError("Importing module ...")` substrings tested by `test_comprehensive.py`.
  * **IPC & Output**: Serialize `df` via `df.to_json(orient="table", date_format="iso")` (falling back to `{columns, records}` if duplicate column names exist), write `{"output": str, "images": list[str]}` to `result_path` (isolating JSON from fd 1 C-extension warnings), kill the process group (`os.killpg`) at `timeout_sec=10`, and expose `execute_python_code(df, code, sql_query=None, timeout_sec=10) -> dict`.
* **`src/tools.py`, `src/agent.py`, `src/main.py`**:
  * Delete from `src/tools.py`: 10 unused pandas stats functions (`audit_dataset`, `summarize_dataset`, `calculate_mean`, `calculate_sum`, `get_unique_values`, `get_group_summary`, `calculate_correlation`, `get_statistics`, `list_columns`, `get_info`), `apply_filter`, 6 `generate_mermaid_*` tools, 3 delegation stubs (`execute_sql`, `propose_column`, `generate_python_chart`), `AVAILABLE_TOOLS`, and `TOOL_DESCRIPTIONS`. Retain ONLY `CLIENT_DELEGATED_TOOLS`, `OPENAI_TOOLS` (the 14 active `CLIENT_DELEGATED_TOOLS` schemas), `get_dataframe_schema`, and `sanitize_sql_division`.
  * `src/main.py` and `src/agent.py` import `execute_python_code` directly from `src/sandbox.py`.
  * `src/agent.py`: update prompt (`L246`) to instruct SQL via `execute_sql` + fenced `mermaid` blocks; fix `UnboundLocalError` (`L398`) by computing `collected_images`/`collected_code` before `last_answer`; accept optional `client=None` and `timeout=45.0`; seed cross-turn duplicate `(tool_name, args)` call guard from incoming `messages` (emitting `DUPLICATE_CALL_HINT` tool message instead of duplicate `requires_action`).
  * `src/main.py`: remove `check_credentials_validity` from `GET /health` and `GET /models` (returning local config flags only, targeting `<10 ms`); add tool-free `POST /complete` (accepting `message`, `sample_data`, optional `api_key`, `base_url`, `model`, `api_version` with no `data` requirement); keep `POST /validate_key` explicit and fix `"Timeout after 2s"` -> `"Timeout after 6s"`.

---

## Alternatives Considered

### Alternative 1: Restrict Anthropic Preset to Server Proxy Only
* **Considered**: Disabling `Direct Browser` when the Anthropic preset is selected instead of adding a `/v1/messages` adapter.
* **Why Rejected**: Leaves a user-facing preset half-broken in VPN/BYOK configurations when a small ~60-line adapter in `browser-agent.js` gives full browser-direct parity across OpenAI, Azure, and Anthropic.

### Alternative 2: Preserve Cohort View DAG via `__base_dataset` Aliasing
* **Considered**: Renaming the base table to `__base_dataset` and maintaining `dataset` as a dynamic `VIEW` for Cohort Views.
* **Why Rejected**: Because `CohortDriver` is deleted, `createCohortView` and `switchActiveView` have zero remaining production callers; deleting the unused DAG removes dual-table complexity and keeps every studio and SQL query aligned on one `dataset` table.

### Alternative 3: In-Process `threading.Lock` vs Subprocess Sandbox
* **Considered**: Guarding `execute_python_code` in `src/tools.py` with a global `threading.Lock()`.
* **Why Rejected**: Serialization blocks concurrent users, cannot kill C-extension hangs reliably, and leaves parent `LLM_API_KEY` environment secrets reachable if an AST edge case is bypassed.

---

## Detailed Implementation Plan

### Execution Sequence

* **Slice 1 — Shell State, 4-Tab Inspector Drawer & Dead Module Removal**
  1. Delete `static/js/jupyter-bridge.js`, `static/js/cohort-driver.js`, `tests/test_cohort_driver.mjs`.
  2. Update `static/js/storage-db.js` (`DB_VERSION = 2`, drop `'sessions'` store preserving `'chat_history'`, add `pendingOpenPromise`, 3s `onblocked` timeout fallback, `VersionError` handler).
  3. Move `isInternalColumn`, `escapeHtml`, and `showToast` into `static/js/studio-utils.js` (so Slice 1 requires no unbuilt modules), create `static/js/workbench-state.js`, update `static/js/session.js` (`serializeSession`, `downloadSessionJson`, `async restoreSessionState`), and update `static/js/data-view-table.js` (`handleApply` -> `commitStagingTable`).
  4. Update `static/index.html` (`#inspector-drawer` 4-tab layout, standalone `#set-data-modal`, remove `#workspace-dropdown-menu` and `#copilot-floating-*`), `static/main.js` (`setupInspectorDrawer()`, `confirmDatasetReplacement()`, deduplicate `datasetStore` and `dummyDataButton`, `await agentMgr.init()`), `static/js/settings.js`, `static/js/agent.js` (`L1817`, `onOpenInspector`), `static/js/agent-skills.js`, and `static/js/tutorial.js`.
  * **Verification Gate**: Test Data dropdown, 4-tab Inspector Drawer (`Session | Model | Skills | Docs`), `Export Memo`, `Quick Tour`, `propose_column` Apply, Data View Apply, CSV reload Cancel-vs-Confirm, and JSON session restore.

* **Slice 2 — 4-File CSS Split & Token Hygiene**
  1. Prune unused variables and resolve the 8 missing tokens in `static/variables.css`.
  2. Split `static/style.css` into `static/shell.css`, `static/studios.css`, `static/canvas.css`, `static/agent.css` (removing the 52 dead selectors, migrating `#*-modal` rules to `#inspector-drawer`, renaming `.mermaid-config-details`/`.mermaid-config-summary` to `.studio-config-details`/`.studio-config-summary` in `static/index.html` and `static/js/mermaid.js`).
  3. Update `static/index.html` `<link>` tags and delete `static/style.css`.
  * **Verification Gate**: Visual inspection across Welcome, Table, Explorer, Vega, Mermaid, Sankey, SandDance, Canvas, Inspector Drawer, and Copilot at desktop and `<=768px`.

* **Slice 3 — Studio Helpers, `Studio Snapshot` Seam & Canvas Deduplication**
  1. Finalize `static/js/studio-utils.js` (safe DOM `populateColumnSelects`, `bindSidebarToggle`, declarative `STUDIO_PANELS` sync) and move `getInitialViewColumns` into `static/js/data-transform.js`; filter internal columns in `sanddance.js` and `mermaid.js`.
  2. Move LineUp and Graphic-Walker snapshot/intent internals into `static/js/lineup.js` and `static/js/graphic-walker.js`; add 1-line `state: this.exportState()` to `sankey.js:630`; remove `main.js:704-765` switches and polling.
  3. Refactor `static/js/deep-link.js` and `static/js/canvas.js` (delete `extractViewLinkChips` and `defaultValidateViewLinkColumns`; support validation and column-rename propagation on `view-link`, `vega`, and `sankey` cards; apply by-reference Vega binding across `vega.js`, `auto-explore.js`, `agent.js`, and non-mutating clones in `canvas.js`).
  * **Verification Gate**: Pin Table, Explorer, Vega, and Sankey cards; rename and delete columns in Data View; verify badges/reopen parity and legacy `.json` session load.

* **Slice 4 — Single-Table `DuckDBEngine` & Helper Pruning**
  1. Remove all Cohort View DAG code from `static/js/duckdb-engine.js`, `static/js/session.js`, `static/js/graphic-walker.js`, and `static/js/report-exporter.js`; delete `tests/test_view_dag.mjs`.
  2. Add `quoteIdent()`, fix `getStatistics(string | string[] | null)`, use `tableToObjects(table, limit)` + `table.numRows` in `executeSQL`.
  3. Delete `ClientDataTools` (`static/js/data-transform.js`) and `AutoExploreController.refreshStrip()` (`static/js/auto-explore.js` + `main.js:336`), enclosing `startRun` timer cleanup in `try/finally`.
  * **Verification Gate**: Run `get_statistics` (string, array, null), `audit_dataset`, `executeSQL` truncation, and `auto-explore` failure cleanup.

* **Slice 5 — `LLM Config`, Anthropic Adapter & Agent Parity**
  1. Export `getLlmConfig`/`saveLlmConfig` from `static/js/settings.js`, stop pre-save `localStorage` mutations, escape `pingStatus`, align 6s timeout.
  2. Implement Anthropic `/v1/messages` adapter and `generateBrowserCompletion` in `static/js/browser-agent.js`; quote columns and allowlist `agg_func` in `executeBrowserTool`.
  3. Route `fetchAiDiagram` via `Direct Browser` vs `POST /complete` with `LlmAuthError`; remove dead modal/storage code in `vega.js`/`mermaid.js`; delegate `agent.js` DuckDB tools to `executeBrowserTool` (preserving `collectedProposals`), pass `api_version` on continuations, remove startup `/validate_key` pings, deduplicate `plots`, initialize `_chatHistoryCache`, and escape HTML sites.
  * **Verification Gate**: Exercise browser-direct OpenAI/Azure/Anthropic chat + Studio AI, `/chat` multi-turn `api_version`, and `/complete` with `DataViewManager`.

* **Slice 6 — Single-File `src/sandbox.py`, `ReActAgent` & Local Health**
  1. Create `src/sandbox.py` (subprocess `-I` runner, scrubbed `env`, strict `src.vizkit`-only allowlist, non-dunder frame/`str.format`/`pd.eval` guards, `Semaphore(3)`, POSIX `rlimit`, `os.killpg`, `orient="table"` IPC, temp result file).
  2. Prune dead server tools/`AVAILABLE_TOOLS`/`TOOL_DESCRIPTIONS` from `src/tools.py`; update `src/agent.py` (SQL + Mermaid fence prompt, `UnboundLocalError` fix, injectable `client`, cross-turn dedup guard, `45.0` timeout).
  3. Make `GET /health` and `GET /models` pure local responses in `src/main.py`; add `POST /complete`; fix `/validate_key` timeout message.
  * **Verification Gate**: Test concurrent `/execute_code` runs, `import src.main` rejection, `LLM_API_KEY` absence in worker env, and `<10 ms` local `/health` & `/models`.

* **Slice 7 — Test Suite Deepening & Shared DOM Helper**
  1. Create `tests/helpers/mock-dom.mjs` and migrate `tests/test_insight_canvas_phase1..3.mjs`.
  2. Update `tests/test_insight_canvas_phase1.mjs` (`MockIDBDatabase.deleteObjectStore` + IDB v2 upgrade test), `tests/test_insight_canvas_phase2.mjs` (remove `#canvas-card-count`), `tests/test_insight_canvas_phase3.mjs` (read `agent.css`, update Vega by-ref assertions, test Sankey `state`), `tests/test_auto_explore_deeplink.mjs` (remove `refreshStrip` tests, update Vega by-ref & snapshot imports, add rename/stale tests), `tests/test_initial_view_columns.mjs` (import from `data-transform.js`), `tests/test_comprehensive.py`, and `tests/test_agent.py`.
  3. Add new isolated regression tests for `WorkbenchState`, `DuckDBEngine.getStatistics`/`executeSQL`, Anthropic adapter + `generateBrowserCompletion`, `src/sandbox.py` security/concurrency/timeout, `ReActAgent` max-step + dedup, and FastAPI `/health`/`/models`/`/complete`/`/execute_code`.
  * **Verification Gate**: `pytest` and `node --test tests/*.mjs` pass with zero skipped assertions.

---

## File Changes & Enumeration

| File Path | Action | Rationale |
| :--- | :--- | :--- |
| `static/js/workbench-state.js` | Create | Pure dataset snapshot and DuckDB commit lifecycle |
| `static/shell.css` | Create | Shell, header, `#inspector-drawer`, data modals, responsive chrome |
| `static/studios.css` | Create | Shared `.studio-config-*` and all 6 studio stylesheets |
| `static/canvas.css` | Create | Insight Canvas viewport, cards, dock, View-Link badges |
| `static/agent.css` | Create | Copilot panel, history, plot/proposal cards, preview bar |
| `src/sandbox.py` | Create | Single-file isolated subprocess Python runner and worker |
| `tests/helpers/mock-dom.mjs` | Create | Consolidated lightweight DOM test helper |
| `static/index.html` | Modify | Collapse 4 modals into `#inspector-drawer`, link 4 CSS files, clean IDs |
| `static/variables.css` | Modify | Prune unused tokens; align missing tokens to `DESIGN.md` |
| `static/main.js` | Modify | Bootstrap, `setupInspectorDrawer()`, `confirmDatasetReplacement()`, remove duplicates |
| `static/js/studio-utils.js` | Modify | `isInternalColumn`, `escapeHtml`, `showToast`, safe selects, `STUDIO_PANELS`, `fetchAiDiagram` |
| `static/js/data-transform.js` | Modify | Host `getInitialViewColumns`; remove unused `ClientDataTools` |
| `static/js/data-view-table.js` | Modify | Commit staging table via `WorkbenchState`; handle `LlmAuthError` |
| `static/js/session.js` | Modify | Pure `serializeSession`, async `restoreSessionState`, drop `sessionDAG` |
| `static/js/storage-db.js` | Modify | IDB v2 upgrade deleting `'sessions'`, `pendingOpenPromise`, `onblocked` timeout |
| `static/js/tutorial.js` | Modify | Update step 6 settings copy |
| `static/js/lineup.js` | Modify | Own LineUp snapshot encode/summarize/extract/rewrite helpers |
| `static/js/graphic-walker.js` | Modify | Own Explorer snapshot/compile/rewrite helpers + `prepareSpecBeforeMount` |
| `static/js/sankey.js` | Modify | Include `state: this.exportState()` in Canvas pin payload |
| `static/js/vega.js` | Modify | By-reference pin binding, remove dead modal methods/reads, handle `LlmAuthError` |
| `static/js/mermaid.js` | Modify | Rename `.studio-config-*`, filter internal columns, handle `LlmAuthError` |
| `static/js/sanddance.js` | Modify | Filter internal columns via `isInternalColumn`, remove dead expand query |
| `static/js/deep-link.js` | Modify | Delegate to `Studio Snapshot` seam; validate/rewrite `view-link`, `vega`, `sankey` |
| `static/js/canvas.js` | Modify | Delete duplicate View-Link parser; inject `onToast` & shallow-clone Vega `data` |
| `static/js/auto-explore.js` | Modify | Delete `refreshStrip()`, fix `timerId` leak, by-ref Vega cards |
| `static/js/duckdb-engine.js` | Modify | Delete Cohort DAG; add `quoteIdent()`; fix `getStatistics` and `executeSQL` |
| `static/js/settings.js` | Modify | Export `getLlmConfig`/`saveLlmConfig`, defer pre-save writes, escape status HTML |
| `static/js/agent-skills.js` | Modify | Persist active skills strictly on explicit Save |
| `static/js/browser-agent.js` | Modify | Anthropic `/v1/messages` adapter, `generateBrowserCompletion`, safe SQL quoting |
| `static/js/agent.js` | Modify | Reuse `executeBrowserTool`, `collectedProposals`, `api_version`, local init, XSS & PNG fixes |
| `static/js/report-exporter.js` | Modify | Remove dead Cohort View lineage and `cohortDrivers` sections |
| `src/tools.py` | Modify | Retain only active `OPENAI_TOOLS`, `CLIENT_DELEGATED_TOOLS`, schema/SQL helpers |
| `src/agent.py` | Modify | Import `src/sandbox.py`, fix `L398`, injectable client, cross-turn dedup, timeout |
| `src/main.py` | Modify | Local `/health` & `/models`, add `/complete`, import `src/sandbox.py` |
| `tests/test_insight_canvas_phase1.mjs` | Modify | Use `mock-dom.mjs`; test IDB v1 -> v2 `'sessions'` deletion |
| `tests/test_insight_canvas_phase2.mjs` | Modify | Use `mock-dom.mjs`; remove `#canvas-card-count` assertions |
| `tests/test_insight_canvas_phase3.mjs` | Modify | Use `mock-dom.mjs`; check `agent.css`, by-ref Vega pins, Sankey `state` |
| `tests/test_auto_explore_deeplink.mjs` | Modify | Remove `refreshStrip` tests; update snapshot imports, Vega binding, rename tests |
| `tests/test_initial_view_columns.mjs` | Modify | Import `getInitialViewColumns` from `data-transform.js` |
| `tests/test_comprehensive.py` | Modify | Remove deleted pandas/Mermaid tool tests; add sandbox security/concurrency tests |
| `tests/test_agent.py` | Modify | Update imports/assertions for pruned `src/tools.py`; add `ReActAgent` & `/complete` tests |
| `static/style.css` | Delete | Replaced by `shell.css`, `studios.css`, `canvas.css`, `agent.css` |
| `static/js/jupyter-bridge.js` | Delete | Zero production callers or UI |
| `static/js/cohort-driver.js` | Delete | Broken event/filter wiring and unused Cohort HUD |
| `tests/test_cohort_driver.mjs` | Delete | Tests deleted `cohort-driver.js` |
| `tests/test_view_dag.mjs` | Delete | Tests deleted Cohort View DAG |

---

## Risks & Mitigations

* **IndexedDB `chat_history` Preservation (`storage-db.js`)**: Incrementing `DB_VERSION` to `2` deletes only `'sessions'` inside `onupgradeneeded` without touching `'chat_history'`. Adding `pendingOpenPromise` deduplication, a 3s `onblocked` timeout fallback, and a `VersionError` toast prevents stale tabs from blocking chat startup.
* **Legacy Session `.json` Compatibility**: Previously exported sessions may hold inline `spec.data.values` inside Vega cards and obsolete `sessionDAG` metadata. `CanvasManager` honors existing non-empty inline `values` on legacy cards while injecting active data for by-reference cards, and `restoreSessionState` ignores `session.sessionDAG`.
* **Subprocess Startup Latency (`src/sandbox.py`)**: Spawning an isolated Python `-I` process with `pandas`/`matplotlib`/`seaborn` targets `<1 s` cold-start overhead on macOS. Lazy heavy imports inside worker execution, `MPLBACKEND=Agg`, single-thread BLAS env vars, and `Semaphore(3)` bound memory and concurrency without sacrificing isolation.
