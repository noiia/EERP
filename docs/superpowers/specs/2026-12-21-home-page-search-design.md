# Home page search for applications and pages — design

Date: 2026-12-21. Status: approved by the user on 2026-12-21 (branch
`feat/home-page-search`, cut from `dev` at `ea43ffb8`, not from the open
`fix/website-stale-event-cache` PR #148). Issue: #147.

## Intent

A signed-in user lands on the ERP home page (`/app`) and sees one tile per
installed application. Finding an application or a function inside it means
scanning tiles, then the application's top-bar menus. Add a search bar above
the tiles that searches **applications first, then pages** (the entries of
each application's top-bar menus), so picking a result opens it directly.
The search must only ever offer what the user may open: modules that are
active and permitted, and menu lines whose declared permission the user
holds.

## Goals

- Search bar on `/app`, above the tiles, centred, `maxWidth: 480`.
- Applications (tiles, plus the built-in Settings tile) rank before pages,
  regardless of how well a page matches.
- Accent-insensitive, case-insensitive, multi-token AND matching, on
  translated labels.
- Results are built server-side from the already permission- and
  active-filtered menu plus `moduleRegistry.headerMenus()`, so the client
  never receives an entry the user cannot open.
- Picking a result navigates to it (`erpPath`) and clears the input.
- Hidden in Reorder mode and when there is nothing to search.

## Non-goals

- Searching record data (contacts, invoices, ...).
- Settings sub-pages beyond the Settings tile itself.
- A global `/` shortcut, search history, keyboard shortcuts beyond the
  `Autocomplete`'s own (Arrow keys, Enter, Escape).
- Backend search, schema changes, MCP surface (presentation only).

## Anti-goals

- No result may appear for an inactive module or a line whose permission
  the user lacks — display gating must not leak what a role cannot open
  (the Go server re-authorizes every data call regardless).
- No duplicate `href` in the index: the same destination must not be
  offered twice.
- No client-barrel import into a Server Component, and no `server-only`
  import into a Client Component.

## Constraints (verified on `dev`)

- `core-front/apps/shell/app/app/page.tsx` (Server Component) does
  `requireAuth()`, then `moduleRegistry.menu(identity.permissions).filter(
  (m) => active.has(m.name))`, resolves tile icons, and renders
  `<Menu menu icons order />`.
- `core-front/apps/shell/app/app/Menu.tsx` (Client Component) builds the
  tiles from `displayName || titleize(name)` through `t()`, plus a built-in
  Settings tile (`/settings`); it has a Reorder mode (`reordering` state).
  `page.test.tsx` and `Menu.test.tsx` sit next to them.
- `moduleRegistry.headerMenus()` (`core-front/packages/core-front/src/
  registry/registry.ts`) returns, per module, `menus` whose entries are
  `{ kind: 'line', label, path, permission? }` or `{ kind: 'group', label,
  children: lines }` (one level of grouping only). It also seeds a
  `Configuration` menu with a `Settings` line (`/settings/apps/<module>`)
  per module, merged with any registered configuration lines.
- `hasPermission` (`core-front/packages/core-front/src/auth/
  permissions.ts`) is pure and isomorphic, but it is only exported from the
  client barrel (`src/auth/index.ts` via `@eerp/core-front`). The server
  barrel `core-front/packages/core-front/server.ts` exports `guards`,
  `registry`, etc., but not `permissions`.
- An accent-insensitive normaliser exists as `fold` in
  `core-front/apps/shell/src/pos/ui/Collection.tsx` (line ~28); it is
  imported by `Collection.test.tsx` from `./Collection`.
- `titleize` is duplicated identically in `Menu.tsx`,
  `app/app/[...module]/resolve.ts`, and `src/components/AppTopBar.tsx`.
- `No results` already exists in `core-front/apps/shell/i18n/shell.pot`
  and `fr.po` (`Aucun résultat`); only `Search applications and pages…`,
  `Applications`, and `Pages` are new msgids.
- The shell test setup (`core-front/apps/shell/src/test/setup.ts`) stubs
  `useRouter` with a fresh `vi.fn()` per call, so a test asserting
  `router.push` must mock `next/navigation` itself and capture the mock.
- `core-front/apps/shell/generated/` (the `@/generated/generated-modules`
  side-effect import of `page.tsx`) is build-generated and absent from a
  fresh worktree: `page.tsx` cannot be imported by a unit test as-is.
- `make test` runs `test-back`, `test-pdf`, and `test-front` (frontend
  lint + typecheck + vitest thresholds). `make test-front` is the
  day-to-day frontend gate; `make test` runs before pushing.

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | Server builds a serializable search index (modules + header-menu lines, permission/active filtered); client runs a pure, tested `searchHome` over it with `t` | Filtering happens once, server-side, on data already computed; search logic is pure and unit-testable without React or a server; index ships only what the user may open |
| B | Client builds the index from `moduleRegistry` in the browser | `headerMenus()` is available client-side, but permission/active filtering would be duplicated client-side and the registry data would have to reach the client anyway; the server already computes the filtered menu |
| C | New backend search endpoint | No backend data is needed — every label, path, and permission is already known front-side; an endpoint would add a round trip, a contract, and tests for no gain |

Chosen by the user: **A** (as prescribed by the issue).

## Design

### Shared helpers

- New `core-front/apps/shell/src/lib/fold.ts` exporting
  `fold(s) = s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()`.
  `Collection.tsx` imports it and re-exports it (`export { fold } from
  '@/lib/fold'`) so its existing importers and test keep working;
  `home-search.ts` imports it. No duplicate definition remains in
  `Collection.tsx`.
- New `core-front/apps/shell/src/lib/titleize.ts` exporting `titleize`
  (the existing slug-to-title mapping). `Menu.tsx` and the index builder
  use it. The two remaining identical copies (`resolve.ts`,
  `AppTopBar.tsx`) are left untouched: out of scope, and migrating them
  changes nothing user-visible.

### Pure search — `core-front/apps/shell/app/app/home-search.ts`

Client-safe: imports only `fold` and types. No React, no server barrel.

```ts
export interface HomeSearchEntry {
  id: string
  kind: 'module' | 'page'
  label: string        // msgid, translated by the caller
  moduleName: string
  moduleLabel: string  // msgid of the owning application
  href: string         // module-relative path, e.g. '/sale/taxes' (no erpPath yet)
}

export function searchHome(
  query: string,
  entries: HomeSearchEntry[],
  t: (s: string) => string,
): HomeSearchEntry[]
```

Matching and ranking (decisions left to the builder, taken here):

- Translate first: matching runs on `t(label)` and `t(moduleLabel)`, then
  folds both the query tokens and the labels.
- Empty or whitespace-only query returns `[]`.
- Split the folded query on whitespace. **Every token must match** (AND):
  a token matches an entry when it matches the entry's label, or — for a
  `page` only — the entry's application label. A token matches a label
  when the folded label contains it.
- Score per entry, computed from the **first token** against the entry's
  own (translated, folded) label: `0` = label starts with the token;
  `1` = a word of the label starts with it (words split on
  non-alphanumeric characters); `2` = label contains it; `3` = only the
  application label matches (pages only; modules never score 3).
  Later tokens only gate inclusion, they do not change the score.
- Order: all `module` entries before all `page` entries, then score
  ascending, then translated label by locale compare.
- Caps: at most 6 modules and 8 pages, applied after ordering.

### Server-side index — `core-front/apps/shell/app/app/home-search-index.ts`

Server-only helper, kept in its own file on purpose: it needs
`hasPermission` from `@eerp/core-front/server`, which a client-imported
file (`home-search.ts`, imported by `Menu.tsx`) must not pull in; and it
must be importable by `page.test.tsx` without importing `page.tsx` (whose
`@/generated/generated-modules` import is build-generated). This is a
deliberate split of the issue's "same file or `home-search.ts`".

```ts
export function buildHomeSearchIndex(
  menu: MenuModule[],
  headerMenus: ModuleHeaderMenus[],
  permissions: string[],
): HomeSearchEntry[]
```

- One `module` entry per module in `menu` (already permission- and
  active-filtered by `page.tsx`): `label = displayName || titleize(name)`,
  `moduleLabel = label`, `href = routes[0].path +
  (routes[0].descriptor.navQuery ?? '')`, `id = 'module:' + name`.
  A module with no route is skipped (defensive; `menu()` never yields one).
- One `module` entry for the built-in Settings tile: `label: 'Settings'`,
  `moduleName: 'settings'`, `moduleLabel: 'Settings'`,
  `href: '/settings'`, `id: 'module:settings'`.
- One `page` entry per line of `headerMenus` for the modules in `menu`
  only — inactive or unpermitted modules never appear. A `group`
  contributes one entry per child line. `id = 'page:' + moduleName + ':' +
  href`, `moduleLabel = displayName || titleize(moduleName)` of the
  owning module.
- A line is dropped when it declares a `permission` the user lacks
  (`hasPermission(permissions, line.permission)`; fail-open when no
  permission is declared, same as the header menu), when its `path`
  contains `:` (parameterised route), or when its `href` was already
  emitted — dedup is **global** (seeded with the module hrefs), so a
  page pointing at the module's own first route is not offered twice.

`page.tsx` calls `moduleRegistry.headerMenus()` and
`buildHomeSearchIndex(menu, headerMenus, identity.permissions)`, then
passes `searchEntries` to `<Menu />`. The server barrel
`core-front/packages/core-front/server.ts` gains
`export * from './src/auth/permissions'` (pure and isomorphic; the
`Can.tsx` client component is not re-exported).

### UI — `Menu.tsx`

- New optional prop `searchEntries?: HomeSearchEntry[]`, default a stable
  module-level empty-array constant (same pattern as `NO_ICONS`).
- Above the tiles (below the reorder controls / error alert, before the
  tile grid), centred, `maxWidth: 480`: a MUI `Autocomplete`, not
  `freeSolo`, with a controlled `inputValue`:
  - `options = searchHome(inputValue, searchEntries, t)`,
    `filterOptions={(o) => o}` (already filtered), `autoHighlight`,
    `clearOnEscape`.
  - `groupBy`: `t('Applications')` for `module`, `t('Pages')` for `page`
    (options are already sorted modules first, which `groupBy` needs).
  - `getOptionLabel`: translated label; `noOptionsText={t('No results')}`;
    `isOptionEqualToValue` by `id`.
  - `renderOption`: the label, and for a `page` the translated
    application label as secondary text (so several "Dashboard" lines are
    distinguishable).
  - `renderInput`: a `TextField` with `placeholder` and `aria-label` both
    `t('Search applications and pages…')`.
  - `onChange`: on a non-null option, `router.push(erpPath(option.href))`
    via `useRouter` from `next/navigation`, then clear `inputValue`.
  - Arrow keys, Enter, Escape come from `Autocomplete`; no other
    shortcuts are added.
- Not rendered while `reordering` is true, and not rendered when
  `searchEntries` is empty.

### i18n and docs

- Add to `core-front/apps/shell/i18n/shell.pot` and `fr.po`:
  `Search applications and pages…` / `Rechercher des applications et des
  pages…`, `Applications` / `Applications`, `Pages` / `Pages`.
  Reuse the existing `No results` / `Aucun résultat`.
- Add a "Home search" row to the conventions table of
  `core-front/CLAUDE.md`: what it searches, how the index is built
  server-side, permission filtering, modules first.

## Tests

- `home-search.test.ts`: accent-insensitive match (`ecole` finds
  `École`), multi-token AND, modules always before pages even when a page
  scores better, scoring order (0 < 1 < 2 < 3), limits 6 / 8, empty and
  whitespace-only queries, translated labels used for matching (fake `t`).
- `page.test.tsx`: the index contains the active permitted modules and
  Settings, excludes an inactive module (i.e. one absent from `menu`),
  excludes a line whose permission is missing, excludes `:id` paths, no
  duplicate `href`.
- `Menu.test.tsx`: typing shows grouped results (Applications before
  Pages), choosing a result calls `router.push` with `erpPath(href)`,
  hidden in reorder mode, hidden without entries; existing tile/reorder
  tests stay green.
- Existing suites must stay green, notably `Collection.test.tsx` (fold
  re-export) and the `Menu` tile tests (shared `titleize`).

## Verification

- Tests first (red, then green) for the pure functions and the index
  builder, then the component tests.
- `make test-front` (lint + typecheck + vitest thresholds), then
  `make test` before pushing, as the issue checklist requires.
- Visual check with `agent-browser` on the frontend dev server when the
  page can be reached. The home page needs an authenticated session and
  registry data, so a real visual check may require the Docker dev stack
  (`make bootstrap` / `make run`); that stack is not running in this
  worktree and `pnpm` is not on `PATH` (the main checkout has a populated
  `node_modules`). If the stack cannot be started within a reasonable
  effort, report the visual check as not done rather than implying it
  passed; the component tests are the fallback evidence for layout and
  grouping. Do not install a Docker stack just to take a screenshot if
  it blocks the work — state the trade-off instead.
- No MCP impact and no schema change: state both in the PR description.

## What's left to the builder

- Exact MUI `Autocomplete` prop wiring (`value` kept `null`, input
  controlled via `inputValue`) and the `renderInput`/`renderOption`
  markup, following existing MUI usage in the shell.
- Where the search bar sits relative to the empty-state message and the
  reorder controls, as long as it is above the tiles and hidden in
  Reorder mode.
