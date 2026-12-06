# Menu tile icons: colored glyph, double size

## Intent

The application menu (`/app`, `core-front/apps/shell/app/app/Menu.tsx`) shows each
installed app as a tile with a small, uncolored Font Awesome icon. Apps are hard to tell
apart at a glance. Each icon gets its own color and twice its current size.

## Goals / non-goals

- Goal: only the **icon glyph** changes — drawn in its module's color and at 2× its
  current size. No background behind it. The label, the tile behavior and the permission
  filtering stay as they are.
- Non-goal: theming the whole tile, changing the grid layout or the Settings app's place.

## Approaches

1. **Color declared per module in `module.json` (`menu_color`), with a fallback derived
   from the module name** — picked: the module author chooses a meaningful color,
   modules without one still get a stable, distinct color, nothing is stored at runtime.
2. Color derived from the name only — no control over the result.
3. Color editable in Settings → Apps — a runtime setting, a table/key and a form for a
   cosmetic choice nobody asked to change at runtime.

## Design

- `module.json` gains an optional `menu_color` (`#rrggbb`), read by the frontend module
  discovery next to `menu_icon` and exposed on `MenuModule` as `color`.
- Fallback: a hash of the module name picks one entry of a fixed palette (the graph
  widgets' categorical palette), so a module keeps its color across builds.
- `MenuTile` renders the icon (or the monogram letter) in that color, at 2× its current
  size, with no background. The tile grows just enough for the bigger icon and the label
  to fit (both breakpoints).
- Settings keeps its gear, with its own fixed color.
- Contrast: palette colors are checked for a 3:1 ratio against the tile's background in
  both the light and dark themes (icons are graphics, WCAG 1.4.11); a `menu_color`
  failing it is still used — the author's call.

Left to the builder: exact tile size and spacing.

No backend, API or MCP impact (presentation only).
