# ERP Home Launcher, Adaptive Centering & Unified Icon System Design

**Date:** 2026-12-25
**Branch:** `feat/ui-design`
**Status:** Approved for autonomous execution

## Intent & Why

On wide desktop monitors (1440px, 1920px, 2560px), stretching every page edge-to-edge forces excessive horizontal eye movement for content that does not need the full width (application launcher, settings hubs, module dashboards, small single-column forms). Conversely, dense operational workspaces (tables, Gantt, Kanban, Calendar, Graph, multi-column/notebook forms, Teams, POS) genuinely benefit from full horizontal width.

Separately, two visual regressions and inconsistencies remain in the ERP shell:
1. The home launcher (`Menu.tsx`) switched from centered square tiles to full-width horizontal bars; the owner prefers the classic **compact square tile format**, restyled in the new flat ERP design system and comfortably centered on wide viewports.
2. Multiple hubs and lists (`SettingsHub`, `WebsiteHub`, `AppsList`, `AppStore` catalog, and `pos` on Home due to Font Awesome 5→7 rename `shopping-cart` → `cart-shopping`) still display fallback single-letter monograms or raw emojis instead of unified Font Awesome 7 icons.

## Goals

1. **Square Home Launcher (`Menu.tsx`):** Centered grid of square application tiles (`112×112` on `>= 768px`, centered 2-column square tiles on `< 768px`) styled with the new flat ERP surface tokens (`surface` fill, `1px solid divider`, `8px` radius, `action.hover`, `2px` focus outline, no resting shadow) inside a centered container (`layout.homeMaxWidth = 920px`).
2. **3-Tier Adaptive Width System:**
   - **Column (`720px`, centered):** single-column settings forms (`SettingsPage variant="column"`).
   - **Hub / Simple Form (`1080px` hubs, `820px` simple forms, centered):** Home (`920px`), `SettingsHub`, `WebsiteHub`, `UsersSettingsPage`, `AppsSettingsPage`, `AppStorePage`, `DashboardRenderer`, and compact single-column ERP forms without notebooks, tables, embedded relations, maps, graphs, or side-by-side chatter.
   - **Wide (`100%` inside `.erp-page` inset):** DataGrid lists, Kanban/Calendar/Gantt/Graph/WBS/PERT/OBS/Risk/Insights/PBS/Matrix, rich multi-column/notebook/table/chatter forms, Project planning views, Teams, POS, Website Designer, and table-based settings pages (`Views`, `Outbox`, `WebsiteUsers`, `Roles/Rights`).
3. **Unified Font Awesome 7 Icons Everywhere:**
   - Standardize on **Font Awesome 7 Solid** (already the sole icon pack in `@eerp/core-front` — zero new dependencies).
   - Fix `solidIcon()` to normalize legacy FA5 aliases (`shopping-cart` → `cart-shopping`, etc.) and update `core/modules/pos/module.json` (`cart-shopping`) plus add `menu_icon` to all remaining modules (`auth`, `company`, `cron`, `notify`, `payment_stripe`, `payment_sumup`, `reportlayout`, `crminheritdemo`).
   - Replace every bare letter monogram and emoji in `SettingsHub`, `WebsiteHub`, `AppsList`, `AppStore` (`CatalogRenderer`), and `Menu` with explicit Font Awesome 7 Solid icons (and `cubes` as default icon fallback instead of a bare letter).

## Non-Goals

- Do not replace Font Awesome 7 with a second icon library (no Lucide/Heroicons dependency).
- Do not narrow full-width data views (lists, Gantt, Kanban, Graph, complex multi-column forms).
- Do not alter public `(site)` / `SiteTheme`, `/print`, Go API contracts, permissions, or i18n keys (except keeping existing translations intact).

## Global Constraints

- Keep all public exports, prop contracts, and `layout.formMaxWidth` / `layout.contentMaxWidth` backward-compatible.
- Server-only `solidIcon()` must never leak the ~950 KB full `fas` set into client bundles; client icon lookups use `byPrefixAndName.fas` with explicitly imported icons in `packages/core-front/src/views/icons.ts`.
- All interactive controls must preserve light and dark mode contrast (`>= 4.5:1` text, `>= 3:1` UI indicators), keyboard navigation, and 0 horizontal overflow from `320px` to `1920px`.
- Keep `DESIGN.md` updated to document the square home launcher, 3-tier adaptive width contract, and unified Font Awesome 7 icon rule.

## Approaches Considered

1. **Wrap `.erp-page` globally in a fixed `max-width`:** Rejected — wastes horizontal space on DataGrid tables, Gantt/PERT charts, and wide forms with side-by-side chatter.
2. **Per-page ad-hoc `maxWidth` values:** Rejected — drifts over time and violates single-owner layout tokens.
3. **Selected — Centralized 3-tier tokens (`tokens.ts` + `SettingsPage` `hub` variant + renderer auto-detection) + FA7 icon registry:** Clean, minimal, single-owner, and immediately consistent across all screens.
