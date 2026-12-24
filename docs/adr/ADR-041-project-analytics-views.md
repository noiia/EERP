# ADR-041: Project analytics & planning views

Status: accepted · 2026-11-17 · Epic: noiia/EERP#41

## Context

The Project app stores the plan (tasks, dates, planned hours) and the actuals
(timesheets) but never puts them side by side: a manager can see a task's spent
hours, but not the project's earned value, its burndown, where the critical path
runs, who is over capacity, or how the risks' criticity has moved. Those answers
today live in spreadsheets rebuilt by hand next to the ERP.

The epic adds, on top of the existing task lists and the Risk mode, an
**Insights** mode (earned value, burndown, schedule variance, capacity,
workload, portfolio) and a **Matrices** mode (Eisenhower, RACI, design-structure
matrix), plus a PBS deliverables view and the schedule baselines to compare
against. Every new figure is derived from the rows the app already owns; no
new capture, so the existing triggers and write rules keep the source data
consistent.

## Decision

### closed_at, stage history and risk history (WP1)

The analytics views need two facts the app never stored: when a task actually
closed, and how its scores and positions moved over time. Rather than recompute
them from snapshots or infer them from `updated_at`, the truth is written once,
by the same Postgres triggers that already own the aggregates (`migrate.go`):

- **`project_task.closed_at`** (TIMESTAMPTZ, read-only on the API): the moment
  the task moved into a closed stage; moving back to an open stage clears it.
  Kept by the very trigger that mirrors `closed` from the stage, so the two can
  never disagree. `Migrate` backfills it for tasks already closed (their last
  `updated_at`), idempotently.
- **`project_task_stage`** (append-only interval rows: `task_id`, `project_id`,
  `stage_id`, `entered_at`, `left_at`): an AFTER trigger on
  `stage_id, project_id, deleted_at` closes the task's open row and opens a new
  one on a stage or project change, closes it on soft delete, reopens it on a
  restore. A live task that has a stage has exactly one open row (`left_at`
  NULL); `Migrate` backfills one per such task with `entered_at = created_at`.
  A task without a stage has no span: `stage_id` is NOT NULL by design.
- **`project_risk_history`** (one row per risk per day: `recorded_on` DATE,
  `criticity`, `residual_criticity`, `deleted`): an AFTER trigger on
  `project_risk` upserts the day's row (`ON CONFLICT (risk_id, recorded_on)`)
  whenever `criticity`, `residual_criticity` or `deleted_at` changes, and marks
  today's row `deleted` when the risk is soft-deleted. An INSERT trigger's WHEN
  may not reference OLD, so the "distinct from the old value" guard lives in
  the function body; an unscored risk (all three NULL) records nothing.

Both history tables are registered `orm.WithExcluded()`; the schema is
migrated like every registered table, but they never reach the HTTP surface:
their only writer is the trigger, and later views (WP2) read them straight from
the database. `closed_at` is a read-only field of the task like `closed` and
the hour totals (a read-only `datetime` column on the task list and form).

## Pitfalls

- Never write `closed_at` or the history tables by hand (Go handler or
  frontend): they are trigger-owned, like `task_count` and `spent_hours`. A
  direct write is silently corrected on the next stage move, or never.
- A task with `stage_id NULL` has no `project_task_stage` rows, open or
  closed: the backfill and the trigger both skip it on purpose (`stage_id` is
  NOT NULL on the span rows).
