# ERP Home Launcher, Adaptive Centering & Unified Icons Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restore centered square app tiles on the ERP home screen in the new visual style, introduce principled 3-tier adaptive centering on wide viewports, and replace all fallback letters/emojis across hubs, modules, and app lists with unified Font Awesome 7 icons.

**Architecture:** Extend `layout` tokens in `@eerp/core-front` with `homeMaxWidth`, `hubMaxWidth`, and `simpleFormMaxWidth`, add a `hub` variant to `SettingsPage`, auto-center compact single-column forms and dashboards in `renderers.tsx`, update `Menu.tsx` to centered square cards, and wire Font Awesome 7 Solid icons through `solid-icon.ts`, `icons.ts`, module manifests, `SettingsHub`, `WebsiteHub`, `AppsList`, and `CatalogRenderer`.

**Tech Stack:** TypeScript, React 19, Next.js 16, MUI 9, `@fortawesome/free-solid-svg-icons` (v7), Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-25-erp-home-centering-icons-design.md`

## Global Constraints

- Keep Font Awesome 7 Solid as the sole icon pack (zero new npm dependencies).
- Never import the full `fas` map into client bundles: client-side icons live explicitly in `packages/core-front/src/views/icons.ts`; server-side arbitrary lookup stays in `packages/core-front/src/views/solid-icon.ts`.
- Keep existing exported constants (`layout.formMaxWidth`, `layout.contentMaxWidth`) unchanged; only add new tokens.
- Keep `SettingsPage` variants backward-compatible (`'column' | 'hub' | 'wide'`, default `'wide'`).
- Never narrow full-width data views (lists/trees, Gantt, Kanban, Calendar, Graph, WBS, PERT, OBS, Risk, Insights, PBS, Matrix, multi-column/notebook/table/chatter forms, table-based settings pages).
- Preserve all existing permissions, keyboard navigation, light/dark token contrast, and 0 horizontal overflow at `320px`–`1920px`.

## Review Focus

1. **Phone width (`320px`) square home tiles:** Fixed `112px` or oversized 2-column gaps could overflow `320px` (`320 - 24 = 296px` inner width); tiles on `< 768px` must use fluid `minmax(0, 140px)` tracks so 2 columns always fit inside `296px` with zero overflow.
2. **Legacy FA5 icon names in third-party/existing `module.json`:** `solidIcon('shopping-cart')` returned `undefined` in FA7; alias normalization must handle legacy names and still return `undefined` for genuinely unknown names.
3. **Complex form mistakenly narrowed by `FormRenderer`:** Any form with `columns >= 2`, a `notebook`, an embedded relation (`one2many`/`many2many`), a `geo`/`table`/`html`/`code`/`carousel`/`dependencies`/`mindmap` field, or a visible side-by-side chatter panel must remain full width (`100%`).
4. **`CatalogRenderer` backward compatibility:** Existing callers/tests passing a plain string icon (or custom emoji) or `undefined` must continue to work cleanly while FA7 `IconDefinition` or icon names render `<FontAwesomeIcon>` and missing icons fall back to the `cubes` FA7 icon (never a bare single letter).
5. **Existing `SettingsHub` / `AppsList` / `Menu` unit tests:** Updating variants (`wide` → `hub`) and replacing letter monograms with icons must update all owning tests cleanly without losing assertions on ordering, keyboard nav, permissions, or long-label wrapping.

---

### Task 1: Unified Font Awesome 7 Icon Registry, FA5 Alias Resolution & Module Manifests

**Files:**
- Modify: `core-front/packages/core-front/src/views/solid-icon.ts`
- Create: `core-front/packages/core-front/src/views/solid-icon.test.ts`
- Modify: `core-front/packages/core-front/src/views/icons.ts`
- Modify: `core/modules/pos/module.json`
- Modify: `core/modules/auth/module.json`
- Modify: `core/modules/company/module.json`
- Modify: `core/modules/cron/module.json`
- Modify: `core/modules/notify/module.json`
- Modify: `core/modules/payment_stripe/module.json`
- Modify: `core/modules/payment_sumup/module.json`
- Modify: `core/modules/reportlayout/module.json`
- Modify: `core/modules/crminheritdemo/module.json`

**Interfaces:**
- Produces:
  - `solidIcon(name: string | undefined): IconDefinition | undefined` (resolves canonical FA7 names and common FA5 aliases including `'shopping-cart'` → `'cart-shopping'`, `'cog'` → `'gear'`, `'search'` → `'magnifying-glass'`, `'edit'` → `'pen'`, `'times'` → `'xmark'`).
  - `byPrefixAndName.fas` entries for: `'sliders'`, `'language'`, `'cubes'`, `'users'`, `'key'`, `'shield-halved'`, `'scale-balanced'`, `'envelope'`, `'code'`, `'database'`, `'coins'`, `'robot'`, `'paper-plane'`, `'cart-shopping'`, `'credit-card'`, `'flask'`, `'building-columns'`, `'puzzle-piece'`, `'arrow-up'`, `'arrow-down'`, `'file-invoice-dollar'`, `'handshake'`, `'list-check'`, `'warehouse'`.

- [ ] **Step 1: Write failing tests in `core-front/packages/core-front/src/views/solid-icon.test.ts`**

Test:
- `solidIcon('cart-shopping')` returns a defined `IconDefinition` with `iconName === 'cart-shopping'`.
- `solidIcon('shopping-cart')` resolves via FA5 alias to `iconName === 'cart-shopping'`.
- `solidIcon('cog')` resolves to `'gear'`, `solidIcon('not-a-real-icon')` returns `undefined`, `solidIcon(undefined)` returns `undefined`.
- Every `core/modules/*/module.json` defines a `menu_icon` that resolves via `solidIcon()`.
- All newly required client icons (`sliders`, `language`, `cubes`, `users`, `key`, `shield-halved`, `scale-balanced`, `envelope`, `code`, `database`, `coins`, `robot`, `paper-plane`, `cart-shopping`, `puzzle-piece`, `arrow-up`, `arrow-down`) are present in `byPrefixAndName.fas`.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd core-front/packages/core-front && pnpm exec vitest run src/views/solid-icon.test.ts`
Expected: FAIL (`shopping-cart` undefined, missing module `menu_icon`s, missing `byPrefixAndName.fas` entries).

- [ ] **Step 3: Implement alias fallback in `solid-icon.ts`, register icons in `icons.ts`, and update module `menu_icon`s**

- In `solid-icon.ts`: add `const ALIASES: Record<string, string> = { 'shopping-cart': 'cart-shopping', cog: 'gear', search: 'magnifying-glass', edit: 'pen', times: 'xmark' }` and look up `byName.get(name) ?? byName.get(ALIASES[name] ?? '')`.
- In `icons.ts`: import and add the 24 Solid icons listed in Interfaces to `BUILT_IN`.
- Update `module.json` files:
  - `pos`: `"menu_icon": "cart-shopping"`
  - `auth`: `"menu_icon": "shield-halved"`
  - `company`: `"menu_icon": "building-columns"`
  - `cron`: `"menu_icon": "clock"`
  - `notify`: `"menu_icon": "bell"`
  - `payment_stripe`: `"menu_icon": "credit-card"`
  - `payment_sumup`: `"menu_icon": "credit-card"`
  - `reportlayout`: `"menu_icon": "file-pdf"`
  - `crminheritdemo`: `"menu_icon": "flask"`

- [ ] **Step 4: Build `@eerp/core-front` and run tests**

Run: `cd core-front && pnpm --filter @eerp/core-front build && pnpm --filter @eerp/core-front exec vitest run src/views/solid-icon.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add core-front/packages/core-front/src/views/solid-icon.ts core-front/packages/core-front/src/views/solid-icon.test.ts core-front/packages/core-front/src/views/icons.ts core/modules/*/module.json
git commit -m "feat(ui): unify Font Awesome 7 icon registry, FA5 aliases and module menu_icons"
```

---

### Task 2: 3-Tier Adaptive Width Tokens, `SettingsPage` `hub` Variant & Smart Centering in Renderers

**Files:**
- Modify: `core-front/packages/core-front/src/views/tokens.ts`
- Modify: `core-front/packages/core-front/src/views/tokens.test.ts`
- Modify: `core-front/packages/core-front/src/views/renderers.tsx`
- Modify: `core-front/packages/core-front/src/views/renderers.test.tsx`
- Modify: `core-front/apps/shell/src/components/SettingsPage.tsx`
- Modify: `core-front/apps/shell/src/components/SettingsPage.test.tsx`
- Modify: `core-front/apps/shell/app/app/appstore/page.tsx`
- Modify: `core-front/apps/shell/app/app/settings/users/page.tsx`

**Interfaces:**
- Produces:
  - `layout.homeMaxWidth = 920`
  - `layout.hubMaxWidth = 1080`
  - `layout.simpleFormMaxWidth = 820`
  - `isWideFormDescriptor(descriptor: ViewDescriptor<any>, showChatter: boolean): boolean` (exported helper in `renderers.tsx` for deterministic unit testing).
  - `SettingsPageVariant = 'column' | 'hub' | 'wide'` (`column` -> `maxWidth: 720, mx: 'auto'`; `hub` -> `maxWidth: layout.hubMaxWidth, mx: 'auto'`; `wide` -> full width).

- [ ] **Step 1: Write failing tests in `tokens.test.ts`, `renderers.test.tsx`, and `SettingsPage.test.tsx`**

- In `tokens.test.ts`: assert `layout.homeMaxWidth === 920`, `layout.hubMaxWidth === 1080`, `layout.simpleFormMaxWidth === 820`, while `layout.formMaxWidth === 560` and `layout.contentMaxWidth === 1280` remain intact.
- In `renderers.test.tsx`:
  - Assert `isWideFormDescriptor` returns `false` for a simple 2-field single-column form without chatter, and `true` when any of: `showChatter` is true, layout contains a `notebook`, layout contains a group with `columns >= 2`, or a field is `one2many`/`many2many`/`geo`/`table`/`html`/`code`/`carousel`/`dependencies`/`mindmap`.
  - Assert `FormRenderer` applies `maxWidth: 820px` and `margin-left: auto; margin-right: auto` on a simple form (no chatter), and `maxWidth: 100%` on a multi-column/notebook/chatter form.
  - Assert `DashboardRenderer` caps its container at `maxWidth: 1080px` centered (`margin-left: auto; margin-right: auto`).
- In `SettingsPage.test.tsx`: assert `variant="hub"` sets `data-settings-variant="hub"` and `maxWidth: 1080px`, `mx: auto`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd core-front && pnpm --filter @eerp/core-front exec vitest run src/views/tokens.test.ts src/views/renderers.test.tsx && pnpm --filter @eerp/shell exec vitest run src/components/SettingsPage.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement tokens, `isWideFormDescriptor` + `FormRenderer`/`DashboardRenderer` centering, `SettingsPage` `hub` variant, and update `appstore/page.tsx` & `users/page.tsx`**

- `tokens.ts`: add `homeMaxWidth: 920`, `hubMaxWidth: 1080`, `simpleFormMaxWidth: 820` to `layout`.
- `renderers.tsx`:
  - Export `isWideFormDescriptor(descriptor, showChatter)` checking `showChatter`, tree-walk of `normalizeLayout(descriptor)` for `kind === 'notebook'` or `kind === 'group' && (node.columns ?? 1) >= 2`, and field check for wide types/widgets (`type === 'geo'` or `relation?.kind === 'one2many' || relation?.kind === 'many2many'` or `widget` in `['table', 'html', 'code', 'carousel', 'dependencies', 'mindmap', 'relation-summary', 'geo_point', 'geo_shape']`).
  - In `FormRenderer`, when `!isWideFormDescriptor(descriptor, showChatter)` (and not embedded in a compact dialog), apply `sx={{ maxWidth: layout.simpleFormMaxWidth, width: '100%', mx: 'auto' }}`; otherwise `sx={{ maxWidth: '100%', width: '100%' }}`.
  - In `DashboardRenderer`, wrap the dashboard content in a centered `<Box sx={{ maxWidth: layout.hubMaxWidth, width: '100%', mx: 'auto' }}>`.
- `SettingsPage.tsx`: add `'hub'` to `SettingsPageVariant` mapping to `{ maxWidth: layout.hubMaxWidth, width: '100%', mx: 'auto' }`.
- `app/app/appstore/page.tsx`: cap the `<Container>` at `sx={{ maxWidth: layout.hubMaxWidth, width: '100%', mx: 'auto' }}`.
- `app/app/settings/users/page.tsx`: switch `<SettingsPage variant="wide">` to `<SettingsPage variant="hub">`.

- [ ] **Step 4: Build `@eerp/core-front` and run targeted tests**

Run: `cd core-front && pnpm --filter @eerp/core-front build && pnpm --filter @eerp/core-front exec vitest run src/views/tokens.test.ts src/views/renderers.test.tsx && pnpm --filter @eerp/shell exec vitest run src/components/SettingsPage.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add core-front/packages/core-front/src/views/tokens.ts core-front/packages/core-front/src/views/tokens.test.ts core-front/packages/core-front/src/views/renderers.tsx core-front/packages/core-front/src/views/renderers.test.tsx core-front/apps/shell/src/components/SettingsPage.tsx core-front/apps/shell/src/components/SettingsPage.test.tsx core-front/apps/shell/app/app/appstore/page.tsx core-front/apps/shell/app/app/settings/users/page.tsx
git commit -m "feat(ui): add 3-tier adaptive centering tokens for hubs, dashboards and simple forms"
```

---

### Task 3: Centered Square Application Tiles on the Home Launcher (`Menu.tsx`)

**Files:**
- Modify: `core-front/apps/shell/app/app/Menu.tsx`
- Modify: `core-front/apps/shell/app/app/Menu.test.tsx`

**Interfaces:**
- Consumes: `layout.homeMaxWidth` (`920`), `layout.mobileBreakpoint` (`768`), `byPrefixAndName.fas['cubes']`, `byPrefixAndName.fas['gear']`, `byPrefixAndName.fas['arrow-up']`, `byPrefixAndName.fas['arrow-down']`.
- Produces: unchanged `MenuProps`, `orderTiles`, `menuIconColor`, default `Menu` export.

- [ ] **Step 1: Inspect `Menu.test.tsx` and add/update tests for centered square tiles and icon fallback**

Check existing tests in `Menu.test.tsx` and assert:
- The outer container caps width at `layout.homeMaxWidth` (`920px`) and centers via `mx: 'auto'`.
- Each tile renders as a square card (`aspectRatio: '1 / 1'`, `flexDirection: 'column'`, `alignItems: 'center'`, `justifyContent: 'center'`, `borderRadius: '8px'`).
- A module without an icon definition renders the default `cubes` FA7 SVG icon instead of a bare single-letter monogram.
- Phone layout uses `gridTemplateColumns: 'repeat(2, minmax(0, 140px))'` centered (`justifyContent: 'center'`) so 2 columns never overflow `320px`; desktop (`>= 768px`) uses centered square tracks (`repeat(auto-fill, 116px)` with `justifyContent: 'center'`, `gap: 2.5`).

- [ ] **Step 2: Run `Menu.test.tsx` to verify failure**

Run: `cd core-front/apps/shell && pnpm exec vitest run app/app/Menu.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Restyle `Menu.tsx` to centered square tiles in the new ERP flat surface design**

