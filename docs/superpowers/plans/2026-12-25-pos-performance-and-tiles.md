# POS Performance & Airy Tile Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate main-thread stalls on large POS catalogs (faster cold-start, `Intl.Collator` merge, pre-indexed search) and replace the cramped stretched POS product wall with breathable, standardized cards with locked aspect-ratio image frames and loading skeletons.

**Architecture:** Optimize `mergeCatalog` and initial cold-start page size in `src/pos/store.ts`; pre-fold the search index and redesign product tiles/basket chrome in `src/pos/ui/Collection.tsx`; add skeleton/error-fallback handling to `TilePicture.tsx` and startup skeleton to `Till.tsx`; center `Home.tsx` on wide screens.

**Tech Stack:** TypeScript, React 19, MUI 9 (`ButtonBase`, `Skeleton`, `Chip`), Font Awesome 7 (`faBoxOpen`), IndexedDB, Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-25-pos-performance-and-tiles-design.md`

## Global Constraints

- Preserve all exported POS symbols (`TOUCH = 56`, `PAGE = 40`, `AT_ONCE = 4`, `CATALOG_PAGE = 2000`, `mergeCatalog`, `fetchCatalog`, `basketLines`, `addToBasket`, `setQuantity`, `fold`) and touch target sizes (`>= 56px`, `PAY = 72px`).
- Keep `AT_ONCE = 4` concurrency throttle and immutable `/api/pictures/:id?v=:version` URLs in `TilePicture.tsx`.
- Keep all POS offline cryptographic chain, IndexedDB v2 schema, keyboard/long-press basket editing, and server-search-while-updating contracts intact.
- Zero horizontal overflow at `320px`–`1920px` in light and dark modes.

## Review Focus

1. **Cold-start page size vs background pagination (`store.ts`):** When `!cached`, requesting `INITIAL_CATALOG_PAGE = 200` must still return `more: true` whenever `fresh.next` is non-null, and subsequent calls (`cached` present) must switch to `CATALOG_PAGE = 2000` so the remaining catalog downloads in large efficient chunks.
2. **Collator sort stability & determinism (`mergeCatalog`):** Two products whose names differ only by case/accent or match identically must still sort deterministically using the `a.id < b.id ? -1 : a.id > b.id ? 1 : 0` tiebreaker.
3. **`TilePicture` queue semantics & tests:** Adding a `<Skeleton>` wrapper and `failed` icon fallback must NOT alter `queuePicture`'s `AT_ONCE = 4` concurrency limit, retry timing (`RETRIES = 2`, `RETRY_MS = 2000`), or `img` `src` mounting contract verified in `TilePicture.test.tsx`.
4. **Locked `4 / 3` media frame never collapses (`Collection.tsx`):** The image frame inside each flex-column tile card must set `flexShrink: 0`, `width: '100%'`, and `aspectRatio: '4 / 3'`, and the tile button itself must remain accessible by role `button` with the product name + price so existing `Collection.test.tsx` queries (`getByRole('button', { name: /Miel/ })`) continue working seamlessly.
5. **Narrow phone (`320px`) & wide desktop (`1920px`) POS grids:** On `< 600px`, 2 columns (`repeat(2, minmax(0, 1fr))`, `gap: 1.5`) fit without clipping; on `>= 600px`, `repeat(auto-fill, minmax(164px, 1fr))` with `gap: 2` produces balanced, breathable standardized cards instead of giant stretched columns.

---

### Task 1: POS Catalog Cold-Start, `Intl.Collator` Merge & Pre-Indexed Search

**Files:**
- Modify: `core-front/apps/shell/src/pos/store.ts`
- Modify: `core-front/apps/shell/src/pos/store.test.ts`
- Modify: `core-front/apps/shell/src/pos/ui/Collection.tsx`
- Modify: `core-front/apps/shell/src/pos/ui/Collection.test.tsx`

**Interfaces:**
- Produces:
  - `INITIAL_CATALOG_PAGE = 200` (exported alongside `CATALOG_PAGE = 2000` in `store.ts`).
  - `mergeCatalog(cached: Bootstrap, delta: Bootstrap): Bootstrap` — uses hoisted `Intl.Collator` and skips copy/sort when `delta.products.length === 0 && (delta.removed?.length ?? 0) === 0`.
  - Pre-folded search index inside `Collection.tsx` (memoized on `boot.products`).

- [ ] **Step 1: Write failing tests in `store.test.ts` and `Collection.test.tsx`**

- In `store.test.ts`:
  - Assert a cold-start `fetchCatalog` (no cached catalog) calls `bootstrap` with `limit: INITIAL_CATALOG_PAGE` (`200`), and the subsequent continuation page (when `cached` has `next`) calls `bootstrap` with `limit: CATALOG_PAGE` (`2000`).
  - Assert `mergeCatalog` returns the cached `products` reference unchanged (no wasted re-sort) when `delta.products` and `delta.removed` are both empty, and sorts deterministically by name + id tiebreaker when products change.
- In `Collection.test.tsx`:
  - Assert searching across a large catalog (e.g. 500 products with accents & references) matches accurately by name and reference across consecutive queries.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd core-front/apps/shell && pnpm exec vitest run src/pos/store.test.ts src/pos/ui/Collection.test.tsx`
