# ERP Motion, Skeletons & Optimistic UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the ERP a lively, tactile feel in `pretty` mode (`Grow` overlays, press/icon micro-interactions), clean performance-mode shutoff, content-shaped skeletons on async data loads, and optimistic UI with server reconciliation on chatter, tags, and POS product switches.

**Architecture:** Thread `uiStyle` (`'pretty' | 'performance'`) into `buildAppTheme` (switching overlay transitions between `Grow` and `Fade`) and expand `ErpUiStyle` `pretty` rules with GPU-composited press/icon micro-interactions; add a focused `skeletons.tsx` module in `@eerp/core-front` wired into async renderers; upgrade `ChatterPanel`, `Many2ManyWidget`, and `ProductsSection` to optimistic updates with server reconciliation and rollback.

**Tech Stack:** TypeScript, React 19, MUI 9 (`Grow`, `Fade`, `Skeleton`), Emotion `GlobalStyles`, Zustand, Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-25-erp-ux-motion-skeletons-optimistic-design.md`

## Global Constraints

- Zero new npm dependencies (use MUI `Grow`, `Fade`, `Skeleton`, and CSS `transform`/`opacity` only).
- `buildAppTheme(palette?, mode?, uiStyle = 'pretty')` keeps backward-compatible arity and defaults to `'pretty'`.
- All `ErpUiStyle` global selectors must scope with `:is(...)` — never concatenate raw comma-separated selector strings with descendants.
- `performance` mode and `@media (prefers-reduced-motion: reduce)` collapse all durations to `0.01ms` and suppress decorative `transform` hover/press motion while preserving focus outlines, visibility, and status indicators.
- Never add `app/app/loading.tsx`. Never make `RelationListWidget` row deletion optimistic.
- Every optimistic mutation uses `trackSave(...)`, reconciles with authoritative server state on success, and rolls back cleanly on error.

## Review Focus

1. **Performance mode regression safety:** Verify `.erp-page`, `.MuiDialog-root`, `.MuiPopover-root`, `.MuiMenu-root` never receive `display: none` or clipped styles, and `performance` mode switches overlays back to `Fade` and cancels hover/press transforms.
2. **Optimistic tag add-then-immediate-unlink race:** In `Many2ManyWidget`, if the user adds a tag (creating an optimistic chip) and clicks its unlink `×` BEFORE `ops.create` resolves, the chip stays removed and once `ops.create` resolves with a real `junction.id`, the handler calls `ops.remove(via, junction.id)` so no orphaned junction row remains in the DB.
3. **Optimistic chatter draft preservation on failure:** If posting a chatter message fails AFTER the user already started typing a *second* message, rollback removes the failed optimistic message and does NOT overwrite the user's new draft; if the draft is still empty, rollback restores the failed message text so the user can retry.
4. **Skeletons never hide real empty or error states:** `TableSkeleton` / `FeedSkeleton` / `ChartSkeleton` / `DiagramSkeleton` render ONLY while an initial/in-flight fetch is active — once resolved to `[]` or errored, the real empty message or `ErrorAlert` renders as before.
5. **Existing test compatibility (`theme.test.ts`, `ErpUiStyle.test.tsx`, `chatter-panel.test.tsx`, `relation-widgets.test.tsx`, `ProductsSection.test.tsx`):** Existing tests expecting `Fade` on `buildAppTheme()`, checking `ErpUiStyle` CSS, or mocking `ops.create` / `ops.list` / `setVisibility` must be updated cleanly and pass without unhandled rejections or React `act(...)` warnings.

---

### Task 1: Motion System — `Grow` Overlays, Tactile Press & Icon Micro-Animations (Performance-Mode Gated) + `DESIGN.md`

**Files:**
- Modify: `core-front/packages/core-front/src/views/tokens.ts`
- Modify: `core-front/packages/core-front/src/views/theme.ts`
- Modify: `core-front/packages/core-front/src/views/theme.test.ts`
- Modify: `core-front/apps/shell/src/components/AppThemeProvider.tsx`
- Modify: `core-front/apps/shell/src/components/ErpUiStyle.tsx`
- Modify: `core-front/apps/shell/src/components/ErpUiStyle.test.tsx`
- Modify: `core-front/apps/shell/app/app/Menu.tsx`
- Modify: `core-front/apps/shell/app/app/settings/SettingsHub.tsx`
- Modify: `core-front/apps/shell/src/components/WebsiteHub.tsx`
- Modify: `core-front/apps/shell/src/components/NotificationBell.tsx`
- Modify: `DESIGN.md`

**Interfaces:**
- Produces:
  - `motion` tokens in `tokens.ts`: keep `duration.state` (`120`), `enter` (`160`), `exit` (`120`), `short`, `standard`, `page`; add `duration.press = 100`, `easingSnappy = 'cubic-bezier(0.22, 1, 0.36, 1)'`.
  - `buildAppTheme(palette?: Partial<ThemePalette>, mode?: PaletteMode, uiStyle?: UiStyle): Theme` — in `'pretty'` mode (default), `MuiDialog`, `MuiPopover`, and `MuiMenu` use `slots: { transition: Grow }`; in `'performance'` mode, they use `slots: { transition: Fade }`.
  - CSS hook classes: `.erp-launcher-tile` (on `MenuTile` link in `Menu.tsx`), `.erp-hub-tile` (on `SettingsHub` and `WebsiteHub` links), `.erp-tile-icon` (on their icon wrapper), `.erp-bell-has-new` (on `NotificationBell` icon wrapper when `hasNew` is true).

- [ ] **Step 1: Write failing tests in `theme.test.ts` and `ErpUiStyle.test.tsx`**

- In `theme.test.ts`:
  - Assert `buildAppTheme()` (default `'pretty'`) configures `Grow` as transition slot for `MuiDialog`, `MuiPopover`, and `MuiMenu`.
  - Assert `buildAppTheme(DEFAULT_PALETTE, 'light', 'performance')` configures `Fade` as transition slot for `MuiDialog`, `MuiPopover`, and `MuiMenu`.
- In `ErpUiStyle.test.tsx`:
  - Assert `'pretty'` mode emits GPU-composited tactile rules (`scale(0.97)` on active press, `scale(1.08)` on `.erp-launcher-tile` / `.erp-hub-tile` hover icon, `.erp-bell-has-new` single-shot animation `iteration-count: 1`, `cubic-bezier(0.22, 1, 0.36, 1)`) scoped under `:is(.erp-page, ...)`.
  - Assert `'performance'` mode disables animations (`0.01ms !important`) and cancels `transform` hover/press motion (`transform: none` or absence of `scale(0.97)` / `scale(1.08)` rules) while still keeping `.erp-page` and `.MuiDialog-root` visible (`display !== 'none'`).

- [ ] **Step 2: Run targeted tests to verify failure**

Run: `cd core-front && pnpm --filter @eerp/core-front exec vitest run src/views/theme.test.ts && pnpm --filter @eerp/shell exec vitest run src/components/ErpUiStyle.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement `buildAppTheme` `uiStyle` support, `AppThemeProvider` wiring, `ErpUiStyle` micro-interactions, class hooks, and `DESIGN.md` update**