- `closed_at` is set by the trigger's `now()`, not by `updated_at`: the two can
  differ by the write's transaction time, and a backfilled `closed_at` is an
  estimate (the task's last `updated_at` before the migration), never the real
  close time.
- `project_risk_history` keeps one row per (risk, day): the day's value is the
  LAST one, and a day on which only an unscored risk was edited adds no row.
  Nothing is ever deleted from it; a soft-deleted risk's rows stay, marked
  `deleted`.
- The backfills and the `recorded_on` type narrowing (TIMESTAMPTZ → DATE) run
  inside the module's `Migrate`, after `ensureSchema` created the tables: they
  are idempotent, but the module must register the two tables for their DDL to
  exist in the first place.

### Project metrics endpoint (WP2)

`GET /api/v1/project/:id/metrics` answers one question per point in time:
what was the project's scope and done work, its earned value and actual cost,
where the tasks were (per stage), and how the risks looked — all as exact
time series. That is why it is a server-side endpoint and not a client
aggregation over the generic API: the window is a `generate_series` walked in
SQL (one query per series, tenant-pinned), so the figures are exact for any
date, and the row-scope gate (`orm.CanSeeRecord`) happens at a single point —
a non-member or a mere task assignee gets a 404, never a series or task ids.
The cross-project pages (portfolio, workload) keep using the generic API: no
new permissions, row scope for free.

The window runs from the project's `date_start` (else the earliest live
task's `created_at`, else today) to `max(today, date_end)`, capped at
`from + 3 years`. The bucket is `day` when the span is ≤ 120 days, else
`week` with points on Mondays; the last point is always today when today is
in the window (the daily grid walks the full window, which may end in the
future; the weekly grid trims at today). The series are:

- **Burndown:** scope(t) = Σ planned_hours (and the count) of the tasks
  created by t and not yet deleted, with time-varying project membership from
  the `project_task_stage` intervals (they carry `project_id`, so a moved
  task counts in the old project only up to the move date). done(t) is the
  same restricted to `closed_at <= t`; remaining = scope − done.
- **Earned value:** PV(t) = Σ planned_hours × clamp((t − date_start) /
  (deadline − date_start), 0, 1) over the live tasks with both dates (a task
  where `deadline <= date_start` counts fully from its deadline); EV(t) = Σ
  planned_hours of the tasks with `closed_at <= t`; AC(t) = Σ live timesheet
  hours with `date <= t`. SPI = EV/PV and CPI = EV/AC at today, `null` when
  the denominator is 0.
- **Ideal line:** from scope(from) at `from` down to 0 at `date_end`
  (none when `date_end` is NULL or before `from`), on the bucket's grid
  clipped at the window's `to`.
- **Flow:** the live tasks' stage per date, from the same intervals.
- **Risk trend:** each risk's LAST `project_risk_history` snapshot at or
  before the date (a deleted snapshot drops the risk out), banded per
  ADR-040 (criticity ≤ 4 green, ≤ 12 amber, > 12 red).

`pv_excluded` counts the live tasks without both dates: PV skips them,
nothing else does.

Pitfalls:

- The history starts at the migration time: spans backfilled for
  pre-existing tasks have `entered_at = created_at` (an estimate), and
  `project_risk_history` has no rows before it — the charts are exact from
  the migration on, approximate before.
- The endpoint reads the excluded history tables straight from the database:
  those typed reads bypass the generic row scope, which is why the visibility
  gate runs first and every query is tenant-pinned (the tables are
  `orm.WithExcluded()`, so no route of the generic CRUD can serve them).
- EV equals done_hours by construction (both are the closed tasks' planned
  hours); the duplicate field exists so the burndown and the EVM views read
  their own names.
- AC uses the timesheets' current `project_id`: hours follow the task to its
  new project when it moves.
- A project with no dates, no hours and no timesheets answers one point of
  zeros with SPI/CPI `null` and `pv_excluded` set — never a division by zero.
- The client-side reads of the Insights mode page until a short page and stop
  at 1000 records with a "first 1000 shown" caption (ADR-032); the endpoint
  itself is bounded by the 3-year window and the bucket.

### Gantt critical path and baselines (WP6)

The Gantt mode already draws the plan; WP3's schedule and baseline endpoints
hold the "what is critical / what was planned" facts. Both are rendered as
overlays on the existing renderer (`views/gantt-renderer.tsx`), gated on the
search bar's single-value pin (`pinnedId` on `project_id`) — with no pin there
is no project to compute them for, and the controls stay hidden:

- **Critical path** (a toolbar `Critical path` button; on phone the More
  menu): with the toggle on the renderer reads the schedule once —
  `ops.get('project', '<id>/schedule')`, once per pinned id and toggle state,
  so a bar move never refetches it — and outlines the critical tasks with a
  2px `error.main` outline (a non-color cue besides the color one). Every
  bar present in the schedule reports its figures in its `aria-label`
  (`, slack N d, free slack N d`, plus `, drag N d` on a zero-float critical
  task). While the toggle is on and the project has milestones, a
  `Critical path to` select (desktop only) picks the end point: `Project end`
  (the default) or a milestone, re-read as `<id>/schedule?milestone=<id>`;
  the pick resets when the pin changes. A `cycle: true` answer draws no outline and says
  "Dependency cycle: no critical path" instead. The toggle state is kept per
  entity for the tab session (`eerp.gantt.critical.<entity>`), the zoom's
  pattern.
- **Baselines** (a toolbar `Baseline` select; on phone the same More menu):
  the select lists the project's `project_baseline` rows newest first
  (`order=-created_at`; the server caps them at 20, so one page suffices) and
  a pick reads that baseline's `project_baseline_task` rows in chunks of 100
  `in[task_id]` limited to the visible rows' ids (the dependency-links
  pattern). Each task the snapshot holds gets a 6px `action.disabled` ghost
  bar under its live bar, clipped to the visible range like the bar itself;
  rows the snapshot lacks get none.