Expected: FAIL (`INITIAL_CATALOG_PAGE` not exported / cold-start limit is 2000).

- [ ] **Step 3: Implement `INITIAL_CATALOG_PAGE`, hoisted `Intl.Collator` + empty-delta fast path in `store.ts`, and pre-folded search index in `Collection.tsx`**

- In `store.ts`:
  - Hoist `const productNameCollator = new Intl.Collator(undefined, { sensitivity: 'base' })`.
  - In `mergeCatalog`: if `delta.products.length === 0 && (delta.removed?.length ?? 0) === 0`, return `{ ...delta, products: cached.products, removed: [] }`. Otherwise sort with `productNameCollator.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)`.
  - Export `export const INITIAL_CATALOG_PAGE = 200`.
  - In `catalogStep`: `const limit = cached ? CATALOG_PAGE : INITIAL_CATALOG_PAGE`, pass `{ after, limit }` to `bootstrap`.
  - Update any existing `store.test.ts` / `Till.test.tsx` test expecting `limit: 2000` on first cold call if present (verify both!).
- In `Collection.tsx`:
  - Add `const indexedProducts = useMemo(() => boot.products.map((product) => ({ product, key: \`\${fold(product.name)}\\0\${fold(product.reference)}\` })), [boot.products])` and filter against `indexedProducts` inside `shown` so `fold()` never re-runs per product on every keystroke.

- [ ] **Step 4: Run POS store, Collection, and Till tests**

Run: `cd core-front/apps/shell && pnpm exec vitest run src/pos/store.test.ts src/pos/ui/Collection.test.tsx src/pos/ui/Till.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add core-front/apps/shell/src/pos/store.ts core-front/apps/shell/src/pos/store.test.ts core-front/apps/shell/src/pos/ui/Collection.tsx core-front/apps/shell/src/pos/ui/Collection.test.tsx core-front/apps/shell/src/pos/ui/Till.test.tsx
git commit -m "perf(pos): speed up cold-start page, catalog merge sort and product search index"
```

---

### Task 2: `TilePicture` Skeleton/Error Fallback & `Till` Startup Skeleton

**Files:**
- Modify: `core-front/apps/shell/src/pos/ui/TilePicture.tsx`
- Modify: `core-front/apps/shell/src/pos/ui/TilePicture.test.tsx`
- Modify: `core-front/apps/shell/src/pos/ui/Till.tsx`
- Modify: `core-front/apps/shell/src/pos/ui/Till.test.tsx`

**Interfaces:**
- Consumes: `byPrefixAndName.fas['box-open']`, `FontAwesomeIcon` from `@eerp/core-front`.
- Produces:
  - `TilePicture({ id, version })` — preserves `AT_ONCE = 4` queue, retry timing (`RETRIES = 2`, `RETRY_MS = 2000`), and `<img>` DOM element; adds `<Skeleton variant="rectangular" animation="wave" />` overlay while loading (`status === 'loading'`), reveals `<img>` (`objectFit: 'cover'`, `objectPosition: 'center'`, `opacity: 1`) on `load`, and renders a clean centered `box-open` FA7 icon fallback when all retries fail (`status === 'error'`).
  - `Till.tsx` `phase === 'loading'` renders a till-shaped skeleton (`role="status"`, `aria-label={t('Loading')}`: search bar skeleton + grid of 8 card skeletons + basket column skeleton) instead of a bare `<CircularProgress />`.

- [ ] **Step 1: Write failing tests in `TilePicture.test.tsx` and `Till.test.tsx`**

