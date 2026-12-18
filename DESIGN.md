# dataviz-agent — Design Guide

Single source of truth for CSS values: [variables.css](file:///Users/matsschneider/Documents/Ideas/dataviz-agent/static/variables.css). Reference variable names here; do not hardcode hex values in specs or new component rules.

## Surface & Theme Policy

- **UI chrome:** Light/white only (`--c-canvas`, `--c-raised`, `--c-surface`). No dark-mode app shell.
- **Chart canvases:** Okabe-Ito is the default data palette (`--chart-single`, `--chart-highlight`, plus `CHART_CATEGORICAL` in `studio-utils.js`). User-selectable chart themes (including dark chart canvases in Vega/Mermaid) are allowed inside the visualization frame.

## Live Tokens (`static/variables.css`)

| Category | Tokens | Usage |
|---|---|---|
| Surfaces | `--c-canvas`, `--c-raised`, `--c-surface` | App bg, elevated sidebar bg, cards/inputs/menus |
| Borders | `--c-border`, `--c-border-strong` | Hairline separators, active/focused borders |
| Text | `--c-ink`, `--c-muted`, `--c-faint` | Primary text, secondary/icons, placeholders & disabled only |
| Interactive | `--c-primary`, `--c-primary-hover`, `--c-primary-soft`, `--color-primary-glow`, `--color-secondary-hover` | Primary actions, active states, focus rings, soft icon/select tints |
| Semantic | `--c-success` / `--c-success-bg` / `--color-success-border`, `--c-warn` / `--c-warn-bg` / `--color-warning-border`, `--c-danger` / `--c-danger-bg` / `--color-danger-border`, `--color-info-bg` / `--color-info-text` | Status chips, notices, validation, errors |
| Chart badges | `--badge-vega-border`, `--badge-mermaid`, `--badge-mermaid-bg` | Currently defined studio badges only |
| Chart defaults | `--chart-single`, `--chart-highlight` | Default single-series fill and highlight accent |
| Typography | `--font-sans`, `--font-mono`, `--fs-12`, `--fs-13`, `--fs-14`, `--fs-16`, `--fs-20`, `--fw-med`, `--fw-semi` | UI and code text (`400` normal is un-tokenized) |
| Spacing | `--s1`, `--s2`, `--s3`, `--s4` | `4 / 8 / 12 / 16px` layout rhythm |
| Sizing | `--h-sm`, `--h-md`, `--pane-header-h`, `--header-h`, `--sidebar-width-sm`, `--sidebar-width-lg` | Utility buttons, standard controls, pane headers, top bar, sidebars |
| Radii | `--r-sm`, `--r-md`, `--r-full` | Utility controls/tags, cards/inputs/menus, pills |
| Elevation | `--shadow-sm`, `--shadow-pop` | Hover/dropdown lift, floating overlays/modals |
| Motion | `--transition-fast`, `--transition-base`, `--ease-out-cubic` | Micro-interactions (`<=120ms`), panel/menu transitions (`<=180ms`) |

## Layout & Component Standards

### Panel Headers (`Syntax | Controls | AI Copilot`)
- Height: `--pane-header-h` (`42px`), sticky top, `--c-surface` background, `1px solid --c-border` bottom border.
- Leading icon: `22×22px`, `--r-sm`, `--c-primary-soft` background, `--c-primary` icon.
- Title: title-case, `--fs-13`, `--fw-semi`, `--c-ink` (not uppercase).
- Action buttons: `26×26px` transparent ghost buttons (`--r-sm`); `--c-raised` + `--c-border` on hover.

### Form & Inspector Controls
- Standard `<select>` / `<input>`: full sidebar width, `--c-surface`, `1px solid --c-border`, `--r-md`.
- Primary **Chart Type** selector: tint **only** the `<select>` field (`--c-primary-soft` fill, `--badge-vega-border`-family blue border, `--fw-semi`, `36px` height). Do not wrap in a tinted outer box.
- Hide controls that do not apply to the active chart preset instead of leaving dead switches visible.
- Group secondary options inside `<details class="studio-config-details">` accordions separated by `1px solid --c-border` dividers.

### Buttons & Dropdowns
- Default button: `--r-full`, `--h-md`, `--c-raised`, `--c-border-strong`; hover switches to `--c-surface` + `--shadow-sm`.
- Primary button: `--c-primary` fill, white text; `--c-primary-hover` on hover.
- Dropdown menus: `--c-surface`, `--r-md`, `--shadow-pop`, hover row highlight without transform.

### Notices, Loading & Empty States
- Empty state: centered muted icon + single short instruction in `--c-muted`.
- Truncation / data notice: non-blocking inline banner using `--c-warn-bg` / `--c-warn` / `--color-warning-border` (never silent data drops).
- Errors: inline `--c-danger-bg` / `--c-danger` / `--color-danger-border` notice; avoid blocking `alert()` / `prompt()`.
- Loading: skeleton shimmer (`linear-gradient`) is permitted for async chart/table placeholders only.
- Stale Canvas cards: explicit warning badge when source columns or dataset changed.

### Insight Canvas
- Background: `--c-canvas` with dot-grid pattern.
- Cards, notes, and view-links: flat `--c-surface` with `1px solid --c-border` (`--r-md`); `--shadow-sm` only when selected/dragged.
- Floating dock: `--c-surface` pill (`--r-full`) with `--shadow-pop`.

### Responsive & Resizable Panes
- Left/right sidebars collapse automatically on narrow viewports (`< 900px`).
- Resizable `.syntax-sidebar` panes default to `--sidebar-width-lg`, clamp between `200px` and `min(720px, 55vw)`, persist width in `localStorage`, and reset on double-click.
- Never add fixed `min-width` values that force horizontal scroll on small viewports.

### Z-Index Layer Scale
1. Base canvas & chart content (`0–10`)
2. Sticky pane headers (`3`)
3. Syntax resize handle (`20`)
4. Popovers & dropdown menus (`50–100`)
5. Floating toasts (`200+`)
6. Modals & backdrop overlays (`500+`)

### Accessibility
- Use `--c-faint` strictly for placeholders, carets, and disabled states — never readable body or label text.
- Interactive controls must expose a visible `:focus-visible` ring (`--c-primary` / `--color-primary-glow`).
- Icon-only buttons require `title` and `aria-label`.
- Avoid animations over `300ms` on non-modal UI; respect `prefers-reduced-motion`.

## Never Do
- Decorative gradients on UI chrome (loading shimmer and canvas dot-grid excepted).
- `backdrop-filter: blur(...)` on flat inline panes (allowed only on modal/overlay backdrops).
- Emojis as UI icons (use Font Awesome or inline SVG).
- Drop shadows on flat rows, cards, or toolbar buttons.
- Speculative UI controls with no active behavior.