- `tokens.ts`: add `press: 100` to `motion.duration` and `easingSnappy: 'cubic-bezier(0.22, 1, 0.36, 1)'` to `motion`.
- `theme.ts`:
  - Import `Grow` from `@mui/material/Grow` and `type UiStyle` from `./ui-store`.
  - Add optional 3rd param `uiStyle: UiStyle = 'pretty'` to `buildAppTheme`.
  - Use `const overlayTransition = uiStyle === 'performance' ? Fade : Grow` for `MuiDialog`, `MuiPopover`, and `MuiMenu` `defaultProps.slots.transition`.
  - Keep `MuiCssBaseline` `@media (prefers-reduced-motion: reduce)` intact.
- `AppThemeProvider.tsx`: read `const storeUiStyle = useUiStore((s) => s.uiStyle)` and pass `mounted ? storeUiStyle : 'pretty'` to `buildAppTheme(palette, mode, uiStyle)`.
- `ErpUiStyle.tsx`:
  - In `pretty`: keep the `:is(...)` scoped transitions, add crisp tactile press (`:active:not(:disabled)` -> `transform: scale(0.97)` on buttons, icon buttons, chips, `.erp-launcher-tile`, `.erp-hub-tile`), subtle hover icon growth (`scale(1.08)` on `.erp-launcher-tile:hover .erp-tile-icon, .erp-hub-tile:hover .erp-tile-icon`, `scale(1.06)` on `.MuiIconButton-root:hover:not(:disabled) svg`), smooth accordion expand icon transition (`200ms cubic-bezier(0.22, 1, 0.36, 1)`), and a single-shot `@keyframes erp-bell-nudge` (`0% { transform: rotate(0deg); } 25% { transform: rotate(10deg); } 55% { transform: rotate(-8deg); } 80% { transform: rotate(4deg); } 100% { transform: rotate(0deg); }`, `360ms cubic-bezier(0.22, 1, 0.36, 1) 1` — never infinite!) on `${ERP_SCOPE} .erp-bell-has-new`.
  - Wrap `pretty` transform rules inside `@media (prefers-reduced-motion: no-preference)` so OS reduced-motion users also stay transform-free.
  - Keep `performance` mode completely free of `pretty` transform/keyframe rules while collapsing all durations to `0.01ms !important` and keeping `:is(...)` scoping intact.