- **Save baseline** (a `Save baseline` header button on the project form):
  prompts for a name, then `runAction('baseline', { body: { name } })`
  (WP3's `POST /project/:id/baseline`). The manager/admin gate is Go's
  `can_manage`, an async server check, while a header button's
  `states.visible` is the field-only condition DSL (it cannot await) — so the
  `project.canEditStages` kanban guard runs inside the handler, before the
  prompt.

### Critical path method (2026-12-17)

`GET /api/v1/project/:id/schedule` computes the critical path: Go's
`schedule` (`core/modules/project/schedule.go`). Since 2026-12-21 it is the
only place criticality is decided (see *Critical path classes* below); the
engine's `computePert` (`views/diagram/pert.ts`) still runs
`core/modules/project/testdata/cpm_fixture.json` for the durations and dates
an unpinned PERT diagram shows, but no diagram reads its `critical` flags. Why:
"zero slack" alone missed how planners read a schedule (a path can be the
longest one and still have float), ignored the planned start dates, and
counted a summary task as an activity of its own.

```mermaid
flowchart LR
    T[Leaf tasks + typed links] --> F[Forward pass: ES = max(0, date_start, each link's bound)]
    F --> B[Backward pass from the project finish: LS, LF, total and free float]
    B --> P[Trace back from the end point through driving predecessors]
    P --> C[Critical + drag]
```

- **Activities are the leaf tasks.** A task with subtasks is a summary: its
  own hours are ignored, a link to or from it reaches every leaf under it, and
  its row rolls its leaves up (earliest start, latest finish, least float,
  no drag) and is **never critical**: a level-1 task already spans its whole
  chapter, so counting it would count that time twice. The schedule answer
  flags it `summary: true`, and the Gantt neither outlines a summary bar nor
  labels it with float figures; the PERT diagram leaves summaries out of the
  critical boxes too.
- **Relation types and lag** (2026-12-17). Each `project_task_dependency`
  carries `relation_type` — `fs` (finish to start, the default), `ss`, `ff`
  or `sf` — and `lag_days`, whole calendar days from −365 to 365 (negative is
  a lead). Why: finish-to-start alone serialised work that runs in parallel
  (a review that must end with, not after, another task), inflating the
  critical path. For a link from P to S with lag L, where d is a duration:

  | Type | Forward pass (S) | Backward pass (P) |
  |---|---|---|
  | fs | ES(S) ≥ EF(P) + L | LF(P) ≤ LS(S) − L |
  | ss | ES(S) ≥ ES(P) + L | LS(P) ≤ LS(S) − L |
  | ff | EF(S) ≥ EF(P) + L | LF(P) ≤ LF(S) − L |
  | sf | EF(S) ≥ ES(P) + L | LS(P) ≤ LF(S) − L |

  `linkBound` / `linkLateFinish` (Go `risk_calc.go`, TS `pert.ts`) are the
  only definitions. An early start is never before day 0, so a lead or a
  finish link that would start a task before the origin is clamped there.
  Any directed cycle is refused, whatever its types. A link on a summary task
  still reaches every leaf under it, for all four types — exact for fs and ff,
  stricter than "the summary's start" for ss and sf from a summary
  predecessor (each leaf, not the earliest one, constrains the successor).
  Only an `fs` link sets a task's `blocked` flag: EERP doesn't record when a
  task starts, so the other types have nothing to wait on. The risk
  severity's forward pass reads the types too. Lags count calendar days like
  durations; no working-day calendar.
- **A planned `date_start` is a "start no earlier than" constraint**, in days
  from the schedule's start (the project's `date_start`, else its earliest
  task's, else today; the PERT diagram uses its earliest drawn task). The
  waiting time it adds counts in the longest path.
- **Total float** (`slack`) = LS − ES; **free float** (`free_slack`) = how
  far the task can slip before it moves a successor's early start or the
  project finish: the least, over its outgoing links, of the successor's ES
  minus that link's bound (for fs with no lag: the successor's start − EF).
