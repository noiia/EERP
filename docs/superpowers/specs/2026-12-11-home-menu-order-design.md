# Home menu tile order — design (#109)

## Why

Every user sees the home menu's app tiles in module order. People open a few apps all day
and want those first; the order should follow them to every device.

## Goals / non-goals

- Goal: each user reorders the tiles (Settings included) from the menu itself, on desktop,
  keyboard and phone; the order is stored server-side.
- Non-goal: a workspace-wide default order, hiding tiles, grouping tiles in folders.

## Approaches

1. **Column on `users` via `/me/preferences`** (picked): same place as `preferred_locale`,
   one round trip, follows the user everywhere.
2. Browser storage (`useUiStore`): no backend change, but the order stays on one browser.
3. A row in `user_view_layout`: built for diagram layouts keyed by entity/mode; forcing the
   menu into it bends its validation for no gain.

## Design

- **Backend**: nullable `users.menu_order` (TEXT, a JSON array of module names, Settings as
  `settings`). `GET /api/v1/me/preferences` returns `menu_order` (`[]` when unset);
  `PUT` accepts `menu_order` (absent = unchanged, `[]` or null = reset). Validation: ≤ 100
  names, no duplicates, each `^[a-z0-9_-]{1,64}$`, else 400.
- **Frontend**: the Teams sidebar's `useReorder` moves to a shared hook. The menu sorts
  tiles by `menu_order`; names not in it go last in module order, unknown names are ignored.
  Desktop: drag a tile onto another; keyboard: Alt+←/→ on a focused tile. A **Reorder**
  button switches the board to a list with ↑/↓ buttons (phones, where native drag doesn't
  work). Each move saves at once; a failed save restores the previous order and shows an
  error. **Reset order** appears while a custom order is saved.
- **Upgrade tool**: nothing — a new nullable column is created by the boot migration.
- **MCP**: the field rides the existing `/me/preferences` operation.

## Left to the builder

Exact button placement and wording; tests per CLAUDE.md coverage floors.