- Wrap `<Container maxWidth={false} disableGutters sx={{ maxWidth: layout.homeMaxWidth, width: '100%', mx: 'auto' }}>`.
- Restyle `MenuTile` as a square tile (`width: '100%'`, `aspectRatio: '1 / 1'`, `display: 'flex'`, `flexDirection: 'column'`, `alignItems: 'center'`, `justifyContent: 'center'`, `gap: 1.25`, `p: 1.5`, `textAlign: 'center'`, `border: '1px solid'`, `borderColor: 'divider'`, `borderRadius: '8px'`, `backgroundColor: 'background.paper'`, `color: 'text.primary'`, `'&:hover': { backgroundColor: 'action.hover', borderColor: 'text.secondary' }`).
- Icon size `28px` (`fontSize: 28`, colored with `color`); when `icon` is missing, render `<FontAwesomeIcon icon={byPrefixAndName.fas['cubes']} />` instead of a bare letter.
- Label: `variant="body2"`, `fontWeight: 600`, `lineHeight: 1.25`, `overflowWrap: 'anywhere'`, centered.
- Grid container: `display: 'grid'`, `gridTemplateColumns: 'repeat(2, minmax(0, 140px))'`, `justifyContent: 'center'`, `gap: 1.5`, `[mobileMediaQuery]: { gridTemplateColumns: 'repeat(auto-fill, 116px)', gap: 2.5 }`.
- Reorder toolbar stays right-aligned inside the same `920px` centered container.