- **Critical** = on the longest path, traced back from the end point through
  each link whose bound equals the start (the binding constraint, whatever its
  type). With no end point that is
  the tasks finishing last, and any zero-float task is critical too. With
  `?milestone=<id>` the end point is that milestone's tasks and only their
  longest path is critical, even where it carries float. A malformed id is a
  400; a milestone with no task gives no path.
- **Drag** (`drag`, null otherwise) of a zero-float critical task: its
  duration, capped by the least total float among the tasks in parallel with
  it (neither upstream nor downstream). Non-critical tasks have none. The
  method is the same for every relation type, so for ss/ff/sf links it is an
  upper bound, not the exact gain.
- **Cost**: the whole schedule is O(V log V + E), for V tasks and E links, so
  a 5,000-task plan answers in tens of milliseconds. Two choices keep it there,
  in Go and TS alike. A link between two summaries doesn't become one link per
  pair of leaves (A × B): the leaves meet at a *join point*, an internal
  activity of no duration that never reaches the answer (A + B). And drag isn't
  a graph walk per critical task: a zero-float task off the longest zero-float
  chain has no drag, and one sweep settles that chain. Pitfall: a new
  figure read from the links must look through the join points, as free float
  does; the randomized tests (`schedule_random_test.go`, `pert.test.ts`)
  compare every figure with the pairs spelled out.
- The headline indicators' `critical_path_days` (the *Critical path (days)*
  Graph tile) is this same schedule's finish, from the same start, so the tile
  and the Gantt always agree. The risk severity (ADR-040) keeps its own
  forward pass, with the same link types.
- **Dependency direction**: `project_task_dependency.depends_on_id` blocks
  `task_id`. The schedule read them the other way round before this change,
  which gave the right critical tasks but mirrored early/late dates.

Not covered: a status date (scheduling the remaining work from today),
resource leveling and finish constraints such as the project's `date_end`.

### Critical path classes (2026-12-21)

**Why.** With the method above, one task pinned late by its `date_start`
became the only critical task, and the rest of the plan showed 15–100 days of
float: the path was "the wait for a date", not the work. Effort
(`planned_hours`) also stood in for elapsed time, distorting slack. And each
diagram colored criticality its own way (the PERT recomputed it in the
browser), so the views could disagree.

**What changed.**

- **Mode** — `project.critical_path_mode`: `constrained` (NULL, the default,
  the method above unchanged) or `logical`: every `date_start` constraint is
  dropped, so the path is the longest chain of dependencies. `?mode=` on the
  schedule overrides it for one read (400 on another value). The `deadline`
  is a constraint in neither mode. Indicators follow the project's mode.
- **Duration precedence** — `project_task.duration_days` (nullable, elapsed
  days). A task lasts its `duration_days` when > 0, else `planned_hours / 8`
  when > 0 (0 = not filled), else its `deadline − date_start` span in calendar
  days, else 1 day. Before, the rule was the same without the first step, so a
  task with no `duration_days` schedules exactly as it did: existing projects
  are unchanged until someone fills the field. No data migration: the column
  is added empty by the boot migration.
- **Classes** — `critical` (on the traced path), `near` (off it, total slack
  above 0 and at most the threshold) and `normal`. A summary task takes its
  worst leaf's class (its own `critical` flag stays false). Off a milestone's
  path, a zero-slack task is `normal`: it matters to the finish, not to that
  milestone. The threshold is `project.near_critical_threshold_days`, else
  10% of the project's span (its finish, in days), rounded.
