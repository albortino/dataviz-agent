"""Minimal deterministic layouts for matplotlib Axes.

Why: replaces ad-hoc spine/grid/title boilerplate that drifts across
turns. Pure matplotlib (+ optional seaborn despine); no new deps.
"""
from typing import Optional
from .theme import TOKENS


def _despine(ax) -> None:
    try:
        import seaborn as sns
        sns.despine(ax=ax, top=True, right=True, left=True, bottom=False)
    except Exception:
        for side in ("top", "right", "left"):
            if side in ax.spines:
                ax.spines[side].set_visible(False)
    if "bottom" in ax.spines:
        ax.spines["bottom"].set_color(TOKENS["text_muted"])
        ax.spines["bottom"].set_linewidth(0.8)


def _is_horizontal_bars(ax) -> bool:
    """Detect horizontal bar charts from Rectangle patch geometry."""
    try:
        patches = [p for p in ax.patches if "rectangle" in type(p).__name__.lower()]
        if len(patches) < 2:
            return False
        xs = [p.get_x() for p in patches]
        ys = [p.get_y() for p in patches]
        widths = [p.get_width() for p in patches]
        heights = [p.get_height() for p in patches]
        x_same = (max(xs) - min(xs)) < 1e-4
        y_same = (max(ys) - min(ys)) < 1e-4
        if x_same and not y_same:
            return True
        return (max(heights) - min(heights)) < 1e-4 and (max(widths) - min(widths)) >= 1e-4
    except Exception:
        return False


def _base_grid(ax, is_horizontal: bool = False) -> None:
    if is_horizontal:
        ax.xaxis.grid(True, color=TOKENS["grid_line"], linewidth=0.7, zorder=0)
        ax.yaxis.grid(False)
    else:
        ax.yaxis.grid(True, color=TOKENS["grid_line"], linewidth=0.7, zorder=0)
        ax.xaxis.grid(False)
    ax.set_axisbelow(True)
    ax.tick_params(colors=TOKENS["text_muted"], labelsize=8.5)
    # Subtly style existing axis labels without clearing them
    if ax.get_xlabel():
        ax.xaxis.label.set_color(TOKENS["text_muted"])
        ax.xaxis.label.set_fontsize(9)
    if ax.get_ylabel():
        ax.yaxis.label.set_color(TOKENS["text_muted"])
        ax.yaxis.label.set_fontsize(9)


def apply_clean_layout(ax, title: str, subtitle: str = "",
                       source: Optional[str] = None,
                       xlabel: Optional[str] = None,
                       ylabel: Optional[str] = None) -> None:
    """Neutral minimal layout: horizontal grid only, title + subtitle.

    Use for exploration summaries and general findings (mode=editorial
    or exploration). Title should state the takeaway, subtitle the
    units/aggregation/timeframe.
    """
    fig = ax.get_figure()
    fig.patch.set_facecolor(TOKENS["background"])
    ax.set_facecolor(TOKENS["background"])
    if xlabel is not None:
        ax.set_xlabel(xlabel)
    if ylabel is not None:
        ax.set_ylabel(ylabel)
    is_horiz = _is_horizontal_bars(ax)
    _despine(ax)
    _base_grid(ax, is_horizontal=is_horiz)
    if is_horiz:
        xmin, xmax = ax.get_xlim()
        if xmin >= 0:
            ax.set_xlim(0, xmax * 1.15 if xmax > 0 else xmax)
    else:
        ax.margins(x=0.15)
    # Clear any center/right titles to prevent double-title collisions
    ax.set_title("", loc="center")
    ax.set_title("", loc="right")
    if subtitle:
        # Pad title generously above subtitle (placed at 1.02)
        ax.set_title(title, loc="left", fontsize=13, fontweight="bold",
                     color=TOKENS["text_dark"], pad=38)
        ax.text(0.0, 1.025, subtitle, transform=ax.transAxes, fontsize=9.5,
                color=TOKENS["text_muted"], ha="left", va="bottom")
    else:
        ax.set_title(title, loc="left", fontsize=13, fontweight="bold",
                     color=TOKENS["text_dark"], pad=18)
    if source:
        fig.text(0.01, 0.01, f"Source: {source}", fontsize=8,
                 color=TOKENS["text_muted"], ha="left")


