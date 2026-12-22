# Home Page Search Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a search bar on the `/app` home page that finds applications first, then pages, filtered server-side by permissions and active modules.

**Architecture:** The Server Component `page.tsx` builds a serializable search index (tiles + `headerMenus()` lines) once, with permission/active filtering; the client runs a pure, tested `searchHome` over that index inside a MUI `Autocomplete` in `Menu.tsx`. Shared `fold`/`titleize` helpers live in `src/lib/`.

**Tech Stack:** Next.js 16, React 19, MUI 9, TypeScript, Vitest + Testing Library, pnpm 12.18.0 (via `npx -y pnpm@12.18.0`; `pnpm` is not on `PATH` in this environment).

**Spec:** `docs/superpowers/specs/2026-12-21-home-page-search-design.md`

## Global Constraints

- Branch: `feat/home-page-search`, cut from `dev` at `ea43ffb8`. Never work on the open `fix/website-stale-event-cache` PR #148.
- Caps: at most **6** `module` entries and **8** `page` entries in `searchHome` output; empty/whitespace-only query returns `[]`.
- Order: all `module` entries before all `page` entries, then score ascending, then translated label by locale compare.
- Scores (first token against the entry's own label): `0` = label starts with it, `1` = a word of the label starts with it, `2` = label contains it, `3` = only the application's label matches (pages only).
- `href` values in entries are module-relative (e.g. `/sale/taxes`), with no `erpPath` prefix; `erpPath` is applied only at navigation time in `Menu.tsx`.
- No client-barrel (`@eerp/core-front`) import into a Server Component; no `server-only` import into a Client Component.
- `No results` already exists in `shell.pot`/`fr.po` — reuse it; only `Search applications and pages…`, `Applications`, `Pages` are new msgids.
- No MCP impact, no schema change, no `tools/eerp-upgrade` step.
- Verification gates: `make test-front` (install + core-front build + lint + typecheck + coverage, 80% thresholds), then `make test` before pushing.

## Review Focus

1. A query matching only a page's *application* label (score 3, e.g. `sale` finds the `Taxes` page under Sale) — pinned by a `home-search.test.ts` case in Task 2.
2. A group child with a missing permission is dropped while its siblings survive — pinned by a `page.test.tsx` builder case in Task 3.
3. A page whose `href` equals a module entry's `href` (the module's own first route) is not offered twice — pinned by a global-dedup `page.test.tsx` case in Task 3.
4. Selecting a result pushes once with `erpPath(href)` and clears the input — pinned by a `Menu.test.tsx` case in Task 5 (the setup stub's `useRouter` returns a fresh `vi.fn()` per call, so the test must mock `next/navigation` itself).
5. Translated labels drive both matching and ordering when `t` is not the identity — pinned by a fake-`t` `home-search.test.ts` case in Task 2.

---

## File Structure

- Create: `core-front/apps/shell/src/lib/fold.ts` — the accent/case-insensitive normaliser, extracted from `Collection.tsx`.
- Create: `core-front/apps/shell/src/lib/titleize.ts` — the slug-to-title mapping, extracted from `Menu.tsx`.
- Create: `core-front/apps/shell/app/app/home-search.ts` — client-safe pure search: `HomeSearchEntry` + `searchHome`.
- Create: `core-front/apps/shell/app/app/home-search-index.ts` — server-only index builder: `buildHomeSearchIndex`.
- Modify: `core-front/apps/shell/src/pos/ui/Collection.tsx` — import + re-export `fold`.
- Modify: `core-front/apps/shell/app/app/Menu.tsx` — use shared `titleize`; add the search `Autocomplete`.
- Modify: `core-front/apps/shell/app/app/page.tsx` — build and pass `searchEntries`.
- Modify: `core-front/packages/core-front/server.ts` — re-export `./src/auth/permissions` (`hasPermission`).
- Modify: `core-front/apps/shell/i18n/shell.pot`, `core-front/apps/shell/i18n/fr.po` — 3 new msgids.
- Modify: `core-front/CLAUDE.md` — "Home search" row in the Conventions table.
- Tests: `src/lib/fold.test.ts`, `src/lib/titleize.test.ts`, `app/app/home-search.test.ts`, additions to `app/app/page.test.tsx` and `app/app/Menu.test.tsx`.

Single-file test command (from the repo root, after `pnpm install`):

```bash
cd core-front && npx -y pnpm@12.18.0 --filter @eerp/core-front build && \
  npx -y pnpm@12.18.0 --filter @eerp/shell exec vitest run app/app/home-search.test.ts
```

The core-front build is required before any shell test that imports `@eerp/core-front` or `@eerp/core-front/server`, because the shell resolves the package through `dist/`.

### Task 1: Shared `fold` and `titleize` helpers

**Files:**
- Create: `core-front/apps/shell/src/lib/fold.ts`, `core-front/apps/shell/src/lib/titleize.ts`
- Create tests: `core-front/apps/shell/src/lib/fold.test.ts`, `core-front/apps/shell/src/lib/titleize.test.ts`
- Modify: `core-front/apps/shell/src/pos/ui/Collection.tsx`, `core-front/apps/shell/app/app/Menu.tsx`

**Interfaces:**
- Produces: `export const fold: (s: string) => string` in `@/lib/fold`; `export function titleize(slug: string): string` in `@/lib/titleize`.
- Consumes: nothing new.

- [ ] **Step 1: Install workspace dependencies (once, in this worktree)**

```bash
cd core-front && npx -y pnpm@12.18.0 install --frozen-lockfile
```

Expected: install completes; `core-front/node_modules/.bin/vitest` exists.

- [ ] **Step 2: Write the failing tests**

`fold.test.ts`: `fold('Crème BRÛLÉE')` is `'creme brulee'`; `fold('École')` is `'ecole'`; `fold('Sale')` is `'sale'`.

`titleize.test.ts`: `titleize('crm')` is `'Crm'`; `titleize('stock_manager')` is `'Stock Manager'`; `titleize('product-variant')` is `'Product Variant'`; `titleize('')` is `''`.

- [ ] **Step 3: Run them to verify they fail**

```bash
cd core-front/apps/shell && npx -y pnpm@12.18.0 vitest run src/lib/fold.test.ts src/lib/titleize.test.ts
```

Expected: FAIL — modules not found.

- [ ] **Step 4: Create the two helpers, copying the existing implementations verbatim**

`fold.ts`: `export const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()` with the existing `Collection.tsx` doc comment.

`titleize.ts`: the existing `Menu.tsx` body (split on `/[-_\s]+/`, capitalise each word, join with `' '`) with its existing doc comment.

- [ ] **Step 5: Rewire the existing callers**

In `Collection.tsx`, delete the local `fold` definition and add `export { fold } from '@/lib/fold'` (re-export keeps `Collection.test.tsx`'s `import { fold } from './Collection'` working).

In `Menu.tsx`, delete the local `titleize` function and add `import { titleize } from '@/lib/titleize'`. Leave the other two copies (`app/app/[...module]/resolve.ts`, `src/components/AppTopBar.tsx`) untouched.

- [ ] **Step 6: Run the affected tests**

```bash
cd core-front/apps/shell && npx -y pnpm@12.18.0 vitest run src/lib/fold.test.ts src/lib/titleize.test.ts src/pos/ui/Collection.test.tsx app/app/Menu.test.tsx app/app/page.test.tsx
```

Expected: all PASS.

- [ ] **Step 7: Commit**

```bash
git add core-front/apps/shell/src/lib/fold.ts core-front/apps/shell/src/lib/fold.test.ts \
  core-front/apps/shell/src/lib/titleize.ts core-front/apps/shell/src/lib/titleize.test.ts \
  core-front/apps/shell/src/pos/ui/Collection.tsx core-front/apps/shell/app/app/Menu.tsx
git commit -m "refactor(front): shared fold and titleize helpers"
```

### Task 2: Pure `searchHome` in `home-search.ts`

**Files:**
- Create: `core-front/apps/shell/app/app/home-search.ts`
- Create test: `core-front/apps/shell/app/app/home-search.test.ts`

**Interfaces:**
- Produces: `HomeSearchEntry` (fields `id`, `kind: 'module' | 'page'`, `label`, `moduleName`, `moduleLabel`, `href`) and `searchHome(query: string, entries: HomeSearchEntry[], t: (s: string) => string): HomeSearchEntry[]`.
- Consumes: `fold` from `@/lib/fold`. Client-safe only: no React, no `@eerp/core-front/server`.

- [ ] **Step 1: Write the failing tests**

Fixtures (identity `t = (s) => s` unless stated):

```ts
const entries: HomeSearchEntry[] = [
  { id: 'module:crm', kind: 'module', label: 'Crm', moduleName: 'crm', moduleLabel: 'Crm', href: '/crm/contacts' },
  { id: 'module:sale', kind: 'module', label: 'Sale', moduleName: 'sale', moduleLabel: 'Sale', href: '/sale/quotes' },
  { id: 'page:sale:taxes', kind: 'page', label: 'Taxes', moduleName: 'sale', moduleLabel: 'Sale', href: '/sale/taxes' },
  { id: 'page:sale:dashboard', kind: 'page', label: 'Dashboard', moduleName: 'sale', moduleLabel: 'Sale', href: '/sale/dashboard' },
  { id: 'page:crm:dashboard', kind: 'page', label: 'Dashboard', moduleName: 'crm', moduleLabel: 'Crm', href: '/crm/dashboard' },
]
```

Cases to assert:

- `'ecole'` finds a page labelled `École` (accent-insensitive); `'CRM'` finds `Crm` (case-insensitive).
- Multi-token AND: `'sale taxes'` returns only `page:sale:taxes`; `'sale dashboard'` returns both dashboards but not `Taxes`.
- Modules always before pages: query `'a'` (or `'sale'`) returns the `Sale` module before every page, even a page scoring better.
- Score 3: query `'sale'` includes `page:sale:taxes` (only its application label matches); a page whose label does not match and whose application does not match is excluded.
- Scoring order: query `'tax'` over labels `Taxes` (score 0, label starts with it), `Taxation` (score 1, a word starts with it), `Retax` (score 2, label contains it but no word starts with it), and a page whose label does not match while its application label does (score 3). Assert the exact id order.
- Word-start score: `'tax'` finds `'My Taxes'` (a word starts with it) and ranks it ahead of `'Retax'` (contains only).
- Limits: 8 modules + 2 pages matching `'a'` returns 6 modules and 2 pages; 10 pages matching returns 8 pages.
- Empty and whitespace-only queries return `[]`.
- Fake `t`: map `'Crm' -> 'Gestion des contacts'`, `'Sale' -> 'Ventes'`; query `'ventes'` finds the `Sale` module and `page:sale:*` entries; query `'sale'` finds nothing.

- [ ] **Step 2: Run to verify failure**

```bash
cd core-front/apps/shell && npx -y pnpm@12.18.0 vitest run app/app/home-search.test.ts
```

Expected: FAIL — `home-search.ts` does not exist.

- [ ] **Step 3: Implement `searchHome`**

Algorithm (from the spec): empty/whitespace query → `[]`. Fold the query and split on whitespace into tokens. For each entry, compute `labelT = t(label)`, `moduleLabelT = t(moduleLabel)`, folded forms; a token matches when the folded label contains it, or (page only) the folded application label contains it; every token must match. Score from the first token against the folded label: `startsWith` → 0, some word (split on `/[^a-z0-9]+/`, empties dropped) `startsWith` → 1, `includes` → 2, else 3. Sort by kind rank (module 0, page 1), score, then `labelT.localeCompare(otherLabelT)`. Slice modules to 6 and pages to 8, return modules then pages.

- [ ] **Step 4: Run to verify pass**

```bash
cd core-front/apps/shell && npx -y pnpm@12.18.0 vitest run app/app/home-search.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add core-front/apps/shell/app/app/home-search.ts core-front/apps/shell/app/app/home-search.test.ts
git commit -m "feat(front): pure home search ranking for applications and pages"
```

### Task 3: Server-side index builder + `hasPermission` on the server barrel

**Files:**
- Modify: `core-front/packages/core-front/server.ts`
- Create: `core-front/apps/shell/app/app/home-search-index.ts`
- Modify test: `core-front/apps/shell/app/app/page.test.tsx`

**Interfaces:**
- Produces: `buildHomeSearchIndex(menu: MenuModule[], headerMenus: ModuleHeaderMenus[], permissions: string[]): HomeSearchEntry[]`, imported by `page.tsx` (Task 4) and `page.test.tsx`.
- Consumes: `HomeSearchEntry` from `./home-search`; `hasPermission` from `@eerp/core-front/server`; `titleize` from `@/lib/titleize`; types `MenuModule`, `ModuleHeaderMenus` from `@eerp/core-front/server`.

- [ ] **Step 1: Write the failing tests in `page.test.tsx`**

Import `buildHomeSearchIndex` from `./home-search-index`. Fixtures:

```ts
const descriptor = { entity: 'crm', viewType: 'tree', fields: [] } // reuse the file's existing descriptor
const menu = [
  { name: 'crm', displayName: 'CRM', routes: [{ path: '/crm/contacts', descriptor }] },
  { name: 'sale', routes: [{ path: '/sale/quotes', descriptor, navQuery: undefined }] },
] as unknown as MenuModule[]
const headerMenus = [
  { module: 'crm', menus: [{ name: '/crm/contacts', label: 'Contacts', entries: [
      { kind: 'line', label: 'Contacts', path: '/crm/contacts' },
      { kind: 'line', label: 'Secret', path: '/crm/secret', permission: 'crm:secret:read' },
      { kind: 'line', label: 'One contact', path: '/crm/contacts/:id' },
      { kind: 'group', label: 'More', children: [
          { kind: 'line', label: 'Reports', path: '/crm/reports' },
          { kind: 'line', label: 'Hidden report', path: '/crm/hidden', permission: 'crm:hidden:read' },
      ]},
  ]}]},
  { module: 'stock', menus: [{ name: 'x', label: 'X', entries: [{ kind: 'line', label: 'Stock', path: '/stock' }] }] },
] as unknown as ModuleHeaderMenus[]
```

Cases (call `buildHomeSearchIndex(menu, headerMenus, ['crm:contacts:read'])`):

- Contains module entries `module:crm` (`label: 'CRM'`, `href: '/crm/contacts'`) and `module:sale` (`label: 'Sale'` via `titleize`, `href: '/sale/quotes'`), plus `module:settings` (`label: 'Settings'`, `href: '/settings'`).
- No entry for `stock` (absent from `menu` — inactive/unpermitted modules never appear).
- `Secret` and `Hidden report` are absent (permission missing); `Reports` (group child) is present with `moduleLabel: 'CRM'`.
- `One contact` is absent (`:id` path).
- No duplicate `href`: the `Contacts` page line duplicates the `crm` module href, so exactly one entry has `href === '/crm/contacts'` (the module entry).
- A `navQuery` on `routes[0].descriptor` is appended to the module entry's `href` (second call with a `navQuery: '?filter[active]=true'` route).

- [ ] **Step 2: Run to verify failure**

```bash
cd core-front/apps/shell && npx -y pnpm@12.18.0 vitest run app/app/page.test.tsx
```

Expected: FAIL — `home-search-index.ts` does not exist (existing tests in the file still pass).

- [ ] **Step 3: Re-export `hasPermission` from the server barrel**

In `core-front/packages/core-front/server.ts`, next to the `guards` export, add:

```ts
// Pure permission matcher (isomorphic; also on the client barrel) — server code
// (the home search index) needs it without importing the client barrel.
export * from './src/auth/permissions'
```

Rebuild the package so `dist/server.js` carries it:

```bash
cd core-front && npx -y pnpm@12.18.0 --filter @eerp/core-front build
```

Expected: build succeeds.

- [ ] **Step 4: Implement `buildHomeSearchIndex`**

Follow the spec: module entries first (skip modules with no route; `label = displayName || titleize(name)`; `href = routes[0].path + (routes[0].descriptor.navQuery ?? '')`), then the Settings module entry; then, for header-menu groups whose `module` is in `menu`, flatten entries (line → itself, group → children), dropping lines with a `permission` failing `hasPermission(permissions, …)`, paths containing `':'`, and `href`s already seen (seed the seen set with module hrefs). `moduleLabel` comes from the owning module's `displayName || titleize(name)`.

- [ ] **Step 5: Run to verify pass**

```bash
cd core-front/apps/shell && npx -y pnpm@12.18.0 vitest run app/app/page.test.tsx
```

Expected: PASS, including the pre-existing order/reorder tests.

- [ ] **Step 6: Commit**

```bash
git add core-front/packages/core-front/server.ts core-front/apps/shell/app/app/home-search-index.ts core-front/apps/shell/app/app/page.test.tsx
git commit -m "feat(front): build the home search index server-side"
```

Note: `core-front/packages/core-front/dist/` is build output — check `git status` before committing; if `dist/` is tracked, do not commit a rebuilt dist unless the repo normally does (it is generated by `run-front-tests`; leave it out).

### Task 4: Wire `page.tsx` to pass `searchEntries`

**Files:**
- Modify: `core-front/apps/shell/app/app/page.tsx`

**Interfaces:**
- Consumes: `buildHomeSearchIndex` from `./home-search-index` (Task 3).
- Produces: `<Menu menu={menu} icons={icons} order={…} searchEntries={searchEntries} />`.

- [ ] **Step 1: Wire the index**

In `HomePage`, after the `menu` filter, compute:

```ts
const searchEntries = buildHomeSearchIndex(menu, moduleRegistry.headerMenus(), identity.permissions)
```

and pass `searchEntries={searchEntries}` to `<Menu />`. Do not change the icon resolution, `requireAuth`, or `active` filtering.

- [ ] **Step 2: Typecheck the shell**

```bash
cd core-front && npx -y pnpm@12.18.0 --filter @eerp/shell typecheck
```

Expected: PASS (its `pretypecheck` regenerates the module manifest).

- [ ] **Step 3: Commit**

```bash
git add core-front/apps/shell/app/app/page.tsx
git commit -m "feat(front): pass the home search index to the menu"
```

### Task 5: Search `Autocomplete` in `Menu.tsx`

**Files:**
- Modify: `core-front/apps/shell/app/app/Menu.tsx`
- Modify test: `core-front/apps/shell/app/app/Menu.test.tsx`

**Interfaces:**
- Consumes: `searchHome`, `HomeSearchEntry` from `./home-search`; `useRouter` from `next/navigation`; `erpPath` (already imported).
- Produces: `MenuProps.searchEntries?: HomeSearchEntry[]` (default `NO_SEARCH_ENTRIES`).

- [ ] **Step 1: Write the failing tests in `Menu.test.tsx`**

Mock the router at file level (the setup stub returns a fresh `vi.fn()` per call, so it cannot be asserted on):

```ts
const { push } = vi.hoisted(() => ({ push: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }))
```

Reset `push` in `beforeEach`. Fixtures: `searchEntries` with one module (`Crm`, `/crm/contacts`) and two pages (`Dashboard` under `Crm`, `Taxes` under `Sale`), plus a second module entry for `Sale`.

Cases:

- Typing `crm` in the search input shows options grouped Applications before Pages: `getAllByRole('option')` names start with the `Crm` application, then the `Dashboard` page (its text includes the secondary application label).
- Choosing the `Taxes` page option calls `push` once with `'/app/sale/taxes'` (`erpPath('/sale/taxes')`) and clears the input value.
- Without `searchEntries`, `screen.queryByLabelText(/search applications and pages/i)` is not in the document.
- With `searchEntries`, after clicking `Reorder`, the search input is not in the document.
- Existing tile/icon tests stay green.

- [ ] **Step 2: Run to verify failure**

```bash
cd core-front/apps/shell && npx -y pnpm@12.18.0 vitest run app/app/Menu.test.tsx
```

Expected: FAIL — no search input is rendered.

- [ ] **Step 3: Implement the Autocomplete**

- Add `searchEntries?: HomeSearchEntry[]` to `MenuProps` and a stable `const NO_SEARCH_ENTRIES: HomeSearchEntry[] = []` beside `NO_ICONS`/`NO_ORDER`.
- State: `const [inputValue, setInputValue] = useState('')`, `const router = useRouter()`.
- Render, above the tile grid (after the reorder-control stack, before the `reordering ? … : …` branch), only when `!reordering && searchEntries.length > 0`:

```tsx
<Box sx={{ maxWidth: 480, mx: 'auto', mb: 3 }}>
  <Autocomplete
    options={searchHome(inputValue, searchEntries, t)}
    filterOptions={(o) => o}
    autoHighlight
    clearOnEscape
    value={null}
    inputValue={inputValue}
    onInputChange={(_, v) => setInputValue(v)}
    onChange={(_, option) => { if (option) { router.push(erpPath(option.href)); setInputValue('') } }}
    groupBy={(o) => (o.kind === 'module' ? t('Applications') : t('Pages'))}
    getOptionLabel={(o) => t(o.label)}
    isOptionEqualToValue={(a, b) => a.id === b.id}
    noOptionsText={t('No results')}
    renderOption={(props, option) => (
      <li {...props} key={option.id}>
        <ListItemText primary={t(option.label)} secondary={option.kind === 'page' ? t(option.moduleLabel) : undefined} />
      </li>
    )}
    renderInput={(params) => (
      <TextField {...params} placeholder={t('Search applications and pages…')} aria-label={t('Search applications and pages…')} />
    )}
  />
</Box>
```

Adjust the `renderOption` spread/`key` to MUI 9's signature if `typecheck` complains (props already carries a key in some versions — then drop the explicit `key`).

- [ ] **Step 4: Run to verify pass**

```bash
cd core-front/apps/shell && npx -y pnpm@12.18.0 vitest run app/app/Menu.test.tsx app/app/page.test.tsx
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add core-front/apps/shell/app/app/Menu.tsx core-front/apps/shell/app/app/Menu.test.tsx
git commit -m "feat(front): home page search bar over applications and pages"
```

### Task 6: i18n (en + fr)

**Files:**
- Modify: `core-front/apps/shell/i18n/shell.pot`, `core-front/apps/shell/i18n/fr.po`

**Interfaces:** None (catalog entries only).

- [ ] **Step 1: Add the three msgids**

In both files, adjacent to the existing `msgid "No results"` block, add (blank line between entries, matching the surrounding style):

```
msgid "Search applications and pages…"
msgstr ""                                   (shell.pot)
msgstr "Rechercher des applications et des pages…"   (fr.po)

msgid "Applications"
msgstr ""                                   (shell.pot)
msgstr "Applications"                       (fr.po)

msgid "Pages"
msgstr ""                                   (shell.pot)
msgstr "Pages"                              (fr.po)
```

Use the ellipsis character `…` exactly as in `No results`/`Searching…`. Do not add a second `No results` entry.

- [ ] **Step 2: Verify no duplicates**

```bash
rg -c 'msgid "Applications"|msgid "Pages"|msgid "Search applications and pages…' core-front/apps/shell/i18n/shell.pot core-front/apps/shell/i18n/fr.po
```

Expected: `1` per msgid per file (3 total each).

- [ ] **Step 3: Commit**

```bash
git add core-front/apps/shell/i18n/shell.pot core-front/apps/shell/i18n/fr.po
git commit -m "feat(front): translate the home search strings"
```

### Task 7: Docs row and full verification

**Files:**
- Modify: `core-front/CLAUDE.md`

**Interfaces:** None.

- [ ] **Step 1: Add the "Home search" row**

In the Conventions table, after the `ERP base path (erpPath)` row, add one row:

| Home search | `app/app/page.tsx` builds the index server-side with `buildHomeSearchIndex(menu, moduleRegistry.headerMenus(), identity.permissions)` — modules (already permission- and active-filtered) plus the Settings tile, then header-menu lines for those modules only, dropping permission-missing, `:param`, and duplicate-`href` lines. `Menu.tsx` searches it client-side with the pure `searchHome` (accent-insensitive, multi-token AND, applications before pages, max 6 modules / 8 pages) via an MUI `Autocomplete`; hidden in Reorder mode. |

- [ ] **Step 2: Run the frontend gate**

```bash
make test-front
```

Expected: install, core-front build, lint, typecheck, and `test:coverage` all PASS (80% thresholds). If `pnpm` resolution fails, use the Makefile's own `PNPM ?= npx -y pnpm@12.18.0` default — do not install a different pnpm version.

- [ ] **Step 3: Run the full gate before pushing**

```bash
make test
```

Expected: PASS (backend + pdf-service + frontend + cron builder). Report any failure verbatim instead of claiming success.

- [ ] **Step 4: Visual check (attempt, report honestly)**

Start the frontend dev server (`make run-front-dev`, or `cd core-front && npx -y pnpm@12.18.0 --filter @eerp/shell dev` after `pnpm install`) and drive it with `agent-browser` (binary present; Chrome present). The `/app` home page requires an authenticated session and backend data: if the Docker dev stack (`make bootstrap` / `make run`) is not running, attempt to start it only if it looks cheap; otherwise record the visual check as **not done** in the PR description and rely on the component tests. If reachable: screenshot the search bar above the tiles, type a query, and confirm grouped results and navigation.

- [ ] **Step 5: Commit the doc row**

```bash
git add core-front/CLAUDE.md
git commit -m "docs(front): home search convention"
```

- [ ] **Step 6: Open the PR**

Push `feat/home-page-search` and open a PR against `dev`, stating: the feature, the server-side index and permission filtering, the test evidence from Steps 2–3 (exact commands and results), the visual-check outcome from Step 4 (done or not done, with reason), and explicitly **no MCP impact** and **no schema change**.
