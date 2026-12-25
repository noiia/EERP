# ERP Feeling & Perceived Performance: Motion, Skeletons & Optimistic UI Design

**Date:** 2026-12-25
**Branch:** `feat/ui-design`
**Status:** Approved for autonomous execution

## Intent & Why

While the ERP visual layout and surfaces are now clean and consistent, three aspects of the interactive feel lag behind modern expectations:
1. **Static feel on overlays and controls:** Dialogs, menus, and popovers use flat opacity fades, buttons/tiles/icons give minimal tactile feedback, and toggling **Performance mode** has very little motion left to turn off.
2. **Spinners and blank flashes on async loads:** Async panels (chatter feed, embedded relation grids, diagrams, analytics charts, graph tiles, POS product tables, booking slot pickers) either flash blank or show bare centered `CircularProgress` spinners.
3. **Blocking server round-trips on frequent toggles/writes:** Posting a chatter message, adding/removing many2many tags, and flipping POS product visibility switches wait for the network round-trip before updating the UI.

## Goals

1. **Purposeful `pretty` Motion System (100% disabled by Performance mode & `prefers-reduced-motion`):**
   - Overlays (`MuiDialog`, `MuiPopover`, `MuiMenu`) use **`Grow`** in `pretty` mode (`180ms` enter `cubic-bezier(0.22, 1, 0.36, 1)`, `120ms` exit `ease-in`, never scaling from 0) and fall back to instant/collapsed **`Fade`** in `performance` mode (`buildAppTheme(palette, mode, uiStyle)` wired through `AppThemeProvider`).
   - Tactile GPU-composited (`transform`, `opacity` only) micro-interactions in `ErpUiStyle.tsx` (`pretty` mode only):
     - Active press scale `0.97` on buttons, launcher tiles, and hub tiles (`100ms` down, `160ms` release).
     - Subtle icon hover lift (`scale(1.08)`) on launcher/hub tile icons and icon buttons (`scale(1.06)` hover / `scale(0.94)` press).
     - Smooth accordion expand chevron rotation (`200ms` ease-out-quint) and one-shot subtle bell attention wiggle when new notifications arrive (`NotificationBell`, never looping).
   - `performance` mode collapses all animation/transition durations to `0.01ms` and strips `transform` hover/press animations cleanly while keeping `.erp-page` and overlays visible.
   - Update `DESIGN.md` Motion section to document the `pretty` vs `performance` contract accurately.
2. **Targeted Content-Shaped Skeletons (Zero route-navigation penalty):**
   - Do **not** reintroduce `app/app/loading.tsx` (commit `af0d9153` proved Suspense route fallbacks add ~300 ms per navigation).
   - Provide lightweight reusable skeleton primitives in `@eerp/core-front` (`TableSkeleton`, `ChartSkeleton`, `DiagramSkeleton`, `FeedSkeleton`, `MetricSkeleton`) and wire them into async data boundaries: `ChatterPanel`, `RelationListWidget`, `DiagramLoading`, `InsightsRenderer`, `GraphWidgetBody`, `ProductsSection`, and `SlotPicker`.
3. **Optimistic UI with Reconciliation & Rollback:**
   - `ChatterPanel`: optimistic message creation (immediate insertion + draft clear, reconciled with authoritative server record on success, rolled back with error + draft restoration if user has not started a new message on failure).
   - `Many2ManyWidget` (immediate mode): optimistic tag `add` and `unlink` with server ID reconciliation, race handling (unlinking an in-flight optimistic chip cancels/deletes once created), and rollback on error.
   - `ProductsSection` (POS settings): optimistic visibility switch toggle with rollback on failure and non-blocking catalog refresh.

## Non-Goals

- Do not reintroduce `app/app/loading.tsx` or artificial loading delays.
- Do not make destructive `RelationListWidget` row deletes optimistic (explicit existing contract in `relation-widgets.tsx` requires server confirmation before dropping rows).
- Do not add heavy third-party animation libraries (`framer-motion`, `gsap`) — MUI `Grow` + CSS GPU-composited `transform`/`opacity` cover every requirement with zero bundle bloat.
- Do not leak ERP `ErpUiStyle` rules into public `(site)` / `SiteTheme` or `/print`.

## Global Constraints

- `buildAppTheme(palette?, mode?, uiStyle?)` must default `uiStyle` to `'pretty'` so all existing 0-, 1-, and 2-argument callers keep working unchanged.
- All animations must strictly animate `transform` and `opacity` (no `width`/`height`/`top`/`left` layout thrashing), stay `<= 220ms`, avoid bounce/elastic curves, and collapse under both `uiStyle === 'performance'` and `@media (prefers-reduced-motion: reduce)`.
- `ErpUiStyle` selectors must always scope via `:is(...)` so `.erp-page` and overlay roots are never matched as standalone targets.
- Every optimistic write must route through `trackSave(...)` so the global `SaveFeedbackHost` stays accurate and every failure rolls back cleanly without losing user input.

## Approaches Considered

1. **Add Framer Motion across the shell:** Rejected — adds ~35 KB+ gzipped JS and duplicates MUI's own `Grow` + CSS transitions.
2. **Global Next.js `loading.tsx` skeletons:** Rejected — regresses client navigation speed by ~300 ms (previously measured and removed in `af0d9153`).
3. **Selected — MUI `Grow` theme switch + scoped CSS micro-interactions in `ErpUiStyle` + reusable `@eerp/core-front` skeletons + surgical optimistic hooks/reconciliation:** Zero new dependencies, instant performance-mode shutoff, fast navigations, and full TDD testability.