- Add `className="erp-launcher-tile"` + `className="erp-tile-icon"` in `Menu.tsx`, `className="erp-hub-tile"` + `className="erp-tile-icon"` in `SettingsHub.tsx` and `WebsiteHub.tsx`, and `className={hasNew ? 'erp-bell-has-new' : undefined}` on the bell icon wrapper in `NotificationBell.tsx`.
- Update `DESIGN.md` Motion section to document `pretty` mode (`Grow` overlays, tactile `0.97` press, subtle `1.08` tile-icon hover, one-shot bell cue) and `performance` / `prefers-reduced-motion` shutoff.

- [ ] **Step 4: Build `@eerp/core-front` and run targeted tests**

Run: `cd core-front && pnpm --filter @eerp/core-front build && pnpm --filter @eerp/core-front exec vitest run src/views/theme.test.ts src/views/tokens.test.ts && pnpm --filter @eerp/shell exec vitest run src/components/ErpUiStyle.test.tsx src/components/NotificationBell.test.tsx app/app/Menu.test.tsx app/app/settings/SettingsHub.test.tsx src/components/WebsiteHub.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add core-front/packages/core-front/src/views/tokens.ts core-front/packages/core-front/src/views/theme.ts core-front/packages/core-front/src/views/theme.test.ts core-front/apps/shell/src/components/AppThemeProvider.tsx core-front/apps/shell/src/components/ErpUiStyle.tsx core-front/apps/shell/src/components/ErpUiStyle.test.tsx core-front/apps/shell/app/app/Menu.tsx core-front/apps/shell/app/app/settings/SettingsHub.tsx core-front/apps/shell/src/components/WebsiteHub.tsx core-front/apps/shell/src/components/NotificationBell.tsx DESIGN.md
git commit -m "feat(ui): add Grow overlays and tactile icon micro-interactions gated by performance mode"
```

---

### Task 2: Reusable Content-Shaped Skeleton Primitives & Async Renderer Integration

**Files:**
- Create: `core-front/packages/core-front/src/views/skeletons.tsx`
- Create: `core-front/packages/core-front/src/views/skeletons.test.tsx`
- Modify: `core-front/packages/core-front/src/views/index.ts` (and `src/index.ts` if view helpers re-export there — check barrel exports!)
- Modify: `core-front/packages/core-front/src/views/diagram/diagram-canvas.tsx`
- Modify: `core-front/packages/core-front/src/views/insights/insights-renderer.tsx`
- Modify: `core-front/packages/core-front/src/views/graph-widgets.tsx`
- Modify: `core-front/packages/core-front/src/views/relation-widgets.tsx`
- Modify: `core-front/apps/shell/src/website/blocks/SlotPicker.tsx`