- **Links** get their own slack: `linkLateFinish(...) − EF(pred)`, the room the
  predecessor's finish has before this link alone pushes its successor past
  its late dates. A link is `critical` only when it **drives** its successor
  (its bound equals the successor's early start) and both ends are on the
  path — two critical tasks joined by a link with slack are not enough. A
  link on a summary task covers its leaves: least slack, worst class.

**The answer** (additive; every field above is kept):

| Field | Meaning |
|---|---|
| `mode`, `threshold_days` | what was applied |
| `tasks[].criticality` | `critical` / `near` / `normal` |
| `links[]` | `{from, to, type, lag, slack, criticality}`, one per dependency |
| `critical_path` | the critical leaf tasks, by early start then early finish |
| `critical_path_days`, `critical_path_hours` | first start to last finish of that path (8 h a day) |
| `margin_days` | project `date_end` − finish (negative = late), null without one |
| `critical_count`, `near_count` | leaf tasks per class |

```mermaid
flowchart LR
    S[schedule endpoint] -->|parseSchedule| M[criticality.ts]
    M --> G[Gantt]
    M --> P[PERT]
    M --> W[WBS]
    M --> O[Office PERT preview]
    M --> L[Legend entries]
```

**Frontend.** `views/criticality.ts` is the one encoding module: it parses the
answer and maps a class to its marks — critical a 3 px solid `error` outline or
line, near a 2 px dashed `warning` one, normal the plain divider — plus the
legend entries (`criticalityEncodings(prefix, …)`, `{n}` = the threshold, and
the active mode with its one-line explanation) and the tooltip text
(`scheduleSummary`: ES/EF/LS/LF, total and free slack, drag, then the reason
for the class). Width and dash carry the class as well as color, so it is
never color-only. `use-schedule.ts` reads the pinned project's schedule;
`critical-path-controls.tsx` holds the mode select and threshold input (saved
on the project: manager or admin, disabled otherwise), the path summary line,
the class badge and the "critical only / critical and near-critical" filter.
Show, dim-off-path and the filter are per user (`useUiStore.criticalPath`).
The Gantt adds a hatched slack tail after each scheduled bar.

**Pitfalls.** Criticality exists only for a pinned project: an unpinned PERT
shows its local durations and slack but no class. The PERT reads the schedule
of the whole project, so a box taken off the diagram still counts. The task
list (DataGrid) has no slack column yet. Non-working periods are not modelled;
a calendar would plug into `taskDays` and the link lags, the only places that
turn days into offsets.

### Matrices mode: Eisenhower, RACI and dependency matrix (WP8)

The Matrices mode (`views/matrix/`) gives the pinned project's task list a
third analytics angle: where the Risk mode reads `project_risk` rows and the
Gantt the schedule, it reads the task rows themselves, once for all three
tabs (`filter[project_id]`, pages of 200, capped at 1000 with a visible
"first 1000 shown" caption per ADR-032). `MatrixConfig` therefore carries the
task entity and the task form route (`taskEntity` / `taskFormPath`,
module-declared like every other mode config), so the renderer is
self-contained the way `RiskRenderer` and `ObsRenderer` are. Each tab fetches
its own extras on top of the shared task set:

- **Eisenhower** (`eisenhower.tsx`): the four quadrants of the Global
  Constraints — Do (important and urgent), Schedule (important), Delegate
  (urgent), Eliminate (neither) — where important is the task's `priority`
  boolean and urgent is a deadline strictly inside the config's `urgentDays`
  horizon (overdue counts). Closed tasks never appear. A card's `Toggle
  priority` button (write permission only) flips the field through
  `useOptimisticFieldMove`, so the card moves across quadrants instantly and
  reverts, with an error alert, on a rejected PATCH. On phone the quadrants
  stack as four collapsible sections with their counts.
- **RACI** (`raci.tsx`): rows are the tasks in `wbs_number` order, columns
  are the project's manager plus its `project_member` rows (plus anyone
  already holding a role). A cell holds the task x user's
  `project_task_raci` row: one explicit role per person and task
  (unique live `(task_id, user_id)`). Legacy duplicates are soft-deleted
  during migration, keeping the oldest assignment (then ID as a tie-breaker). With write permission a
  click opens a single-choice role menu. Changing role updates the existing
  row atomically; clicking the selected role clears it. Changes are optimistic
  and reverted on a rejection. Several accountables are
  allowed: rather than blocking the edit (the former 422 `ONE_ACCOUNTABLE`),
  the tasks with more than one `A` are listed in a warning above the grid,
  since the matrix is a planning aid and a temporary double assignment
  during a hand-over is legitimate. A row without an `A` is flagged "No one
  accountable". *Bulk edit* adds a checkbox per row and sets one person's
  role on every ticked row. The task form hosts the same rows as a `raci` one2many page.
  Read-only users see the letters only. On phone the grid becomes a per-task
  card listing `R / A / C / I` and an `Edit` dialog with one select per
  person. Task titles and people names are never clipped: they wrap inside
  their column (task column ≤ 280 px, people columns ≤ 40 characters), so long
  names make taller rows instead of wider columns, and the desktop grid's
  *Export* (PNG / PDF, client-side like the diagram exports) captures the grid
  exactly as shown.
  - *Task tree* (the matrix config's `parentField`, `parent_id` for Project):
    rows are indented under their parent with a chevron to collapse a branch
    (*Expand all* / *Collapse all*), and a *Parent task* select narrows the
    grid to one parent and its subtree. A parent's cell is **computed** by
    default: the union of its subtasks' shown roles for that person, drawn
    muted and italic ("Computed from subtasks"; `*` on phone) and never
    stored. Choosing a role on a computed cell stores that single role as a
    hand-set override (ordinary `project_task_raci` rows); *Use computed
    values* deletes them. Why computed, not stored: a parent's RACI is a
    summary of who works on its children, so storing it would go stale with
    every child edit. Pitfalls: an override can't be *empty* (no rows means
    computed); the "several accountable" warning counts hand-set cells only,
    since a computed parent naturally sums several children's accountables;
    a parent outside the 1000 loaded tasks makes its children roots.
- **Dependency structure matrix** (`dsm.tsx`): rows and columns are the
  tasks in `wbs_number` order (the WBS diagram's `compareOrder`, dotted
  numbers compared segment by segment), and a dependency "A depends on B"
  fills the cell at row A (the dependent), column B (the blocker) — the
  dependency rows are read in chunks of 100 `in[task_id]` over the visible
  ids, the Gantt links' pattern. The diagonal is greyed, hovering a cell
  highlights its row and column, and tapping a mark opens the dependent
  task's form. Over 150 tasks the grid caps at 150 and says so; on phone it
  scrolls inside its own box with sticky row and column headers.

## PBS deliverables (WP11)

A project's **PBS** (project breakdown structure) is a free tree of
deliverables its tasks produce. It is stored like the OBS boxes, with two
differences that shape the rest of this section:

- **`project_pbs_item`** (`project_id`, `parent_id`, `name` ≤ 200 chars,
  `description` ≤ 2000 chars, `color` `#rrggbb` lowercase or NULL, `x`, `y`)
  is manager-writable (same rules as the OBS boxes) and tenant- and
  project-scoped like its siblings.
- A task links to the deliverable it produces through
  **`project_task.pbs_item_id`** (NULL by default, indexed): any task editor
  may set or clear it, not only the manager. The link is a task field, not a
  join table, so it moves with the task and dies with it.

The item carries **`task_count`** and **`done_count`**, both read-only and
trigger-maintained, like `milestone.task_count`: an AFTER trigger on
`project_task` recounts the old and the new item whenever a link, a close or a
soft delete/restore changes. The trigger fires on every row change, not on
`UPDATE OF pbs_item_id, closed, deleted_at`: the `closed` mirror flips on a
stage move the statement never lists, and Postgres counts only the statement's
own SET columns for `UPDATE OF`, so such a trigger definition would keep
`done_count` stale. The function bails out when none of the three columns
changed, so an unrelated edit costs two counted no-ops.

Deleting an item (manager only) detaches in one transaction: its live children
lose their parent, its live tasks lose the link, then the item is soft-deleted
(the counts fall back to zero on the way). Moving a task to another project
clears the link, like the milestone. Deleting and restoring a project carries
the items with it: they are in the project's delete/restore table lists, under
the same `deleted_at`.

### Workload heatmap and capacities (WP10)

The Planning menu's **Workload** page (`/project/workload`, a hidden
`project_task` dashboard route) shows planned hours per assignee x week over
the coming 8-week window (4 weeks on a phone: the user column stays sticky,
the weeks scroll horizontally inside their own box). It reads the open tasks
with `planned_hours > 0` overlapping the window (the list query
`filter[closed]=false`, `gte[deadline]=<window start>`, `lt[date_start]=<window
end>`, `gt[planned_hours]=0`), spreads each task's planned hours evenly over
the Mon-Fri workdays of its `[date_start, deadline]` span (a weekend-only span
moves its whole load to the following Monday; workdays outside the window are
dropped), and splits the share equally among the task's assignees. Tasks
without an assignee land in an **Unassigned** row. Each cell is colored against
the user's `project_capacity.hours_per_week` (default 40 h/week when the user
has no row): uncolored up to 80%, warning up to 100%, error above. A cell click
opens the task list with `filter[assignees]=<user>`; a Project filter narrows
the task read to one project. Like the other planning pages, the read is
capped at 1000 rows with the "First 1000 shown" caption.

