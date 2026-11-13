# Manual Verification Guide: Offline Visual Workbench & Copilot

This guide outlines end-to-end manual verification procedures for the refactored visual workbench on branch `workbench-refactor`.

---

## 1. Environment Setup & Launch

1. Start the application backend server:
   ```bash
   ./start.sh
   # Or manually:
   # source .venv/bin/activate && uvicorn src.main:app --host localhost --port 8000 --reload
   ```
2. Open Chrome, Edge, or Safari at `http://localhost:8000`.
3. Open Developer Tools (`F12` or `Cmd + Option + I`) and switch to the **Console** tab to monitor DuckDB-Wasm and event emissions.

---

## 2. Test Scenario 1: Data Ingestion & Virtualized LineUp Landing

### Goal
Verify that loading data immediately defaults to LineUp with DOM virtualization and zero reflow lag.

### Steps
1. In the header bar, click **Data** -> **Try Demo Data** (or upload a CSV with >10,000 rows).
2. **Verify View Switching:**
   - The workbench must immediately activate the **Table (LineUp)** tab.
   - The table must render instantly without browser freeze.
3. **Verify DOM Virtualization:**
   - In DevTools **Elements** panel, inspect the `#lineup-root` container.
   - Scroll through rows. Confirm that only ~30 visible row nodes exist in the DOM regardless of total record count.
4. **Verify Batch Sorting & Transactions:**
   - Click a numeric column header (e.g. `budget_k` or `salary`) to sort.
   - Confirm sorting happens in place with zero horizontal stutter or scroll reset.

---

## 3. Test Scenario 2: SandDance 3D Particles & Zero-Silent-Sampling Load Indicator

### Goal
Verify particle unit visualization, selection broadcasting, and hardware load warnings without silent downsampling.

### Steps
1. Click **Particles** (`#show-sanddance-btn`) in the top navigation.
2. Verify all records render as individual particles (1 particle = 1 row).
3. **Selection Broadcasting:**
   - Use the selection tool (drag a box or lasso across a group of particles).
   - Confirm a floating Copilot button appears at the bottom-right of the screen (`#copilot-floating-toggle`).
   - Confirm the Floating Copilot HUD (`#copilot-floating-hud`) expands showing the cohort analysis.
4. **Hardware Load Indicator (Large Datasets):**
   - On datasets with $\ge 100,000$ rows, check the top-left of the canvas.
   - If frame rendering exceeds $45\text{ms}$, `#sanddance-gpu-indicator` displays `High GPU Load (<ms>ms, <N> points)`.
   - Confirm all rows are retained and no silent row sampling occurred.

---

## 4. Test Scenario 3: In-Browser Cohort Driver Explainer & HUD Actions

### Goal
Verify single-pass Cohen's $d$ and TVD driver calculations and action buttons.

### Steps
1. Select a sub-cluster in SandDance or apply a filter.
2. In the **Top Cohort Drivers** card:
   - Check that numerical columns display Cohen's $d$ effect sizes (e.g., `+2.40σ, large effect`).
   - Check that categorical columns display overrepresentation percentages (e.g., `department = "Engineering" (80% vs 20%)`).
3. **Test `[Branch Session]` Button:**
   - Click `Branch Session`.
   - Confirm prompt/alert confirms creation of `v_cohort_<timestamp>`.
   - In DevTools console, verify `duckdbEngine.viewRegistry` contains the new virtual view with parent lineage.
4. **Test `[Pin to Canvas]` Button:**
   - Click `Pin to Canvas`.
   - Switch to the **Canvas** tab.
   - Verify a new Markdown card titled `Cohort Drivers (<N> items)` is mounted on the infinite canvas with verbatim effect sizes.
5. **Test `[Filter Table]` Button:**
   - Click `Filter Table`.
   - Confirm immediate view transition to **Table (LineUp)**.

---

## 5. Test Scenario 4: Graphic-Walker Shelf Isolation

### Goal
Verify that Graphic-Walker shelves remain strictly under human control and are decoupled from automated AI mutations.

### Steps
1. Click **Explorer** (`#show-graphicwalker-btn`).
2. Drag a measure into the Rows shelf and a dimension into the Columns shelf.
3. Open the AI Agent sidebar or trigger a cohort branch.
4. Verify that the measure/dimension shelves remain intact and are never overwritten or cleared by the agent.

---

## 6. Test Scenario 5: Analytical Memo Hand-Off (`REPORT.md`)

### Goal
Verify generation and direct browser download of the analytical hand-off memo for external coding assistants (Cursor, Antigravity, Claude Code).

### Steps
1. Click the **Workspace** icon (sliders) in the top-right header.
2. Click **Export Memo (REPORT.md)** (`#export-report-btn`).
3. Confirm a file named `REPORT-<YYYY-MM-DD>.md` downloads immediately.
4. Open the downloaded file in a text editor and verify:
   - **Section 1: BLUF (Bottom Line Up Front)** summary.
   - **Section 2: Data Dictionary** table with Column, Type, Null Count, and Distinct Count.
   - **Section 3: SQL View Lineage DAG** showing exact `CREATE VIEW ... AS SELECT * FROM ... WHERE ...` statements.
   - **Section 4: Statistically Significant Cohort Drivers** with Cohen's $d$ and distribution shift percentages.
   - **Section 6: Pre-Composed Prompt for Coding Assistant** formatted in a ready-to-copy code block.

---

## 7. Test Scenario 6: Reset & State Cleanup

### Goal
Verify complete cleanup of state on dataset reset.

### Steps
1. In the header bar, click **Data** -> **Reset Dataset**.
2. Confirm the reset dialog.
3. Verify:
   - Visual stage returns to the initial Welcome / Empty state container.
   - Floating Copilot toggle and HUD are hidden.
   - `Export Memo` button is disabled.
   - DuckDB in-memory tables and view registry are cleared.

---

## Summary Checklist

| # | Feature / Path | Expected Result | Pass / Fail |
|---|---|---|---|
| 1 | Data Load | Immediate landing on LineUp table | [ ] |
| 2 | LineUp Virtualization | ~30 DOM rows rendered regardless of total row count | [ ] |
| 3 | SandDance Selection | Floating HUD appears with top Cohen's $d$ / TVD drivers | [ ] |
| 4 | SandDance Performance | GPU badge displayed on high load, zero silent downsampling | [ ] |
| 5 | Branch Session Action | Zero-memory virtual view created in DuckDB DAG | [ ] |
| 6 | Pin to Canvas Action | Finding card mounted on Insight Canvas | [ ] |
| 7 | Graphic-Walker Shelves | Untouched by AI mutations; user-configured shelves preserved | [ ] |
| 8 | Workspace Export | `REPORT.md` downloaded with SQL lineage & coding prompt | [ ] |
| 9 | Dataset Reset | Clean reset to empty state, HUD hidden, engines cleared | [ ] |