- [ ] **Step 4: Run `Menu.test.tsx`**

Run: `cd core-front/apps/shell && pnpm exec vitest run app/app/Menu.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add core-front/apps/shell/app/app/Menu.tsx core-front/apps/shell/app/app/Menu.test.tsx
git commit -m "feat(ui): restore centered square launcher tiles on Home in the new ERP style"
```

---

### Task 4: Replace All Remaining Letter Monograms & Emojis with Font Awesome 7 Icons (`SettingsHub`, `WebsiteHub`, `AppsList`, `AppStore`, `CatalogRenderer`) + Update `DESIGN.md`

**Files:**
- Modify: `core-front/apps/shell/app/app/settings/sections.ts`
- Modify: `core-front/apps/shell/app/app/settings/SettingsHub.tsx`
- Modify: `core-front/apps/shell/app/app/settings/SettingsHub.test.tsx`
- Modify: `core-front/apps/shell/src/components/website-hub-groups.ts`
- Modify: `core-front/apps/shell/src/components/WebsiteHub.tsx`
- Modify: `core-front/apps/shell/src/components/WebsiteHub.test.tsx`
- Modify: `core-front/apps/shell/app/app/settings/apps/page.tsx`
- Modify: `core-front/apps/shell/src/components/AppsList.tsx`
- Modify: `core-front/apps/shell/src/components/AppsList.test.tsx`
- Modify: `core-front/packages/core-front/src/views/catalog-renderer.tsx`
- Modify: `core-front/packages/core-front/src/views/catalog-renderer.test.tsx`
- Modify: `core-front/apps/shell/app/app/appstore/page.tsx`
- Modify: `DESIGN.md`