**Interfaces:**
- Produces (exported from `@eerp/core-front`):
  - `TableSkeleton({ rows?: number; columns?: number; label?: string })` — renders `role="status"` `aria-busy="true"` `aria-label={label}` with header bar + `rows` (default 4) × `columns` (default 4) rounded MUI `<Skeleton>` cells.
  - `ChartSkeleton({ height?: number; label?: string })` — renders `role="status"` `aria-busy="true"` bar-chart-shaped `<Skeleton>` columns inside `height` (default 220).
  - `DiagramSkeleton({ label?: string })` — renders `role="status"` `aria-busy="true"` 3-node flowchart-shaped `<Skeleton>` cards.
  - `FeedSkeleton({ items?: number; label?: string })` — renders `role="status"` `aria-busy="true"` `items` (default 3) avatar + two-line text `<Skeleton>` rows.
  - `MetricSkeleton({ label?: string })` — renders `role="status"` `aria-busy="true"` compact KPI value + caption `<Skeleton>`.

- [ ] **Step 1: Write failing tests in `skeletons.test.tsx` and check existing tests for `DiagramLoading`, `InsightsRenderer`, `GraphWidgetBody`, `SlotPicker`**

- In `skeletons.test.tsx`: assert each of the 5 skeleton components renders `role="status"`, `aria-busy="true"`, and MUI `.MuiSkeleton-root` placeholders matching requested `rows`/`items`.
- Check if existing tests in `diagram-canvas.test.tsx`, `insights-renderer.test.tsx`, `graph-widgets.test.tsx`, `booking.test.tsx` query `role="progressbar"` on loading states — update them or preserve `aria-label={t('Loading')}` cleanly!

- [ ] **Step 2: Run tests to verify failure**

Run: `cd core-front/packages/core-front && pnpm exec vitest run src/views/skeletons.test.tsx`
Expected: FAIL (`skeletons.tsx` does not exist yet).

- [ ] **Step 3: Implement `skeletons.tsx`, export from `@eerp/core-front`, and wire into async loading states**

- Create `skeletons.tsx` with `TableSkeleton`, `ChartSkeleton`, `DiagramSkeleton`, `FeedSkeleton`, `MetricSkeleton` using MUI `Skeleton` (`animation="wave"` — collapsed cleanly by `ErpUiStyle` `performance` mode & `prefers-reduced-motion`).
- Export all 5 from `packages/core-front/src/views/index.ts` (and `src/index.ts` if needed so `@eerp/core-front` exports them).
- Replace bare loading spinners / empty flashes:
  - `diagram-canvas.tsx` (`DiagramLoading`): render `<DiagramSkeleton label={t('Loading')} />`.
  - `insights-renderer.tsx` (`Loading`): render `<ChartSkeleton height={260} label={t('Loading')} />`.
  - `graph-widgets.tsx` (`GraphWidgetBody` when `server === 'loading'`): render `<MetricSkeleton label={t('Loading')} />` for `tile.type === 'stat'`, `<ChartSkeleton height={160} label={t('Loading')} />` for `bar`/`xy`/`pie`.
  - `relation-widgets.tsx` (`RelationListWidget`): when `loadingRows && rows.length === 0`, render `<TableSkeleton rows={3} columns={Math.max(2, Math.min(4, columns.length))} label={t('Loading')} />` inside the bordered container instead of a blank 0-row grid!
  - `SlotPicker.tsx`: replace `<CircularProgress size={24} aria-label={t('Loading')} />` with a compact row of 4 rounded `<Skeleton variant="rounded" width={72} height={32} />` inside `role="status"` `aria-label={t('Loading')}`.
- Update any existing tests that specifically asserted `role="progressbar"` for those 5 slots to assert `role="status"` / `.MuiSkeleton-root`.

- [ ] **Step 4: Build `@eerp/core-front` and run all covered test suites**

Run: `cd core-front && pnpm --filter @eerp/core-front build && pnpm --filter @eerp/core-front exec vitest run src/views/skeletons.test.tsx src/views/diagram/ src/views/insights/ src/views/graph-widgets.test.tsx src/views/relation-widgets.test.tsx && pnpm --filter @eerp/shell exec vitest run src/website/blocks/booking.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add core-front/packages/core-front/src/views/skeletons.tsx core-front/packages/core-front/src/views/skeletons.test.tsx core-front/packages/core-front/src/views/index.ts core-front/packages/core-front/src/index.ts core-front/packages/core-front/src/views/diagram/ core-front/packages/core-front/src/views/insights/ core-front/packages/core-front/src/views/graph-widgets.tsx core-front/packages/core-front/src/views/graph-widgets.test.tsx core-front/packages/core-front/src/views/relation-widgets.tsx core-front/apps/shell/src/website/blocks/
git commit -m "feat(ui): add content-shaped skeletons across async views, charts, diagrams and relations"
```

