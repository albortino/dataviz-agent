# dataviz-agent — Design Guide

> Reference this file before writing any UI code. When in doubt: subtract, don't add.

## Aesthetic Identity

**Clean analytical tool.** Think: Tableau Public, Observable, Linear — not a consumer app.  
Data is the hero. Chrome (UI around the data) must disappear.

## Typography

| Role | Token | Value |
|---|---|---|
| Body / UI | `--font-sans` | Inter → system-ui → -apple-system |
| Code / values | `--font-mono` | SFMono-Regular → JetBrains Mono → Consolas |
| Base size | `--fs-14` | 0.875rem |
| Muted | `--fs-13` | 0.8125rem |
| Labels/caps | `--fs-12` | 0.75rem |

Font weights: `--fw-reg` (400) for body, `--fw-med` (500) for labels/controls, `--fw-semi` (600) for headings and active states only.

## Color Palette

### Surface hierarchy (light only)
| Token | Value | Usage |
|---|---|---|
| `--c-canvas` | `#f1f5f9` | App background |
| `--c-raised` | `#f8fafc` | Slightly elevated (sidebar bg) |
| `--c-surface` | `#ffffff` | Cards, dropdowns, inputs |
| `--c-border` | `#e2e8f0` | Default borders |
| `--c-border-strong` | `#cbd5e1` | Active/focused borders |

### Text
| Token | Usage |
|---|---|
| `--c-ink` (#0f172a) | Primary text |
| `--c-muted` (#475569) | Secondary text, icons, labels |
| `--c-faint` (#94a3b8) | Placeholder, disabled, carets |

### Interactive
| Token | Usage |
|---|---|
| `--c-primary` (#2563eb) | Primary action, active state, links |
| `--c-primary-hover` (#1d4ed8) | Hover on primary |
| `--c-primary-soft` (#eff6ff) | Soft background behind primary elements |

### Semantic
| State | Foreground | Background |
|---|---|---|
| Success | `--c-success` (#15803d) | `--c-success-bg` (#f0fdf4) |
| Warning | `--c-warn` (#92400e) | `--c-warn-bg` (#fffbeb) |
| Danger | `--c-danger` (#b91c1c) | `--c-danger-bg` (#fef2f2) |

### Chart palette (Okabe-Ito, colorblind-safe)
```
#0072B2  #D55E00  #009E73  #CC79A7  #56B4E9  #E69F00  #999999
```
Single-series default: `--chart-single` (#0072B2). Highlight: `--chart-highlight` (#D55E00).

## Spacing & Sizing

| Token | Value | Use |
|---|---|---|
| `--s1` | 4px | Tight gap (icon + label) |
| `--s2` | 8px | Default gap within components |
| `--s3` | 12px | Padding in compact elements |
| `--s4` | 16px | Section padding |
| `--s6` | 24px | Between sections |
| `--h-sm` | 30px | Small controls (utility buttons) |
| `--h-md` | 34px | Standard controls |
| `--header-h` | 52px | Fixed header height |

## Border Radius

| Token | Value | Use |
|---|---|---|
| `--r-sm` | 6px | Utility buttons, tags |
| `--r-md` | 8px | Dropdowns, cards |
| `--r-full` | 9999px | Pills, main buttons |

## Shadows

- `--shadow-sm`: subtle lift for dropdowns, hover states
- `--shadow-pop`: for modal/floating surfaces only
- **No decorative shadows** on flat surfaces

## Motion

- `--transition-fast`: 120ms ease — micro-interactions (icon color change)
- `--transition-base`: 180ms cubic-bezier(.4,0,.2,1) — layout transitions (dropdowns, expand)
- **No bounce, no spring, no dramatic easing** — data tools feel precise, not playful

## Component Conventions

### Buttons
- Default: pill shape (`--r-full`), `--c-raised` background, `--c-border-strong` border, `--h-md` height
- Primary: `--c-primary` fill, white text, same pill shape
- Hover: white background + `--shadow-sm` on secondary; `--c-primary-hover` on primary
- **No gradients. No glows. No shadows on flat-state buttons.**

### Dropdowns
- Background: `--c-surface` with `--shadow-pop`
- Items: transparent by default; `#eef3f9` on hover; no transform on hover
- Icon boxes: 36×36px, `--c-canvas` background, `--r-md`
- Animate: `dropdownFadeIn` — opacity + 6px translateY, 150ms

### Sidebar
- Width: `--sidebar-width-sm` (270px) / `--sidebar-width-md` (320px) / `--sidebar-width-lg` (340px)
- Right drawer: `--drawer-width` (480px)
- Background: `--c-raised`
- Borders: 1px `--c-border` separators only

### Badges (chart-type pills)
Each chart type has its own named color set. Do not invent new badge colors — use the existing `--badge-*` tokens.

## Never Do

- ❌ Gradients on UI elements (backgrounds, buttons, headers)
- ❌ Emojis as icons — use Font Awesome or SVG
- ❌ Speculative UI (save-as-template, share button, export presets) unless explicitly requested
- ❌ Glass/blur effects (`--glass-blur: none` is intentional)
- ❌ AI glow effects (`--ai-glow: none` is intentional)
- ❌ Drop shadows on table rows or list items
- ❌ Color outside the chart palette for data series
- ❌ Animations > 300ms on non-modal elements
- ❌ Min-width constraints that break narrow viewports

## Design References

When uncertain, ask: "Does this look like it belongs in **Tableau Public** or **Observable**?"  
If it looks more like a marketing page, strip it back.