**Interfaces:**
- Consumes: Task 1's `solidIcon`, `byPrefixAndName.fas`, and Task 2's `SettingsPage variant="hub"`.
- Produces:
  - `SettingsSection.icon?: string` (FA7 Solid name; set on all 11 entries in `SETTINGS_SECTIONS`).
  - `WEBSITE_HUB_GROUPS` pages each carry `icon: string` (FA7 Solid name; set on all 8 entries).
  - `AppListRow`: optional `iconDef?: IconDefinition` and `color?: string` (alongside `icon?: string` for compatibility).
  - `CatalogRenderer`: renders `<FontAwesomeIcon>` when `icon` is an `IconDefinition` or a known FA7 icon name in `byPrefixAndName.fas`, renders string icons if non-empty custom string, and falls back to `<FontAwesomeIcon icon={byPrefixAndName.fas['cubes']} />` when missing (no single-letter fallback).

- [ ] **Step 1: Write failing tests across `SettingsHub.test.tsx`, `WebsiteHub.test.tsx`, `AppsList.test.tsx`, and `catalog-renderer.test.tsx`**

- `SettingsHub.test.tsx`: assert `data-settings-variant="hub"`, every section renders an `<svg>` FA7 icon (no single-letter monogram span), and custom sections without `icon` fall back to the `gear` SVG icon.
- `WebsiteHub.test.tsx`: assert `data-settings-variant="hub"` and every website settings tile renders an `<svg>` FA7 icon (no single-letter monogram).
- `AppsList.test.tsx`: assert rows with `iconDef` render `<svg>` in a colored icon container, rows with FA icon name string render `<svg>`, and rows without icon render fallback `cubes` `<svg>` (not a single letter).
- `catalog-renderer.test.tsx`: assert `CatalogRenderer` renders `<svg>` for an `IconDefinition` or FA7 icon name (`'puzzle-piece'`), preserves custom emoji/string icons if explicitly passed, and renders fallback `cubes` `<svg>` when `icon` is absent (no bare first-letter avatar).

