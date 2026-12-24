# Menu Icon Colors Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Draw each landing-menu tile icon in its module's color, at twice its current size.

**Architecture:** `module.json` gains an optional `menu_color`; module discovery passes it through `RegisterOptions`/`MenuModule` as `color`; `Menu.tsx` colors the glyph with it, else with a palette entry hashed from the module name.

**Tech Stack:** Next.js, MUI, Font Awesome, vitest.

**Spec:** `docs/superpowers/specs/2026-12-06-menu-icon-colors-design.md`

## Global Constraints

- Only the icon glyph (or monogram) changes: its color and 2× size. No background behind it.
- `menu_color` is `#rrggbb`; anything else is ignored (fallback color used).
- Fallback palette: `CATEGORICAL_LIGHT` / `CATEGORICAL_DARK` from `core-front/packages/core-front/src/views/graph-widgets.tsx`, chosen by the current theme (`useGraphPalette()`).
- Frontend coverage floors: 80 % (shell and engine).
- No backend, API or MCP change.

## Review Focus

- A module without `menu_color` → same color on every render and every build (stable hash, not insertion index).
- An invalid `menu_color` (`"red"`, `"#abc"`) → fallback color, no crash.
- Dark theme → the fallback color comes from the dark palette.
- A tile with no icon (monogram) → the letter is colored and doubled too.
- Phone breakpoint → the bigger icon and the label still fit inside the tile.

---

### Task 1: Colored, doubled menu icons

**Files:**
- Modify: `core-front/apps/shell/scripts/module-discovery.mjs:198-200` (read `menu_color`), and its generated-manifest writer so `color` reaches `register()` options
- Modify: `core-front/packages/core-front/src/registry/registry.ts` (`RegisterOptions.color?: string`, `MenuModule.color?: string`, the `entries.push` at ~246 and `menu()`)
- Modify: `core-front/apps/shell/app/app/Menu.tsx`
- Modify: `core-front/apps/shell/app/app/page.tsx` (nothing if `color` rides on `MenuModule`)
- Modify: every `core/modules/*/module.json` with a `menu_icon` — add a `menu_color` (one distinct palette color each)
- Modify: `core-front/CLAUDE.md` (module.json keys row: `menu_color`)
- Test: `core-front/apps/shell/app/app/Menu.test.tsx`, the registry test next to `registry.ts`, the discovery script's test

**Interfaces:**
- Produces: `MenuModule.color?: string`; `export function menuIconColor(name: string, color: string | undefined, palette: readonly string[]): string` in `Menu.tsx` (exported for tests).

- [ ] **Step 1: Write the failing tests.**
  - `Menu.test.tsx`: `menuIconColor('crm', '#123456', CATEGORICAL_LIGHT)` → `'#123456'`; `menuIconColor('crm', 'red', P)` equals `menuIconColor('crm', undefined, P)`; that value is in `P` and equal on two calls; rendering a tile with `color: '#123456'` gives the icon element `color: rgb(18, 52, 86)`; the monogram of an icon-less module carries its color too.
  - Registry test: `register(module, { color: '#123456', appMode: true })` → `menu()[0].color === '#123456'`.
  - Discovery test: a fixture `module.json` with `"menu_color": "#123456"` yields `color: '#123456'` in the discovered entry.
- [ ] **Step 2: Run** `cd core-front && pnpm vitest run apps/shell/app/app packages/core-front/src/registry` (and the discovery test). Expected: FAIL.
- [ ] **Step 3: Implement.** Discovery reads `menu_color` like `menu_icon`; registry carries it. `menuIconColor`: valid `#rrggbb` wins, else `palette[hash(name) % palette.length]` with a simple string hash (sum of char codes × 31). `MenuTile` takes `color` and applies it to the glyph/monogram; icon font-size doubled at both breakpoints (FA `fontSize` 2× the current inherited size — `2em`); monogram font sizes doubled; tile sizes raised just enough that icon + label fit (`TILE_SIZE_DEFAULT`/`TILE_SIZE_COMPACT`). Settings' gear gets a fixed palette entry.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Add `menu_color`** to each module.json with a `menu_icon`, each a distinct `CATEGORICAL_LIGHT` color; check each against the tile background for ≥ 3:1 in both themes.
- [ ] **Step 6: Run** `make test-front`. Expected: PASS, coverage ≥ floors.
- [ ] **Step 7: Run** `graphify update .`
- [ ] **Step 8: Commit** `feat(front): color and enlarge the menu tile icons`
