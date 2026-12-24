# Home menu tile order Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each user reorders the home menu's app tiles; the order is stored on their user row.

**Architecture:** `users.menu_order` (JSON text) read/written through `GET|PUT /api/v1/me/preferences`.
The shell's `Menu` sorts tiles by it and reorders with the Teams sidebar's `useReorder`, moved to a
shared hook; a Reorder mode lists tiles with ↑/↓ buttons for touch screens.

**Tech Stack:** Go (Echo, core ORM), Next.js + MUI, vitest.

**Spec:** `docs/superpowers/specs/2026-12-11-home-menu-order-design.md`

## Global Constraints

- `menu_order`: ≤ 100 names, no duplicates, each `^[a-z0-9_-]{1,64}$`, else 400 `VALIDATION_ERROR`.
- `PUT /me/preferences`: a key absent from the body leaves that preference unchanged (`[]`/null resets `menu_order`).
- Settings tile's name in the order: `settings`.
- New msgids go into `core-front/apps/shell/i18n/shell.pot` and `fr.po`.

## Review Focus

- Body with only `active_company_id` (company switcher) must not clear `preferred_locale` — today it does. Test in Task 1.
- Stored order naming a deactivated/removed module: ignored, no empty slot. Test in Task 3.
- New module installed after the order was saved: appears at the end. Test in Task 3.
- Save fails (offline, 400): order reverts and an error shows. Test in Task 3.
- Corrupt stored JSON in `users.menu_order`: GET answers `[]`, not 500. Test in Task 1.

---

### Task 1: Backend — `menu_order` preference

**Files:**
- Modify: `core/internal/auth/models.go` (Users: `MenuOrder *string \`db:"menu_order"\``)
- Modify: `core/internal/auth/user_repository.go` (add `SetMenuOrder`)
- Modify: `core/internal/settings/handler.go` (`userPreferenceStore`, `preferencesResponse`, `GetMyPreferences`, `PutMyPreferences`)
- Test: `core/internal/settings/handler_test.go`, `core/internal/auth/repository_db_test.go`

**Interfaces:**
- Produces: `func (r *UserRepository) SetMenuOrder(ctx, userID uuid.UUID, order *string) error` (nil clears; ErrNotFound like `SetPreferredLocale`); JSON `menu_order: string[]` on GET.

- [ ] **Step 1: failing tests** — `TestPutMyPreferences` rows: `{"menu_order":["crm","settings"]}` → 204, stored `["crm","settings"]`, locale setter NOT called; `{"active_company_id":…}` alone → locale setter not called; `{"menu_order":["crm","crm"]}`, `["Bad!"]`, 101 names → 400; `{"menu_order":null}` and `[]` → stored nil. `TestGetMyPreferences`: stored `["a"]` → `menu_order: ["a"]`; nil → `[]`; `"{"` → `[]`. DB test: `SetMenuOrder` round-trips and ErrNotFound for unknown id.
- [ ] **Step 2:** `export PATH=$PATH:/usr/local/go/bin; cd core && CONFIG=$PWD/../eerp-config.json go test -timeout 120s ./internal/settings ./internal/auth -run 'Preferences|MenuOrder'` → FAIL.
- [ ] **Step 3: implement** — decode the PUT body into `map[string]json.RawMessage` to know which keys are present, then each present key is validated and written; stub in handler_test gains `SetMenuOrder`.
- [ ] **Step 4:** same command → PASS; `go vet ./internal/...`.
- [ ] **Step 5: commit** `feat(settings): per-user home menu order preference`.

### Task 2: Frontend — shared `useReorder` + server action

**Files:**
- Create: `core-front/apps/shell/src/lib/use-reorder.ts` (moved from `src/teams/Sidebar.tsx`, exported)
- Modify: `core-front/apps/shell/src/teams/Sidebar.tsx` (import it)
- Modify: `core-front/apps/shell/src/lib/preferences.ts` (add `setMyMenuOrder`)
- Test: `core-front/apps/shell/src/lib/use-reorder.test.ts`, `preferences.test.ts`

**Interfaces:**
- Produces: `useReorder<T extends {id: string}>(items, save, onError, keys?: {prev: string; next: string})` → `{list, itemProps, moveTo}`; default keys `ArrowUp`/`ArrowDown`, menu passes `ArrowLeft`/`ArrowRight`.
- Produces: `setMyMenuOrder(order: string[]): Promise<SaveResult>` → `PUT /me/preferences {menu_order}`.

- [ ] **Step 1: failing tests** — hook: `moveTo` reorders and calls save with ids; rejected save restores the list and calls onError; Alt+key moves. Action: sends `{menu_order: ['a','b']}`, failure → `{ok:false}`.
- [ ] **Step 2:** `cd core-front/apps/shell && npx vitest run src/lib/use-reorder.test.ts src/lib/preferences.test.ts src/teams/Sidebar.test.tsx` → FAIL (new tests).
- [ ] **Step 3:** move the hook, add the keys option and `moveTo` to the result; add the action.
- [ ] **Step 4:** same command → PASS (Sidebar tests unchanged).
- [ ] **Step 5: commit** `refactor(shell): share useReorder; add menu order action`.

### Task 3: Frontend — Menu ordering and Reorder mode

**Files:**
- Modify: `core-front/apps/shell/app/app/page.tsx` (read `menu_order` via `getMyLocalePreferences`, pass `order`)
- Modify: `core-front/apps/shell/app/app/Menu.tsx`
- Modify: `core-front/apps/shell/src/lib/locale.ts` (`LocalePreferences.menu_order?: string[]`)
- Modify: `core-front/apps/shell/i18n/shell.pot`, `fr.po` (`Reorder`, `Done`, `Reset order`, `Move up`, `Move down`, `The order could not be saved.`)
- Test: `core-front/apps/shell/app/app/page.test.tsx`

**Interfaces:**
- Consumes: `useReorder`, `setMyMenuOrder`.
- Produces: `export function orderTiles<T extends {id: string}>(tiles: T[], order: string[]): T[]` (in Menu.tsx); `MenuProps.order?: string[]`.

- [ ] **Step 1: failing tests** — `orderTiles`: listed ids first in list order, unknown ids ignored, unlisted keep input order at the end. Menu: with `order={['settings','crm']}` Settings link comes first; dropping a tile onto another calls the action with the new ids (mock `@/lib/preferences`); rejected save reverts order and shows the alert; Reorder button shows ↑/↓ buttons, ↑ on the 2nd moves it first; Reset order only when `order` non-empty, calls the action with `[]` and restores module order.
- [ ] **Step 2:** `npx vitest run app/app/page.test.tsx` → FAIL.
- [ ] **Step 3: implement** — tiles become `{id, href, label, icon, color}` (Settings included, id `settings`), `orderTiles` then `useReorder`; tile `itemProps` on the Card wrapper; Reorder mode renders an MUI `List` with label + two `IconButton`s (aria-labels Move up/Move down) calling `moveTo`.
- [ ] **Step 4:** same → PASS; `npx tsc --noEmit -p .` clean.
- [ ] **Step 5: commit** `feat(menu): reorder home menu tiles (#109)`.

### Task 4: Docs and full check

**Files:** `CLAUDE.md` (`internal/settings` paragraph: `menu_order` on `/me/preferences`, absent key = unchanged), `core-front/CLAUDE.md` home menu row if one exists, `docs/mcp.md` only if it lists preference fields.

- [ ] **Step 1:** update docs.
- [ ] **Step 2:** `make test` → all three chains green, coverage floors met.
- [ ] **Step 3:** `graphify update .`; commit `docs: home menu order`.