- [ ] **Step 2: Run tests to verify failure**

Run: `cd core-front && pnpm --filter @eerp/core-front exec vitest run src/views/catalog-renderer.test.tsx && pnpm --filter @eerp/shell exec vitest run app/app/settings/SettingsHub.test.tsx src/components/WebsiteHub.test.tsx src/components/AppsList.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement icon wiring and `hub` centering across all 5 surfaces + document in `DESIGN.md`**

- `sections.ts`: add `icon` to all 11 sections (`user`, `building`, `sliders`, `language`, `cubes`, `users`, `key`, `globe`, `scale-balanced`, `envelope`, `code`).
- `SettingsHub.tsx`: switch to `<SettingsPage variant="hub">`, replace letter monogram with a `36×36` subtle-tinted rounded icon badge rendering `<FontAwesomeIcon icon={byPrefixAndName.fas[section.icon ?? ''] ?? byPrefixAndName.fas['gear']} />` in `primary.main`.
- `website-hub-groups.ts` + `WebsiteHub.tsx`: add `icon` to all 8 pages (`database`, `coins`, `scale-balanced`, `route`, `robot`, `shield-halved`, `users`, `paper-plane`), switch to `<SettingsPage variant="hub">`, render the same `36×36` FA7 icon badge.
- `app/app/settings/apps/page.tsx`: resolve each module's `menu_icon` + `menu_color` from `moduleRegistry` (or `module.json` via `solidIcon`), give `BASE_ROW` `icon: 'sliders'` instead of `'⚙️'`, and switch to `<SettingsPage variant="hub">`.
- `AppsList.tsx`: render `<FontAwesomeIcon>` from `m.iconDef ?? (m.icon ? byPrefixAndName.fas[m.icon] : undefined) ?? byPrefixAndName.fas['cubes']` inside a `36×36` subtle rounded surface (using `m.color ?? 'primary.main'`), keeping custom non-FA strings if explicitly provided (e.g. a user/test passing an emoji).
- `catalog-renderer.tsx`: detect `IconDefinition` object (`icon && typeof icon === 'object' && 'iconName' in icon`) or FA7 name in `byPrefixAndName.fas`, render `<FontAwesomeIcon>` (falling back to `cubes` when empty/missing instead of `title.charAt(0)`).
- `app/app/appstore/page.tsx`: enrich `modules` server-side with `icon: solidIcon(modMeta.menu_icon)` from `moduleRegistry` / `core/modules/<name>/module.json` so every App Store row (including non-app modules like `auth`, `cron`, `payment_stripe`, `reportlayout`) displays a crisp FA7 icon!
- `DESIGN.md`: document the square home tiles (`112–116px`, centered `920px`), 3-tier adaptive width (`720px` column, `820px` simple form, `1080px` hub/dashboard, full-width workspaces), and unified Font Awesome 7 Solid icon rule.

- [ ] **Step 4: Build `@eerp/core-front` and run all targeted tests + lint + typecheck**

Run: `cd core-front && pnpm --filter @eerp/core-front build && pnpm --filter @eerp/core-front exec vitest run src/views/catalog-renderer.test.tsx && pnpm --filter @eerp/shell exec vitest run app/app/settings/SettingsHub.test.tsx src/components/WebsiteHub.test.tsx src/components/AppsList.test.tsx app/app/appstore/ && pnpm lint && pnpm --filter @eerp/shell typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add core-front/packages/core-front/src/views/catalog-renderer.tsx core-front/packages/core-front/src/views/catalog-renderer.test.tsx core-front/apps/shell/app/app/settings/ core-front/apps/shell/src/components/ core-front/apps/shell/app/app/appstore/ DESIGN.md
git commit -m "feat(ui): replace letter monograms with Font Awesome 7 icons and center hubs"
```