---

### Task 3: Optimistic `ChatterPanel` Send with Reconciliation & Initial `FeedSkeleton`

**Files:**
- Modify: `core-front/packages/core-front/src/views/chatter-panel.tsx`
- Modify: `core-front/packages/core-front/src/views/chatter-panel.test.tsx`

**Interfaces:**
- Consumes: `FeedSkeleton` from `./skeletons`, `trackSave` from `./save-feedback`, `useSessionStore` from `./session-store` (for optimistic author name fallback if available).
- Produces: unchanged `ChatterPanel` props/exports.

- [ ] **Step 1: Write failing tests in `chatter-panel.test.tsx`**

Test:
- Shows `FeedSkeleton` (`role="status"` / `.MuiSkeleton-root`) while `ops.list` is pending, and replaces it with real messages or `"No activity yet."` once resolved.
- Optimistic send: clicking `Send` immediately renders the new message in the feed and clears the textarea BEFORE `ops.create` resolves, routes through `trackSave` (`Saving…` -> `Saved.`), and reconciles the temporary item with the server-returned message (authoritative id/timestamp/author) once `ops.create` resolves.
- Rollback on error (draft untouched): when `ops.create` rejects while textarea is still empty, removes the optimistic message, restores the failed text into the textarea, and displays the error alert.
- Rollback on error (user already started typing a new draft): when `ops.create` rejects after the user typed a second message into the textarea, removes the failed optimistic message, displays the error alert, and preserves the user's new draft text without overwriting it.

- [ ] **Step 2: Run `chatter-panel.test.tsx` to verify failure**

Run: `cd core-front/packages/core-front && pnpm exec vitest run src/views/chatter-panel.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement initial `loading` skeleton and optimistic `send()` with reconciliation in `chatter-panel.tsx`**

- Track `loading` state for `ops.list(entity, recordId)` (`true` while the first fetch for `(entity, recordId)` is in flight; render `<FeedSkeleton items={3} label={t('Loading')} />` when `loading && messages.length === 0`).
- In `send()`:
  - Generate `const tempId = \`optimistic:\${++optimisticSeq.current}\``.
  - Prepend an optimistic `ChatterMessage` (`id: tempId`, `kind: 'message'`, `body`, `created_at: new Date().toISOString()`, `author_name: ''`) immediately, clear `draft` (`setDraft('')`), and track `draftRef` so rollback knows whether the user typed something new while in flight.
  - Await `trackSave(() => ops.create(entity, recordId, 'message', body))`.
  - On success: replace `tempId` entry with the authoritative `created` record (preserving any other messages added concurrently).
  - On error: remove `tempId` entry, restore `draft` ONLY if current draft is still empty (`draftRef.current === ''`), and set `sendError`.

- [ ] **Step 4: Build `@eerp/core-front` and run `chatter-panel.test.tsx`**

Run: `cd core-front && pnpm --filter @eerp/core-front build && pnpm --filter @eerp/core-front exec vitest run src/views/chatter-panel.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add core-front/packages/core-front/src/views/chatter-panel.tsx core-front/packages/core-front/src/views/chatter-panel.test.tsx
git commit -m "feat(ui): make ChatterPanel feed skeleton-backed and message posting optimistic"
```

---

### Task 4: Optimistic `Many2ManyWidget` Tag Mutations & Optimistic `ProductsSection` Visibility + Table Skeleton

**Files:**
- Modify: `core-front/packages/core-front/src/views/relation-widgets.tsx`
- Modify: `core-front/packages/core-front/src/views/relation-widgets.test.tsx`
- Modify: `core-front/apps/shell/src/pos/ui/ProductsSection.tsx`
- Modify: `core-front/apps/shell/src/pos/ui/ProductsSection.test.tsx`

**Interfaces:**
- Consumes: `TableSkeleton` from `@eerp/core-front` (`./skeletons`), `trackSave` from `./save-feedback`.
- Produces: unchanged public props for `Many2ManyWidget` and `ProductsSection`.