def apply_narrative_layout(ax, action_title: str, callout: str = "",
                           xlabel: Optional[str] = None,
                           ylabel: Optional[str] = None) -> None:
    """Decision-oriented layout: full-sentence title + callout.

    Use when the chart supports a recommendation (mode=narrative).
    action_title must be a complete sentence with a number
    (e.g. "Segment A drove 68% of margin despite fewer customers").
    callout is placed neatly below the action title to prevent data-mark collisions.
    """
    apply_clean_layout(ax, title=action_title, subtitle=callout, xlabel=xlabel, ylabel=ylabel)


def label_bars(ax, fmt: str = "%.1f", color: Optional[str] = None) -> None:
    """Annotate values directly at bar ends with safe padding and visible text color."""
    text_color = color or TOKENS["text_dark"]
    try:
        for c in ax.containers:
            ax.bar_label(c, fmt=fmt, padding=4, fontsize=8.5, color=text_color)
        ax.margins(x=0.12, y=0.12)
    except Exception:
        pass


def direct_label_last(ax) -> None:
    """Label each line at its last point; hides legend if it exists.

    Why: end-point labels remove eye travel between legend and lines.
    Skips unlabeled/internal and axhline/axvline reference lines.
    """
    try:
        labeled = 0
        for line in ax.get_lines():
            label = line.get_label() or ""
            if not label or label.startswith("_"):
                continue
            if line.get_transform() is not ax.transData:
                continue
            x, y = line.get_xdata(), line.get_ydata()
            if len(x) == 0:
                continue
            last_idx = None
            for i in range(len(x) - 1, -1, -1):
                try:
                    xv, yv = float(x[i]), float(y[i])
                    if xv == xv and yv == yv and abs(xv) != float("inf") and abs(yv) != float("inf"):
                        last_idx = i
                        break
                except (TypeError, ValueError):
                    continue
            if last_idx is None:
                continue
            ax.text(x[last_idx], y[last_idx], f" {label}",
                    color=line.get_color(), fontsize=8.5, va="center",
                    ha="left", clip_on=False)
            labeled += 1
        if labeled:
            xmin, xmax = ax.get_xlim()
            span = xmax - xmin
            if span > 0:
                ax.set_xlim(xmin, xmax + span * 0.12)
            leg = ax.get_legend()
            if leg is not None:
                leg.remove()
    except Exception:
        pass


def sort_bars(ax, axis: str = "x") -> None:
    """Sort bar patches and paired tick labels by value so rank order is explicit.

    Only affects axes with Rectangle patches (bar charts). No-op otherwise.
    """
    try:
        patches = [p for p in ax.patches if "rectangle" in type(p).__name__.lower()]
        if not patches:
            return
        if axis == "x":
            centers = [p.get_x() + p.get_width() / 2 for p in patches]
            raw_labels = [t.get_text() for t in ax.xaxis.get_ticklabels()]
            pairs = [
                (p, raw_labels[i] if i < len(raw_labels) else "")
                for i, p in enumerate(patches)
            ]
            ordered = sorted(pairs, key=lambda pair: pair[0].get_height())
            for i, (patch, _) in enumerate(ordered):
                patch.set_x(centers[i] - patch.get_width() / 2)
            ax.set_xticks(centers)
            ax.set_xticklabels([label for _, label in ordered])
        else:
            centers = [p.get_y() + p.get_height() / 2 for p in patches]
            raw_labels = [t.get_text() for t in ax.yaxis.get_ticklabels()]
            pairs = [
                (p, raw_labels[i] if i < len(raw_labels) else "")
                for i, p in enumerate(patches)
            ]
            ordered = sorted(pairs, key=lambda pair: pair[0].get_width())
            for i, (patch, _) in enumerate(ordered):
                patch.set_y(centers[i] - patch.get_height() / 2)
            ax.set_yticks(centers)
            ax.set_yticklabels([label for _, label in ordered])
    except Exception:
        pass
