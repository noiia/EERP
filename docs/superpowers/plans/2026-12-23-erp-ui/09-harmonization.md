# Harmonization pass | Qwen Code controller guide

Batch 09, corrective pass on `feat/ui-design` after the owner validation audit
(`.superpowers/sdd/09-audit/{390,768,1280,1920}/`, 19 routes x 4 viewports, local
instance `https://localhost:8443`). Fixes must respect `DESIGN.md` (insets once in
`.erp-page`: 12 <600, 16 600-1200, 24 >=1200; "Keep tables and record forms full
width. Limit a single settings column to 720 px and a single short form inside a
wide wizard to 560 px") and `PRODUCT.md`. Preserve all business logic. No edits
to vendor code, generated bundles, Go, permission definitions, saved content,
calculation or routing logic.

## Audit findings (all four viewports agree)

1. **React error #441 on every navigation** (+1 per navigation, +4/+5 on
   `/app/settings/developer`, error banner visible in UI on `developer` and
   `project/my-day`). Render-phase loop, caught by an error boundary so most
   pages still render. Reproduced in dev and prod; bisection by disabling
   DeveloperSettings children did NOT isolate it (children are innocent).
2. **Two content widths in Settings**: full width (inset 24/16/12) for hub,
   users, company, authentication, website; 720 px centered column for
   account, appearance, apps, apps/[module], developer, translations. Table-
   bearing pages (ViewsSettings, AppearanceSettings, Company) sit in the
   720 px column, which DESIGN.md forbids.
3. **DataGrid internal overflow, systematic**: +149 px at 1920 on every list
   (last column cut), +336 on `settings/company`, +297 on `settings/appearance`,
   +980/+596 at 390 (scrollWidth 1344 vs client 364). Document-level overflow
   is 0 everywhere (`.erp-page` overflowX auto); the excess is inside the grid.
4. **Views table in `settings/apps/[module]`**: scrollWidth 815 vs container
   720 (+95 px at every width, +449 at 390): Gantt columns and the Graph
   toggle are cut.
5. **Bare empty states**: `pos/till` ("Pick a market first." only, no
   container), `teams/todo` (content flush right, 0 px inset at 1280/1920),
   `project/my-day` ("No open tasks" only, plus #441 banner).
6. **Translations multi-select** overflows +512 px at 1920 (817 vs 305).
7. **Settings/users**: only 3 cards at the top, rest of the page empty (1280).

## Tasks

### Task 1 — 09/01 — Kill the #441 render-phase loop

Bisect with `agent-browser --enable react-devtools` + `react renders` on a
dev server (`API_BASE=http://127.0.0.1:18080 API_VERSION=1 pnpm --filter
@eerp/shell dev -p 3001 --experimental-https`, backend port published via the
untracked `compose.override.yml` in the worktree). The loop fires once per
navigation on every page, so the owner is in the shell layout chain
(`AppTopBar`, `SessionHydrator`, `NotificationsInit`, `PresenceInit`,
`AppThemeProvider`, `useBreadcrumbStore`, `useUiStore`). Find the component
calling a setter during render (or a zustand selector returning a fresh
reference), fix at the owner, add a regression test (render the suspect in
isolation; assert no error boundary trip / stable render count). Verify:
prod instance — navigate 10 routes in sequence, `agent-browser errors` stays
empty, no banner on `developer` and `my-day`.

### Task 2 — 09/02 — Settings width contract

Introduce one shared container owner for settings pages (e.g. a `SettingsPage`
wrapper in `core-front/apps/shell/src/components/`): `column` variant = 720 px
only for pure single-column forms (account, translations form sections,
developer accordions); `wide` variant = full width for any page containing a
table, grid or multi-section layout (ViewsSettings in `settings/apps/[module]`,
AppearanceSettings, Company list, Apps hub page). Remove the duplicated
`Container maxWidth={false} sx={{ maxWidth: 720, width: '100%', py: 6 }}` from
each component and route through the wrapper. Keep the layout's single inset
(do not add `py: 6` on top of `.erp-page` py). Verify insets at 390/768/1280/
1920: no page reports a 720 column while containing a table; `settings/apps/crm`
content is full width.

### Task 3 — 09/03 — DataGrid systematic overflow (+149 px at 1920)

Find why every list grid's scrollWidth exceeds its container by ~149 px at
1920 (and ~980 at 390). Suspects: `useGridMetrics`, grid wrapper sizing in
`renderers.tsx`, fixed column widths vs measured container. Fix at the shared
owner so all flat lists inherit it; do not patch per module. Preserve: 36 px
headers, 40/48 px rows, 48 px selection column, horizontal scroll inside the
grid only on phones (DESIGN.md). Verify: `sale/quote/list`, `crm/list`,
`warehouse/products/list` scrollWidth - clientWidth = 0 at 1280/1920 and
measured excess reported at 390/768 (internal scroll acceptable, page-level
overflow still 0, headers visible at 1280+).

### Task 4 — 09/04 — ViewsSettings responsive table

The entity table (Kanban status / Calendar date / Gantt start+end / Graph
toggle) must fit the full-width container from 09/02 and degrade gracefully
below 768 px: wrap the `TableContainer` in a scroll region with a declared
`minWidth`, or stack rows into cards below the 640 px form breakpoint. Keep
all field pickers, toggles and save behavior identical. Verify at 390/768/
1280/1920: no clipped toggle, no page overflow, Gantt columns reachable.

### Task 5 — 09/05 — Empty states and POS/Teams/My-day shells

`pos/till` without a market: structured empty state with the market picker
action (44 px touch target), inside the `.erp-page` inset. `teams/todo`:
restore the page inset (content currently flush right, 0 px). `project/my-day`
with no tasks: structured empty state instead of a bare line. Reuse existing
empty-state components/patterns from the renderers (no new visual language).

### Task 6 — 09/06 — Translations multi-select overflow

The multiple `MuiSelect` in TranslationSettings overflows +512 px at 1920
(817 vs 305). Constrain the popup/menu to the field width (`MenuProps`
`PaperProps` maxWidth 100%, or `Select` slotProps), keep multi-select
behavior and translations intact. Verify at 1920 and 390.

### Task 7 — 09/07 — Settings/users layout + final acceptance

`settings/users` shows only 3 cards and empty space: check whether the page
is missing its sections or the grid collapses; restore the intended layout
with the same link-row pattern as other hubs. Then final acceptance: rebuild
frontend, re-run the 19-route x 4-viewport audit spot-check (at minimum
`developer`, `settings/apps/crm`, `sale/quote/list`, `pos/till`, `teams/todo`,
`project/my-day`), `pnpm lint`, `pnpm typecheck`, `pnpm --filter @eerp/core-front
test:coverage`, `pnpm build`. Record results in the ledger.

## Controller rules

Same as previous batches: one isolated worktree (`feat/ui-design`), one task
at a time, fresh implementer per task, independent review against the full
base-to-head diff, fix rounds until clean, push after each reviewed task.
Local instance: `make bootstrap` in the worktree (untracked
`compose.override.yml` publishes gateway HTTPS on host port 8443 because
Tailscale holds 443). Dev server for #441 bisection only.