- [ ] **Step 1: Write failing tests in `relation-widgets.test.tsx` and `ProductsSection.test.tsx`**

- In `relation-widgets.test.tsx`:
  - `Many2ManyWidget` optimistic `add`: selecting a tag renders the chip immediately BEFORE `ops.create` resolves, reconciles its `junctionId` to the server id on success, and removes the chip + shows error if `ops.create` rejects.
  - `Many2ManyWidget` add-then-immediate-unlink race: removing an optimistic chip before `ops.create` resolves keeps it hidden and calls `ops.remove(via, created.id)` once `ops.create` resolves so no orphan link remains.
  - `Many2ManyWidget` optimistic `unlink`: clicking delete removes the chip immediately BEFORE `ops.remove` resolves, and restores the chip + shows error if `ops.remove` rejects.
- In `ProductsSection.test.tsx`:
  - Renders `<TableSkeleton>` while initial `listRecordsPage` is pending and replaces it with product rows once loaded.
  - Clicking a product visibility switch flips the switch checked state immediately BEFORE `client.setVisibility` resolves, and rolls back the switch + shows error if `client.setVisibility` rejects.

- [ ] **Step 2: Run targeted tests to verify failure**

Run: `cd core-front && pnpm --filter @eerp/core-front exec vitest run src/views/relation-widgets.test.tsx && pnpm --filter @eerp/shell exec vitest run src/pos/ui/ProductsSection.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement optimistic `Many2ManyWidget` add/unlink + race reconciliation and `ProductsSection` skeleton + optimistic switch**

- In `relation-widgets.tsx` (`Many2ManyWidget`):
  - Keep a `cancelledOptimisticRef = useRef<Set<string>>(new Set())` and monotonic counter for `tempId = \`optimistic:\${++seq}\``.
  - `add(option)`: immediately append `{ junctionId: tempId, related: option }` to `links`, call `trackSave(() => ops.create(via, { [cols.own]: recordId, [cols.related]: option.id }))`. On resolve: if `cancelledOptimisticRef.current.delete(tempId)`, call `trackSave(() => ops.remove(via, junction.id)).catch(...)` to clean up the orphaned junction; else replace `tempId` with `junction.id` in `links` and call `onLinksChange?.()`. On reject: clean `cancelledOptimisticRef.current.delete(tempId)`, remove `tempId` from `links`, set `error`.
  - `unlink(link)`: if `link.junctionId.startsWith('optimistic:')`, add to `cancelledOptimisticRef.current` and remove from `links` immediately. Otherwise remember index & item, remove from `links` immediately, call `trackSave(() => ops.remove(via, link.junctionId))`. On success: `setError(null); onLinksChange?.()`. On reject: restore `link` at its previous index (if not already re-added) and set `error`.
- In `ProductsSection.tsx`:
  - Add `loading` state (`true` while `listRecordsPage` is in flight on initial load when `rows.length === 0`) and render `<TableSkeleton rows={5} columns={4} label={t('Loading')} />` instead of an empty table.
  - In `toggle(p, onTill)`: immediately flip `pos_hidden: !onTill` in `rows`, call `trackSave(() => client.setVisibility(p.id, !onTill))`; on success call `void refreshCatalog()` (keeping existing behavior); on failure restore `pos_hidden: p.pos_hidden` for `p.id` and call `fail(e)`.

- [ ] **Step 4: Build `@eerp/core-front` and run targeted tests + lint + typecheck**

Run: `cd core-front && pnpm --filter @eerp/core-front build && pnpm --filter @eerp/core-front exec vitest run src/views/relation-widgets.test.tsx && pnpm --filter @eerp/shell exec vitest run src/pos/ui/ProductsSection.test.tsx src/pos/ui/Settings.test.tsx && pnpm lint && pnpm --filter @eerp/shell typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add core-front/packages/core-front/src/views/relation-widgets.tsx core-front/packages/core-front/src/views/relation-widgets.test.tsx core-front/apps/shell/src/pos/ui/ProductsSection.tsx core-front/apps/shell/src/pos/ui/ProductsSection.test.tsx
git commit -m "feat(ui): make Many2Many tags and POS product switches optimistic with skeletons"
```