**Capacities** (`/project/capacities`, a hidden `project_capacity` tree route
reached from one Configuration-menu line) edit the `project_capacity` rows
(user, `hours_per_week` in 1..168 by a DB check, one live row per user by the
tenant-unique index). The table existed since WP4; WP10 gives it a surface -
the heatmap reads it, and the light seed adds a 24 h/week row for the
signed-in user.

### Portfolio dashboard (WP10)

The Planning menu's **Portfolio** page (`/project/portfolio`, a hidden
`project` dashboard route) plots the visible active projects (`?filter[active]=true`,
read capped at 1000 with the "First 1000 shown" caption) as one plain-SVG
bubble each: x = % tasks done, y = % planned hours used (spent/planned,
capped at 200%; a project with no planned hours sits hollow on the bottom
axis), size = planned hours, color = the project's worst risk criticity band
from the graph-widgets categorical palette (red, amber, green, or grey when
it has no risks). The figures come from the named server aggregates
(`?aggregate=count&group=project_id`): the project's closed tasks, and its
`project_risk` counts in the criticity bands > 12 (red), 4..12 (amber) and
<= 4 (green - the third band is what separates "green risks" from "no risks"
in the color). The table beside the chart shows the manager (by email),
progress, hours (spent / planned, or "-" when unplanned), the end date, a
**Late** flag (past `date_end` before 100% done) and the risk dot (a
titled mark, never color alone). A row or a bubble click opens the
project's tasks (`filter[project_id]`); on a phone the chart becomes a
square full-width block and the table becomes one card per project.

