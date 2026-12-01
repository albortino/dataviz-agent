# Ideas

- [ ] Use [Gramener Visual Vocabulary Vega](https://gramener.github.io/visual-vocabulary-vega/) as a skill description for Vega charts (each subpage as a resource, added in `agent-skill` branch), plus add chart descriptions based on [FT Visual Vocabulary](https://ft-interactive.github.io/visual-vocabulary/).
- [ ] Implement [from Data to Viz](https://www.data-to-viz.com) as chart descriptions stored as JSON, and test results with and without the skills.
- [ ] Focus naming: make the charting experience accessible for everyone ("be your own Data Scientist").
- [ ] Allow background data edits (filter, add new columns, or extract values out of columns).
- [ ] "Overview first, zoom and filter, then details-on-demand" tutorial; link to B. Shneiderman, "The eyes have it: a task by data type taxonomy for information visualizations," [doi:10.1109/VL.1996.545307](https://doi.org/10.1109/VL.1996.545307).
- [ ] **MCP Server / External Agent Harness Pivot**: Evaluate replacing the built-in FastAPI LLM proxy (`src/agent.py` + `/chat`) with an explicit workbench MCP server / command protocol (or browser-direct-only static app) so any external safe agent harness can drive DuckDB-Wasm, Visual Studios, and Insight Canvas directly. Resolve before pivoting: (1) CORS-restricted LLM providers such as DeepSeek when running browser-direct, (2) zero-config hosted server keys (`LLM_API_KEY` on `dataviz.mooo.com`), and (3) optional Python compute / ML execution seam (`/execute_code` vs Pyodide/external compute).