- In `TilePicture.test.tsx`:
  - Assert a `.MuiSkeleton-root` placeholder is rendered while an image is loading and disappears once `fireEvent.load(img)` fires.
  - Assert that after exhausting retries (`RETRIES = 2`), the skeleton is gone, the broken `<img>` is hidden, and a fallback `<svg>` icon (`box-open`) is shown instead.
  - Keep existing `AT_ONCE` queue and retry count tests intact.
- In `Till.test.tsx`:
  - Assert `phase === 'loading'` renders `role="status"` containing `.MuiSkeleton-root` placeholders (and no bare `progressbar`).

- [ ] **Step 2: Run tests to verify failure**

Run: `cd core-front/apps/shell && pnpm exec vitest run src/pos/ui/TilePicture.test.tsx src/pos/ui/Till.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement `TilePicture` loading/error states and `Till` startup skeleton**

- In `TilePicture.tsx`:
  - Extend `queuePicture(el, src, onDone: (ok: boolean) => void)` so `onDone(true)` fires on load and `onDone(false)` fires only when retries are exhausted (still keeping `loading--` and `next()` identical!).
  - Track `status: 'loading' | 'loaded' | 'error'` (reset to `'loading'` whenever `src` changes).
  - Render a relative `width: '100%', height: '100%'` container holding:
    - `<Skeleton variant="rectangular" animation="wave" sx={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} />` while `status === 'loading'`.
    - Centered muted `<FontAwesomeIcon icon={byPrefixAndName.fas['box-open']} />` while `status === 'error'`.
    - `<Box component="img" ref={ref} alt="" decoding="async" sx={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'center', display: status === 'error' ? 'none' : 'block', opacity: status === 'loaded' ? 1 : 0, transition: 'opacity 140ms ease-out' }} />` (keep `<img>` mounted while `loading` so `ref.current` stays stable for `queuePicture`!).
- In `Till.tsx`:
  - Replace the `CircularProgress` in `phase === 'loading'` with a clean `TillSkeleton` (`role="status"`, `aria-busy="true"`, `aria-label={t('Loading')}`): top bar skeleton (`height={56}`), responsive grid of 8 rounded `4 / 3` + text card skeletons, and a right basket column skeleton on `>= 900px`. Remove unused `CircularProgress` import if no longer used.

- [ ] **Step 4: Run `TilePicture.test.tsx` and `Till.test.tsx`**

Run: `cd core-front/apps/shell && pnpm exec vitest run src/pos/ui/TilePicture.test.tsx src/pos/ui/Till.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add core-front/apps/shell/src/pos/ui/TilePicture.tsx core-front/apps/shell/src/pos/ui/TilePicture.test.tsx core-front/apps/shell/src/pos/ui/Till.tsx core-front/apps/shell/src/pos/ui/Till.test.tsx
git commit -m "feat(pos): add TilePicture skeleton/error fallback and Till startup skeleton"
```

---

### Task 3: Airy Standardized POS Product Tiles, Basket Surface & Centered Till Home

**Files:**
- Modify: `core-front/apps/shell/src/pos/ui/Collection.tsx`
- Modify: `core-front/apps/shell/src/pos/ui/Collection.test.tsx`
- Modify: `core-front/apps/shell/src/pos/ui/Home.tsx`
- Modify: `core-front/apps/shell/src/pos/ui/Home.test.tsx`

**Interfaces:**
- Consumes: `byPrefixAndName.fas['box-open']`, `FontAwesomeIcon`, `tabularNums` from `@eerp/core-front`; `TilePicture` from `./TilePicture`.
- Produces: unchanged `Collection` & `Home` props/exports and touch target minimums (`TOUCH = 56`, `PAY = 72`).

- [ ] **Step 1: Write failing tests in `Collection.test.tsx` and `Home.test.tsx`**

- In `Collection.test.tsx`:
  - Assert product tile media frame sets `flexShrink: '0'` and `aspectRatio: '4 / 3'` so images never squish under multi-line product names.
  - Assert a product without `picture_id` renders the centered `box-open` FA7 `<svg>` placeholder inside its media frame.
  - Assert a product with variants displays a subtle variant count indicator (e.g. `2`) alongside its price while still opening the variant picker on tap.
  - Assert the product grid uses breathable spacing (`gap >= 12px` / `gridTemplateColumns` `auto-fill` on `>= 600px`) and tile buttons remain accessible via `getByRole('button', { name: ... })`.
- In `Home.test.tsx`:
  - Assert the till home button column is centered (`maxWidth: 560px`, `margin-left: auto`, `margin-right: auto`) while keeping the header bar spanning cleanly.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd core-front/apps/shell && pnpm exec vitest run src/pos/ui/Collection.test.tsx src/pos/ui/Home.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Restyle `Collection.tsx` tiles & basket pane, and center `Home.tsx`**

- In `Collection.tsx`:
  - Search header bar: `background.paper`, `borderBottom: 1`, `borderColor: 'divider'`, `px: { xs: 1.5, sm: 2 }`, `py: 1.25`.
  - Product grid scroller: `backgroundColor: 'background.default'`, `p: { xs: 1.5, sm: 2 }`, `display: 'grid'`, `gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', sm: 'repeat(auto-fill, minmax(164px, 1fr))' }`, `gap: { xs: 1.5, sm: 2 }`, `alignContent: 'start'`.
  - Each product tile: `<ButtonBase className="erp-launcher-tile" onClick={() => tap(p)} sx={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', justifyContent: 'flex-start', textAlign: 'left', width: '100%', bgcolor: 'background.paper', border: '1px solid', borderColor: 'divider', borderRadius: '8px', overflow: 'hidden', color: 'text.primary', '&:hover': { bgcolor: 'action.hover', borderColor: 'text.secondary' }, '&.Mui-focusVisible': (t) => ({ outline: \`2px solid \${t.erp?.focus ?? t.palette.primary.main}\`, outlineOffset: 2 }) }}>`:
    - Media frame (`data-testid="pos-tile-media"`): `width: '100%'`, `aspectRatio: '4 / 3'`, `flexShrink: 0`, `bgcolor: (t) => t.erp?.subtle ?? t.palette.action.hover`, `borderBottom: '1px solid'`, `borderColor: 'divider'`, `overflow: 'hidden'`, `display: 'flex'`, `alignItems: 'center'`, `justifyContent: 'center'`. Renders `<TilePicture id={p.picture_id} version={p.picture_version} />` when `p.picture_id`, else muted `<FontAwesomeIcon icon={byPrefixAndName.fas['box-open']} />` (`fontSize: 28`, `color: 'text.disabled'`).
    - Card body (`p: 1.25`, `display: 'flex'`, `flexDirection: 'column'`, `justifyContent: 'space-between'`, `gap: 0.75`, `flex: 1`, `minWidth: 0`):
      - Title: `<Typography sx={{ fontWeight: 600, fontSize: '0.875rem', lineHeight: 1.3, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere', minHeight: '2.6em' }}>{p.name}</Typography>`
      - Price row (`display: 'flex'`, `alignItems: 'center'`, `justifyContent: 'space-between'`, `gap: 0.5`): bold tabular price (`color: 'primary.main'`, `fontWeight: 700`, `fontVariantNumeric: tabularNums`) + when `p.variants.length > 0`, a compact badge (`component="span"`, `data-testid="pos-tile-variants"`, `px: 0.75`, `py: 0.125`, `borderRadius: '4px'`, `fontSize: '0.75rem'`, `fontWeight: 600`, `bgcolor: 'action.selected'`, `color: 'primary.main'`, text `+${p.variants.length}`).
  - Basket column (`width: 380`, `bgcolor: 'background.paper'`, `borderLeft: 1`, `borderColor: 'divider'`): add clean bottom dividers between basket lines and a subtle top border above the total/PAY footer.
- In `Home.tsx`:
  - Keep top header row full width inside the till, and center the action button stack inside `<Stack spacing={2} sx={{ maxWidth: 560, width: '100%', mx: 'auto', my: 'auto' }}>` (with `overflowY: 'auto'` on the page so small landscape tablets still scroll cleanly).

- [ ] **Step 4: Run all POS tests + lint + typecheck**

Run: `cd core-front && pnpm --filter @eerp/shell exec vitest run src/pos/ && pnpm lint && pnpm --filter @eerp/shell typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add core-front/apps/shell/src/pos/ui/Collection.tsx core-front/apps/shell/src/pos/ui/Collection.test.tsx core-front/apps/shell/src/pos/ui/Home.tsx core-front/apps/shell/src/pos/ui/Home.test.tsx
git commit -m "feat(pos): redesign product tiles with locked 4:3 frames, airy grid and centered till home"
```