### Insights mode frontend (WP7)

The Insights display mode of the project's task list renders six tabs —
Burndown, Burnup, Earned value, Flow, Milestones, Risk trend — and every tab
draws from the ONE `GET /project/:id/metrics` read
(`ops.get(projectEntity, \`${id}/${metricsPath}\`)`) shared across them: the
mode's renderer is dispatched `key={projectId}`, so a re-pin remounts and
re-reads, and a tab switch never fires a second request. The selected tab is
kept in the session (`sessionStorage`, `eerp.insights.tab.<projectEntity>`)
so a refresh lands back on the tab; the tabs scroll on phone (MUI
`variant="scrollable"`).

The charts are plain SVG (no charting library, per the ≤ ~5-series
dataviz guidance): a shared `LineChart` (views/charts/line-chart.tsx) draws
the axis, the `niceRange` gridlines (the axis always starts at 0 and the
last tick never below the data's max), one line per series (dashed for the
ideal burndown line), a legend below the plot, and a hover/tap tooltip that
lists EVERY series at the pointer's nearest date. The flow areas and the
risk trend share the fixed-viewBox + `width: 100%` scaling, so a chart fills
its container on a 390px phone (the legend wraps below it). The categorical
palette is reused from the graph widgets (`useGraphPalette` / `colorFor`),
and the risk trend's bands use the ADR-040 band colors through the theme's
success/warning/error, so dark mode stays consistent.

Pitfalls:

- The endpoint's all-zero answer (a project with no dates, no hours, no
  timesheets) shows "Not enough data yet" instead of an empty chart — no
  zero-division, no NaN, no zero-length SVG path.
- The milestones tab is the only tab that reads beyond the shared metrics
  read: it pages `project_milestone` through `ops.listPage` (filter
  `project_id`, ordered by `deadline`) until a short page, capped at 1000
  with the shared "First 1000 shown" caption (ADR-032, the Gantt and kanban
  pattern). A milestone row is `Late` (error color) when it is unreached and
  its deadline has passed — derived on the client, never stored.
- The burndown's Hours / Tasks toggle switches the same chart to
  `scope_tasks − done_tasks`; the ideal line belongs to the Hours view only
  (the endpoint has no ideal task count).

### Diagram PNG/PDF exports keep their lines and arrows (WP12)

The client-side PNG/PDF export of the diagram canvases
(`views/diagram/export.ts`, `diagramToPng` / `elementToPng`) captured the
live React Flow viewport with `html-to-image`. The serialized clone loses
the library stylesheet, and React Flow 12 styles every default edge through
CSS custom properties on the `.react-flow` root (`--xy-edge-stroke`,
`--xy-edge-stroke-width`; the default arrowheads use the same `var(…)`
stroke/fill), so in the clone those references have nothing to resolve
against: the default lines and arrowheads disappeared from the export while
the canvas still drew them.

