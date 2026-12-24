# ADR-050: Project zones: named date ranges behind the time-based views

## Context

A plan reads better when the periods that shape it are visible on it: a phase, a holiday, the weeks a
manager is away at school. Until now a project could only carry such periods as free text, so the
Gantt, the roadmap and the PERT showed bars with no hint of why a gap or a slip happens where it does.

## Decision

A project owns **zones**: named, colored date ranges stored in `project_zone` and drawn by the engine
behind every view that has a time axis.

```mermaid
flowchart LR
    Z[("project_zone<br/>name · date_start · date_end (included)<br/>color · kind · sequence")] -->|"zones descriptor key"| U["useZones (one read per pinned project)"]
    U --> G["Gantt timeline: full-height band + title row"]
    U --> R["Roadmap: band behind the milestone line"]
    U --> P["PERT: rounded region around the boxes whose dates overlap"]
    U --> L["Legend: one row per zone name"]
```

- **Table** (`core/modules/project`, generic CRUD, same row scope as the project's other children):
  `name` (≤ 200), `description` (≤ 2000), `date_start` / `date_end` (`TIMESTAMPTZ`, read as days; the end
  day is **included**), `color`, `kind` (`info` default, `phase`, `unavailability`), `sequence` (a new
  zone goes last). Writes are the project manager's or an admin's (403 otherwise), like OBS boxes;
  deleting or restoring the project carries its zones. Two rows may share a name: one zone, several
  ranges (the legend lists the name once).
- **Color**: a token of a fixed pastel palette (`rose`, `peach`, `sand`, `mint`, `sky` (default),
  `lavender`, `lilac`, `sage`, `aqua`, `stone`), or a custom `#rrggbb`. A zone's title is always dark
  text on its solid color, so Go refuses (422) a custom color under which that text falls below WCAG
  AA (4.5:1); every token passes. The list lives in Go (`ZonePalette`, `zone.go`) and in the engine
  (`views/zone-palette.ts`); a test fails if they differ.
- **Picker**: the `text/pastel` widget shows the swatches (a radio group) and a custom-color field
  that refuses dark colors, so a user cannot pick a color the server would reject.
- **Drawing**: the descriptor key `zones` (`ZonesConfig`: entity, scope, start/end, label, color,
  kind fields) turns the zones on for a list. Bands are translucent so overlapping zones blend, and the
  titles of overlapping zones take alternate lanes. An `unavailability` is hatched too, so it never
  relies on color alone. On the PERT a zone surrounds the boxes whose earliest start/finish overlap it
  (none on a dependency cycle). Bands and regions never take pointer events, and they are part of the
  captured element, so PNG/SVG/PDF exports carry them.
- **Visibility**: a *Zones* toolbar toggle on the Gantt, roadmap and PERT, kept per user
  (`useUiStore.zonesHidden`).
- **Legend**: zones are data rows of the diagram legend ([ADR-049](ADR-049-diagram-legends.md)): their
  pastel mark, and "Zone: <kind>" as the reason.

## How to use it

Open a project, *Zones* tab: add a zone with a name, its first and last day, a kind and a color. Its
band appears on the task list's Gantt, roadmap and PERT while that project is pinned. Another module
draws its own ranges by declaring `zones` in its list's `viewModeDefaults`.

## Consequences

- Zones are decoration: they don't move the schedule. Feeding `unavailability` zones to the critical
  path method as non-working days is a separate, flagged change.
- A zone read the server refuses draws nothing (like the milestones), it never blocks the Gantt.

## Pitfalls

- Dates are read as days from their `YYYY-MM-DD` prefix, never converted from an instant, so a zone
  shows on the same days in every time zone. Write them as plain dates.
- The roadmap's span stretches to hold every zone, so a far zone squeezes the milestones together.
- Adding a palette token means changing `zone.go` and `zone-palette.ts` together (the test checks it)
  and adding its label to the shell catalogs.
