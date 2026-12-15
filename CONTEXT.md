# dataviz-agent — Context & Architecture Glossary

Shared vocabulary for domain concepts, existing modules, and target architecture seams.

---

## Architecture Vocabulary

| Term | Meaning |
| :--- | :--- |
| **module** | A self-contained code grouping with one clear responsibility and an explicit public surface (`file` or cohesive class). |
| **interface** | The public methods, arguments, events, and return shapes exposed by a module to callers. |
| **implementation** | The internal code, state, and helpers hidden behind a module's interface. |
| **depth / deep** | A module whose narrow interface hides rich, non-trivial implementation logic. |
| **shallow** | A module whose interface is nearly as complex as its implementation, offering low leverage. |
| **seam** | A narrow, explicit hand-off point separating distinct modules or runtime domains. |
| **adapter** | A thin translation implementation behind a seam (such as OpenAI, Azure, or Anthropic provider transports). |
| **leverage** | How many call sites or behaviors are served through a single shared interface. |
| **locality** | Keeping knowledge of an engine's internal data layout confined to the single module that owns it. |

---

## Domain Concepts

| Term | Definition |
| :--- | :--- |
| **Active Dataset** | The authoritative tabular dataset in DuckDB-Wasm (single root `dataset` table), mirrored once as a JS row array for in-browser visual engines (`LineUp`, `Graphic-Walker`, `Vega`). |
| **Data View** | The modal editor (`DataViewManager`, `static/js/data-view-table.js`) that stages column renames, casts, drops, and derived formulas in a temporary `staging_data` table before committing atomically to the Active Dataset. |
| **Insight Canvas** | The spatial 2D storyboard (`CanvasManager`, `static/js/canvas.js`) holding pinned charts, Python plots, markdown insights, sticky text notes, and **View-Links**. |
| **View-Link** | A bookmark card (`type: 'view-link'`) on Insight Canvas capturing a `Table` or `Explorer` visual state with summary chips, serialized state, and optional preview rows. |
| **Visual Studio** | One of the six interactive visual engines in the workbench: `LineUp` (Table), `Graphic-Walker` (Explorer), `Vega` (Vega-Lite), `Mermaid`, `Sankey`, and `SandDance` (Particles). |
| **AI Copilot** | The conversational analysis assistant spanning `AgentManager` (`static/js/agent.js`), browser-direct execution (`static/js/browser-agent.js`), and server-side `ReActAgent` (`src/agent.py`). |
| **Agent Skills** | Toggleable analytical skill presets managed by `static/js/agent-skills.js` and `src/agent_skills.py` (`dataviz`, `data-audit`, `executive-narrative`, `predictive-forecast`, `auto-explore`). |
| **Auto-Explore** | The background storyboard generator (`AutoExploreController`, `static/js/auto-explore.js`) that profiles the Active Dataset and publishes multi-card summaries to Insight Canvas. |
| **ReportExporter** | The markdown export helper (`static/js/report-exporter.js`) that compiles schema, summary statistics, and pinned insights into `REPORT.md`. |
| **Quick Tour** | The interactive walkthrough overlay (`TutorialOverlay`, `static/js/tutorial.js`) introducing header controls, Visual Studios, Insight Canvas, and AI Copilot settings. |
| **vizkit** | The internal Python charting and linting package (`src/vizkit`) providing `VK_*` palette/style tokens, layout helpers, and figure inspection rules (`vizkit.linter.inspect`). |

*(Note: The legacy DuckDB Cohort View DAG — `createCohortView`, `switchActiveView`, `viewRegistry`, `sessionDAG`, `CohortDriverEngine` — is unreferenced in active workflows and scheduled for deletion.)*

---

## Modules & Seams

### `Workbench State` (`static/js/workbench-state.js`, Target)
Pure data and DuckDB mutation module owning the single Active Dataset snapshot (`_records`, `_datasetName`). Exposes `createWorkbenchState`, `replaceDataset`, `commitColumnExpression`, `commitStagingTable`, `getSnapshot`, `getDatasetName`, and `getLiveColumns`. Contains zero DOM toast rendering and zero view-routing logic.

### `Inspector Drawer` (`setupInspectorDrawer()` in `static/main.js`, Target)
Single 4-tab drawer (`Session | Model | Skills | Docs`) toggled from the top-right header button (`#workspace-dropdown-btn`). Hosts `Export Memo (REPORT.md)` under `Session` and `Quick Tour` under `Docs`. The top-left **Data** dropdown stays independent for `Load / Change Data`, `Try Demo Data`, `Transform & Edit Columns`, and `Reset Dataset`.

### `Studio Utilities & Panel Map` (`static/js/studio-utils.js`)
Shared studio helpers module owning canonical `isInternalColumn`, `escapeHtml`, DOM-safe `populateColumnSelects`, `bindSidebarToggle`, single workspace `showToast`, declarative `STUDIO_PANELS` sync helpers, SVG/clipboard exports, and `fetchAiDiagram`. Pure column-type inference (`getInitialViewColumns`) lives in `static/js/data-transform.js`.

### `Studio Snapshot` (Seam across `static/js/lineup.js` and `static/js/graphic-walker.js`, Target)
Per-engine snapshot seam preserving locality for engine internals (`type@col` descriptors and `col14` IDs inside `lineup.js`; `GW_SHELF_KEYS`, `GW_SYNTHETIC_FIDS`, `storeRef`, and `pendingSpec` inside `graphic-walker.js`). Exports pure engine helpers (`summarizeLineupDump`, `extractLineupColumns`, `rewriteLineupColumn`; `summarizeExplorerState`, `compileExplorerIntent`, `extractExplorerColumns`, `rewriteExplorerColumn`) alongside instance methods (`dumpState`/`restore`/`applyIntentActions` on `LineUpManager`; `exportState`/`importState`/`prepareSpecBeforeMount` on `GraphicWalkerManager`). `SankeyManager` pins `type: 'sankey'` cards carrying `{ svgString, state }`.

### `View-Link Router` (`static/js/deep-link.js`)
Cross-view bookmark routing module that captures, validates, rewrites column renames, and hydrates **View-Links** via the `Studio Snapshot` seam, and validates/rewrites column references across `view-link`, `vega`, and `sankey` cards on `Insight Canvas`.

### `LLM Settings & Browser Transport` (`static/js/settings.js` + `static/js/browser-agent.js`)
Credential and routing configuration (`getLlmConfig`, `saveLlmConfig`) in `static/js/settings.js`, paired with browser-direct transport adapters (`isAzureEndpoint`, `isAnthropicEndpoint`, `validateBrowserDirectConnection`, `generateBrowserCompletion`, `executeBrowserTool`, `runBrowserDirectAgent`) in `static/js/browser-agent.js`.

### `Python Sandbox` (`src/sandbox.py`, Target)
Single-file subprocess-per-run execution module (`if __name__ == "__main__":`) invoked by `POST /execute_code` and `execute_python_code`. Enforces AST frame/format/eval guards, scrubbed worker environment (`LLM_API_KEY` omitted), strict `src.vizkit`-only internal import allowlisting, `threading.Semaphore` concurrency limits, process-group timeout termination, and `orient="table"` DataFrame IPC.