The fix mutates the LIVE node right before `toPng` (html-to-image reads the
computed styles of the live original, so a detached pre-clone would not
work), in an exported `prepareEdgesForCapture(node, bounds)` with every
mutation restored in a `finally` — the viewport is byte-identical afterwards
(pinned by `outerHTML` equality after a success and after a `toPng`
rejection):

- every edge-layer `<svg>` is sized to the diagram's extent (from the
  capture's `bounds`, min 1) so the clone is not zero-sized;
- every `.react-flow__edge path` gets the computed (var-resolved) `stroke`,
  `stroke-width`, `stroke-dasharray` (when dashed) and a constant
  `fill: none` inlined — exactly the values the canvas shows;
- for every `marker-end: url(#id)` the paths use, the `<marker>` is
  guaranteed to be inside the captured node (defensively copied in from the
  document when its `<defs>` live outside the capture) and the computed
  `stroke`/`stroke-width`/`fill` are inlined on its shapes; the copy and any
  created `<defs>` are removed on restore.

The node handed to `toPng` is self-contained: no `var(…)` stroke or fill
survives in it and every `marker-end` reference resolves inside it.
`prepareEdgesForCapture` is also wired into `elementToPng` and is a
documented no-op there (the mind-map and Ishikawa elements are plain SVG
with explicit presentation attributes and no markers), so the WP11 PBS
diagram and the WBS deliverables footer exports are covered by the same
call.

### Default Graph tiles: project indicators (2026-11-20)

**Why.** A project's headline figures — how far along it is, how much of its time and of
its planned hours are used, how long its critical path is, how its tasks split across
stages, color groups and top-level WBS tasks, and how many contacts each OBS branch holds —
span several tables (the project's dates, stages, color groups, the dependency graph, the
OBS chart). Graph mode's stat and pie tiles aggregate one entity's rows (ADR-023), so they
cannot express them.

**What.** `GET /api/v1/project/:id/indicators` (`indicators.go`, `project:project:read`,
404 when the project is not visible, like the metrics) answers one object: numbers
(`tasks_total`, `tasks_done`, `done_pct`, `time_elapsed_pct` — the share of
`[date_start, date_end]` already past, 0 before it starts, over 100 once overdue, null
without both dates —, `planned_hours`, `spent_hours`, `spent_pct`, `critical_path_days`
and `critical_path_hours` — the PERT finish of `schedule.go`, null on a cycle) and slice
lists `[{label, value, color?}]` (`by_stage` in column order with *No stage*, `by_color` in
each group's own color with *No color group*, a task in two groups counted in both,
`by_wbs_l1` — each top-level task counting itself and its whole subtree —, and
`obs_contacts_l1` / `obs_contacts_l2` — the contact boxes in each level-1 / level-2 box's
subtree, itself included, boxes without contacts left out). A percentage is null on a
zero denominator. MCP reads it as `eerp_get_project` section `indicators`.

**How it shows.** A stat or pie tile whose `config.source` is
`{scopeField, scopeEntity, path, key, unit?, scopeLabel?}` (the engine's
`graph-indicators.ts`, generic: any module may serve such an endpoint) reads
`GET /{scopeEntity}/<pinned id>/{path}` once per pinned id (all tiles share the answer,
cached 30 s) and draws `key`: a stat shows the number with its unit, a pie the slices (a
slice's `color` beats the palette, labels go through `t()`). While the list is not filtered
on one project, the tile asks for that filter instead. The project module seeds this layout
as `views.project_task.graph` in every company that has none (`presets.go`, from
`Migrate`; an admin's own layout is never touched). A company that already had a layout
(a dev seed's, an earlier edit) therefore gets no seed: the preset is also registered with
`settings.RegisterGraphPreset`, rides the layout GET as `defaults`, and the Graph edit mode's
**Add default graphs** button puts the missing tiles into the draft. Such a tile has no ✎ (the widget dialog
can't build a source), only hide/move/resize.

Pitfalls: the cache is not invalidated by writes, so a figure can lag 30 s behind an
edit; a company that already had a task Graph layout keeps it — delete the setting to get
the preset at the next boot.
