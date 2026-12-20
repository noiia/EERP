# ADR-049: Diagram legends generated from the drawing's own encodings

## Context

The project diagrams encode meaning in color, outline, dash and shape: a red outline is a critical task,
a dashed orange arrow a link the dates no longer meet, a faded box a closed task. Until now each
diagram hand-wrote its legend as `{color, label}[]` next to the code that drew it, and the two drifted:
PERT listed "Closed" as a grey swatch while it drew closed boxes at half opacity, the Gantt had a legend
only inside its PDF (and only "Today"), OBS, PBS, RACI and the risk views had none. A color swatch alone
also says nothing to a reader who can't tell the colors apart, nor *why* a line is red.

## Decision

Every diagram declares its **encodings** once, in `core-front/packages/core-front/src/views/legend/legend.ts`,
and both the drawing and the legend read them.

```mermaid
flowchart LR
    E["Encodings (legend.ts)<br/>label · reason · mark(theme)"] -->|markOf| R["Renderer<br/>(bars, arrows, boxes)"]
    E -->|legendItems| L["Legend rows"]
    R -->|present keys| L
    L --> P["LegendPanel (screen)"]
    L --> B["LegendBlock (inside the PNG / SVG / PDF capture)"]
```

- **An encoding** is `{label, reason?, mark(theme)}`: the msgid shown, the rule behind it with its threshold
  when computed ("zero total slack", "criticity 5 to 12", "deadline within {n} days"), and the mark — shape
  (`box`, `bar`, `line`, `diamond`, `text`), color, outline, width, dash, arrow, opacity, text.
- **Renderers draw with `markOf(defs, key, theme)`**, never a literal of their own, so the legend cannot show
  a color the diagram doesn't use.
- **`LEGENDS: Record<DisplayMode, Encodings | null>`** registers every display mode: `null` is an explicit
  "no legend" (list and kanban are not diagrams; graph tiles and insights charts draw their own data
  legends). A new display mode fails to compile until it is added, and `legend.test.ts` fails if a mode is
  missing or a diagram mode has no encodings.
- **Only what the view draws is listed**: each renderer passes the keys present (a critical link, a broken
  one, a lag…); the user's **Show all** lists every entry. Data-driven rows — color groups and project zones —
  come as `extra` items (`colorGroupItems`, fed by `useRecordColors`' `groups`; `zoneLegendItems`, [ADR-050](ADR-050-project-zones.md)).
- **Never color alone**: a state drawn in color also has an outline, a dash (a broken Gantt link is dashed),
  a shape or a text, and the legend repeats it.
- **One panel** (`legend-view.tsx`): collapsible from a keyboard-reachable header button, "Show all", and a
  corner (top/bottom × left/right). Those three are per-user preferences in `useUiStore.legend`, shared by
  every diagram. On a React Flow canvas it floats over the chosen corner; elsewhere `LegendFrame` puts it
  above or below the diagram.
- **Exports include it**: for the capture, each diagram draws an always-open `LegendBlock` *inside* the
  element it exports (a `ViewportPortal` under the boxes on a canvas, a grid row or table caption elsewhere),
  so PNG, SVG and PDF all carry the same legend. Marks are plain HTML boxes, not nested `<svg>`, for the reason
  the Gantt arrows are (ADR-039 § Export). The PDF no longer draws a swatch row of its own.

| Display mode | Encodings | What it explains |
|---|---|---|
| gantt (timeline, roadmap) | `GANTT` | task bar, critical task, baseline, today, dependency, FS/SS/FF/SF, lag, link not met, milestone reached/late/upcoming, color groups |
| pert | `PERT` | task, critical task, critical path vs other dependencies, link types, lag, no estimate, closed, note, color groups |
| wbs | `WBS` | task, group, subtask link, folded branch, milestone tile (and empty), color groups |
| obs, pbs | `OBS`, `PBS` | box and hierarchy link; PBS progress and "no task produces this" |
| risk | `RISK` | low/medium/high bands with their criticity cut-offs, not scored, Ishikawa effect and categories |
| matrix | `MATRIX` | Eisenhower quadrants and their criteria, RACI roles, computed roles, no accountable, DSM cells |

## How to use it

A new diagram (or a new mark in one):

1. Add its encodings to `legend.ts` (labels and reasons are msgids: add them to `apps/shell/i18n/shell.pot`
   and `fr.po` — the test checks every one has a French translation in some catalog).
2. Draw with `markOf(MY_DEFS, 'my.key', theme)`.
3. Register the display mode in `LEGENDS`.
4. Compute the keys present and render `LegendFrame` (or pass `legend={{ defs, present, extra }}` to
   `DiagramCanvas`), and a `LegendBlock` inside the captured element while exporting.

## Consequences

- Changing a diagram's color is one edit, and its legend follows.
- Legends now take room on screen; the panel folds and the choice is remembered.

## Pitfalls

- A hook can't follow an early return: compute the legend before `if (!rows) return …` (`useLegend`), or hand
  `DiagramCanvas` the spec and let it build the rows.
- A mark drawn from the theme by name (`'error.main'`) bypasses the encodings: use `markOf`.
- The DSM lists "Depends on" whenever it has tasks, even with no link (its links are read inside the grid).
- The PBS progress bar moved from the graph palette's first color to the theme's primary, so legend and bar agree.
