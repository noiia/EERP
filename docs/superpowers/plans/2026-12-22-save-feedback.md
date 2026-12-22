# Save Feedback Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add one shared "Saving… / Saved" feedback (zustand counter store + `trackSave` + `SaveFeedbackHost`) and adopt it at every auto-saving call site listed in issue #143.

**Architecture:** A new engine module `views/save-feedback.tsx` in `@eerp/core-front` owns the store and the host, exported through `views/index.ts` and mounted once in the shell layout. Call sites wrap only the persisting call in `trackSave`, which increments a shared `pending` counter and, on success at zero, stamps `savedAt`; the host renders a single bottom-left MUI `Snackbar` (`Saving…` while pending, `Saved` with a check icon for 2000 ms afterwards, nothing on failure). Errors keep going to the call site's existing banners.

**Tech Stack:** Next.js 16, React 19, MUI 9, TypeScript, zustand, Vitest + Testing Library, pnpm 12.18.0 (via `npx -y pnpm@12.18.0`; `pnpm` is not on `PATH` in this environment).

**Spec:** `docs/superpowers/specs/2026-12-22-save-feedback-design.md`

## Global Constraints

- Branch: `feat/save-feedback`, cut from `origin/dev`. Do not modify `core-front/packages/core-front/src/views/undo-toast.tsx`.
- Presentation only: no MCP impact, no schema change, no `tools/eerp-upgrade` step.
- `useSaveFeedbackStore`: zustand `create`, no `persist`. Shape exactly:
  `{ pending: number; savedAt: number | null; begin(): void; end(ok: boolean): void }`.
  `begin` increments `pending`; `end` decrements it, never below 0, and sets `savedAt = Date.now()` only when `ok` is true and `pending` reaches 0.
- `trackSave<T>(run: () => Promise<T>, isFailure = defaultIsFailure): Promise<T>` — `begin()`, await `run()`, then `end(!isFailure(result))` and return the result; on throw, `end(false)` and rethrow the same error. `defaultIsFailure` is true for an object with `ok === false` or for an `ActionError` value, detected with the existing `isActionError` guard from `../api/errors` (do not re-check the `__eerpActionError` marker).
- `SaveFeedbackHost`: MUI `Snackbar`, `anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}`; `Paper` like `UndoToastHost` (`elevation={6}`, `borderRadius: 2`, `pl: 1`, `pr: 1`, `py: 0.5`); `Saving…` while `pending > 0`; check icon `byPrefixAndName.fas['check']` plus `Saved` when `pending === 0` and `savedAt` was just set, hidden after 2000 ms (`autoHideDuration`); nothing on failure; text container `role="status"` and `aria-live="polite"`; both strings via `useT()`.
- Adopt `trackSave` only at the call sites listed in the spec's "Current state" table. Do not adopt `ViewsSettings.tsx`, `AppearanceSettings`, the website `PageEditor`, or any component with an explicit Save button.
- Adoption must preserve each call site's existing disabled/spinner/error behaviour exactly: wrap only the persisting call, return values and thrown errors unchanged.
- i18n: only `Saved` is new (`Enregistré` in French). `Saving…` already exists in `core-front/apps/shell/i18n/fr.po` (line 185, `Enregistrement…`) and `shell.pot` (line 237) — do not duplicate it.
- Verification gates: targeted tests first, then `make test-front` (install + core-front build + lint + typecheck + coverage, 80% thresholds), then full `make test` before pushing. The core-front build is required before any shell test that imports `@eerp/core-front`, because the shell resolves the package through `dist/`.
- Commit each task separately, in English, one commit per task.

Single-file test commands (from the repo root, after `pnpm install`):

```bash
cd core-front && npx -y pnpm@12.18.0 --filter @eerp/core-front build && \
  npx -y pnpm@12.18.0 --filter @eerp/core-front exec vitest run src/views/save-feedback.test.tsx
```

```bash
cd core-front && npx -y pnpm@12.18.0 --filter @eerp/core-front build && \
  npx -y pnpm@12.18.0 --filter @eerp/shell exec vitest run src/components/TaxSettings.test.tsx src/components/OSMConnectorSettings.test.tsx
```

## Review Focus

1. `end(false)` must not set `savedAt`, and `end` must never drive `pending` below 0 — pinned by `save-feedback.test.tsx` cases for `{ ok: false }`, thrown error, `ActionError` value, and a stray `end(false)` at `pending === 0`.
2. Two concurrent saves yield one `Saved` — pinned by the concurrent-saves case in `save-feedback.test.tsx` (both `begin()`s before either `end()`; `savedAt` set only when the second `end()` lands).
3. `trackSave` rethrows the identical error object — pinned by a thrown-error case asserting the rejection identity and `end(false)`.
4. `useOptimisticFieldMove.moveFields` still reverts and sets `error` on a rejected write, and now also calls `begin`/`end` — pinned by the extended `use-optimistic-field-move.test.ts`.
5. `useReorder.moveTo` still restores the previous order and calls `onError` on a rejected `save`, and now also calls `begin`/`end` — pinned by the extended `use-reorder.test.ts`.
6. `diagram-canvas` still calls `saveViewLayout` once per flush and sets `setSaveError` on rejection — pinned by the extended `diagram-canvas.test.tsx`.

---

### Task 1: `save-feedback` core — store, `trackSave`, `SaveFeedbackHost`

**Files:**
- Create: `core-front/packages/core-front/src/views/save-feedback.tsx`
- Test: `core-front/packages/core-front/src/views/save-feedback.test.tsx`

**Interfaces:**
- Produces: `useSaveFeedbackStore` (`{ pending: number; savedAt: number | null; begin(): void; end(ok: boolean): void }`), `trackSave<T>(run: () => Promise<T>, isFailure?: (r: T) => boolean): Promise<T>`, `defaultIsFailure(r: unknown): boolean`, `SaveFeedbackHost(): JSX.Element` in `views/save-feedback.tsx`.
- Consumes: `create` from `zustand`; `useT` from `../i18n/translate`; `isActionError` from `../api/errors`; `byPrefixAndName`, `FontAwesomeIcon` from `./icons` (same imports as `undo-toast.tsx`).

- [ ] **Step 1: Write the failing tests**

Cover, in `save-feedback.test.tsx`:
- store: `begin`/`end(true)` sets `savedAt` only when `pending` returns to 0; `end(false)` never sets `savedAt`; `end` at `pending === 0` leaves `pending` at 0.
- `trackSave`: success returns the value and ends `ok`; `{ ok: false }` result ends not-ok (no `savedAt`); thrown error ends not-ok and rethrows the same error object; an `ActionError`-shaped value (`{ __eerpActionError: { code: 'X', message: 'm', requestId: 'r', status: 422 } }`) ends not-ok; a custom `isFailure` is honoured; two concurrent saves (`begin` twice before either resolves) produce one `Saved` — `savedAt` set only after the second `end`.
- host: renders `Saving…` while `pending > 0`; renders a check icon and `Saved` after a successful `trackSave`, with `role="status"` / `aria-live="polite"`; renders nothing after a failed save; hides `Saved` after 2000 ms (use fake timers).
Reset the store between tests via `useSaveFeedbackStore.setState({ pending: 0, savedAt: null })`.

- [ ] **Step 2: Run the tests and confirm they fail**

```bash
cd core-front && npx -y pnpm@12.18.0 --filter @eerp/core-front exec vitest run src/views/save-feedback.test.tsx
```

Expected: FAIL — module `views/save-feedback.tsx` does not exist.

- [ ] **Step 3: Implement `save-feedback.tsx`**

`'use client'` at the top. Implement the store, `defaultIsFailure`, `trackSave`, and `SaveFeedbackHost` exactly per the Global Constraints. Host details: subscribe to `pending` and `savedAt`; keep local `dismissedSavedAt` state; `open = pending > 0 || (savedAt !== null && savedAt !== dismissedSavedAt)`; `onClose` sets `dismissedSavedAt` to the current `savedAt`; the visible label is `Saving…` when `pending > 0`, otherwise `Saved` with `<FontAwesomeIcon icon={byPrefixAndName.fas['check']} size="sm" />`. Do not add a dismiss button or any action.

- [ ] **Step 4: Run the tests and confirm they pass**

```bash
cd core-front && npx -y pnpm@12.18.0 --filter @eerp/core-front exec vitest run src/views/save-feedback.test.tsx
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add core-front/packages/core-front/src/views/save-feedback.tsx core-front/packages/core-front/src/views/save-feedback.test.tsx
git commit -m "feat(core-front): add save-feedback store, trackSave and host"
```

### Task 2: Export from the barrel and mount the host in the layout

**Files:**
- Modify: `core-front/packages/core-front/src/views/index.ts` (add `export * from './save-feedback'` directly after the `export * from './undo-toast'` line, line 88)
- Modify: `core-front/apps/shell/app/app/layout.tsx` (import `SaveFeedbackHost` from `@eerp/core-front` alongside `UndoToastHost`; render `<SaveFeedbackHost />` immediately after `<UndoToastHost />`, line 106)

**Interfaces:**
- Consumes: `SaveFeedbackHost` from Task 1.
- Produces: `trackSave`, `SaveFeedbackHost`, `useSaveFeedbackStore`, `defaultIsFailure` importable from `@eerp/core-front`.

- [ ] **Step 1: Make the two edits**

No test-first step for a re-export/mount: this is verified by the build and by the Task 5 component tests, which import `SaveFeedbackHost` from `@eerp/core-front`.

- [ ] **Step 2: Verify the package builds and the export resolves**

```bash
cd core-front && npx -y pnpm@12.18.0 --filter @eerp/core-front build
```

Expected: build succeeds; `grep -rn "save-feedback" core-front/packages/core-front/dist/*.d.ts` (or the built views index) shows the export.

- [ ] **Step 3: Commit**

```bash
git add core-front/packages/core-front/src/views/index.ts core-front/apps/shell/app/app/layout.tsx
git commit -m "feat(shell): mount SaveFeedbackHost in the ERP layout"
```

### Task 3: Adopt `trackSave` in shell settings, `Menu`, and `use-reorder`

**Files:**
- Modify: `core-front/apps/shell/src/components/TaxSettings.tsx` (line 34: `setTaxSettings`)
- Modify: `core-front/apps/shell/src/components/UnitSettings.tsx` (line 35: `setUnitSettings`)
- Modify: `core-front/apps/shell/src/components/FormatSettings.tsx` (lines 61 and 77: `setWorkspaceNumberFormat`, `setWorkspaceDateFormat`)
- Modify: `core-front/apps/shell/src/components/ChatterSettings.tsx` (line 42: `setEntityChatterVisibility`)
- Modify: `core-front/apps/shell/src/components/PictureSizeSettings.tsx` (line 46: `setModulePictureSize`)
- Modify: `core-front/apps/shell/src/components/ReportsGlobalSettings.tsx` (line 32: `setReportsLayout`)
- Modify: `core-front/apps/shell/src/components/OSMConnectorSettings.tsx` (line 34: `setOSMConnector`)
- Modify: `core-front/apps/shell/src/components/TranslationSettings.tsx` (line 223: `saveDefaultLocale`)
- Modify: `core-front/apps/shell/src/components/AccountSettings.tsx` (line 57: `setMyPreferredLocale`)
- Modify: `core-front/apps/shell/app/app/Menu.tsx` (line 257: `setMyMenuOrder` inside `save()`)
- Modify: `core-front/apps/shell/src/lib/use-reorder.ts` (line 28: `save(...)` inside `moveTo()`)
- Test: `core-front/apps/shell/src/lib/use-reorder.test.ts` (extend)

**Interfaces:**
- Consumes: `trackSave` from `@eerp/core-front`; `useSaveFeedbackStore` for assertions in the extended test.
- Produces: no new exports. Each handler keeps its current signature and result handling; only the persisting call is wrapped, e.g. `const result = await trackSave(() => setTaxSettings({ price_mode: next }))`.

- [ ] **Step 1: Write the failing `use-reorder` test additions first**

Add cases asserting, via `useSaveFeedbackStore` state transitions (reset in `beforeEach`): a successful `moveTo` calls `begin` then `end` and leaves `pending === 0` with `savedAt` set; a rejected `save` calls `begin` then `end(false)` (`savedAt` stays null) and still restores the previous order and calls `onError`.

- [ ] **Step 2: Run the test and confirm the new cases fail**

```bash
cd core-front && npx -y pnpm@12.18.0 --filter @eerp/core-front build && \
  npx -y pnpm@12.18.0 --filter @eerp/shell exec vitest run src/lib/use-reorder.test.ts
```

Expected: the two new cases FAIL (store never touched); the existing cases pass.

- [ ] **Step 3: Wrap the persisting calls**

In each component, import `trackSave` from `@eerp/core-front` (extend the existing import where one exists) and wrap only the persisting `await` expression in a thunk. Keep every surrounding line (`setSaving`, `setError`, revert-on-failure, `if (!result.ok)`) byte-identical. In `Menu.tsx` wrap `setMyMenuOrder(ids)` inside `save()`; keep the `if (!result.ok) throw new Error(result.message)` line. In `use-reorder.ts` wrap `save(next.map((x) => x.id))` in `trackSave(...)` and keep the `.catch` that restores `prev` and calls `onError`. Do not "deduplicate" the double wrap on tile drags (see Review Focus / spec deviation 4).

- [ ] **Step 4: Run the `use-reorder` test and the touched component tests**

```bash
cd core-front && npx -y pnpm@12.18.0 --filter @eerp/core-front build && \
  npx -y pnpm@12.18.0 --filter @eerp/shell exec vitest run src/lib/use-reorder.test.ts src/components/TaxSettings.test.tsx src/components/OSMConnectorSettings.test.tsx
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add core-front/apps/shell/src/components/TaxSettings.tsx core-front/apps/shell/src/components/UnitSettings.tsx core-front/apps/shell/src/components/FormatSettings.tsx core-front/apps/shell/src/components/ChatterSettings.tsx core-front/apps/shell/src/components/PictureSizeSettings.tsx core-front/apps/shell/src/components/ReportsGlobalSettings.tsx core-front/apps/shell/src/components/OSMConnectorSettings.tsx core-front/apps/shell/src/components/TranslationSettings.tsx core-front/apps/shell/src/components/AccountSettings.tsx core-front/apps/shell/app/app/Menu.tsx core-front/apps/shell/src/lib/use-reorder.ts core-front/apps/shell/src/lib/use-reorder.test.ts
git commit -m "feat(shell): route auto-saving settings and reordering through trackSave"
```

### Task 4: Adopt `trackSave` in engine sites (`use-optimistic-field-move`, `diagram-canvas`)

**Files:**
- Modify: `core-front/packages/core-front/src/views/use-optimistic-field-move.ts` (line 66: `actions.update(id, patch)` inside `moveFields`)
- Modify: `core-front/packages/core-front/src/views/diagram/diagram-canvas.tsx` (line 466: `saveViewLayout(entity, layoutMode, layout)` inside the `save()` helper)
- Test: `core-front/packages/core-front/src/views/use-optimistic-field-move.test.ts` (extend)
- Test: `core-front/packages/core-front/src/views/diagram/diagram-canvas.test.tsx` (extend if the harness allows; otherwise leave unchanged and rely on the existing flush/rejection cases)

**Interfaces:**
- Consumes: `trackSave` from `./save-feedback` (same `views/` directory — do not import through the barrel from inside the package).
- Produces: no signature changes. `moveFields` keeps returning `true` unless the write throws; the diagram `save()` helper keeps its `.then(() => setSaveError(null), (e) => setSaveError(...))` handlers.

- [ ] **Step 1: Write the failing `use-optimistic-field-move` test additions first**

Add cases asserting, via `useSaveFeedbackStore` state transitions (reset in `beforeEach`): a successful `moveField`/`moveFields` calls `begin` then `end` and leaves `pending === 0` with `savedAt` set; a rejected `actions.update` calls `begin` then `end(false)` (`savedAt` stays null) and still reverts the record and sets `error`.

- [ ] **Step 2: Run the test and confirm the new cases fail**

```bash
cd core-front && npx -y pnpm@12.18.0 --filter @eerp/core-front exec vitest run src/views/use-optimistic-field-move.test.ts
```

Expected: the two new cases FAIL (store never touched); existing cases pass.

- [ ] **Step 3: Wrap the two engine writes**

In `use-optimistic-field-move.ts`: `await trackSave(() => actions.update(id, patch))` inside the existing try/catch. In `diagram-canvas.tsx`: `trackSave(() => saveViewLayout(entity, layoutMode, layout)).then(...)` with the existing handlers unchanged. The `if (!saveViewLayout || !layoutMode) return` guard stays before the wrap.

- [ ] **Step 4: Run the tests and confirm they pass**

```bash
cd core-front && npx -y pnpm@12.18.0 --filter @eerp/core-front exec vitest run src/views/use-optimistic-field-move.test.ts src/views/diagram/diagram-canvas.test.tsx
```

Expected: PASS. If `diagram-canvas.test.tsx` cannot observe the store without a large harness change, do not add brittle scaffolding: confirm its existing cases still pass and record that the `trackSave` contract is covered by Task 1.

- [ ] **Step 5: Commit**

```bash
git add core-front/packages/core-front/src/views/use-optimistic-field-move.ts core-front/packages/core-front/src/views/use-optimistic-field-move.test.ts core-front/packages/core-front/src/views/diagram/diagram-canvas.tsx core-front/packages/core-front/src/views/diagram/diagram-canvas.test.tsx
git commit -m "feat(core-front): route optimistic moves and diagram layout saves through trackSave"
```

### Task 5: Extend `TaxSettings` and `OSMConnectorSettings` tests with the host

**Files:**
- Modify: `core-front/apps/shell/src/components/TaxSettings.test.tsx`
- Modify: `core-front/apps/shell/src/components/OSMConnectorSettings.test.tsx`

**Interfaces:**
- Consumes: `SaveFeedbackHost` from `@eerp/core-front`; `useSaveFeedbackStore` for reset in `beforeEach`.

- [ ] **Step 1: Write the failing test additions**

In each file add one case that renders the component together with `<SaveFeedbackHost />` (component first, host second), resets the store in `beforeEach`, changes the control (radio switch for Tax, Enabled toggle for OSM), and asserts `await screen.findByText('Saved')` (and, before the save resolves if the mock is deferred, that `Saving…` appears). Keep the existing mock (`saveMock.mockResolvedValue({ ok: true })`) for the happy path.

- [ ] **Step 2: Run the tests and confirm they fail**

```bash
cd core-front && npx -y pnpm@12.18.0 --filter @eerp/core-front build && \
  npx -y pnpm@12.18.0 --filter @eerp/shell exec vitest run src/components/TaxSettings.test.tsx src/components/OSMConnectorSettings.test.tsx
```

Expected: the two new cases FAIL if Task 3's adoption is missing or the host is not mounted in the test; all pre-existing cases pass. (If Tasks 2–3 are complete, these may already pass — that is the expected green state; the test addition is still required as a regression pin.)

- [ ] **Step 3: Run again and confirm they pass**

Same command as Step 2. Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add core-front/apps/shell/src/components/TaxSettings.test.tsx core-front/apps/shell/src/components/OSMConnectorSettings.test.tsx
git commit -m "test(shell): assert Saved feedback from Tax and OSM settings"
```

### Task 6: i18n, convention row, and final verification

**Files:**
- Modify: `core-front/apps/shell/i18n/shell.pot` (add `msgid "Saved"` with empty `msgstr`, next to the existing `Saving…` entry)
- Modify: `core-front/apps/shell/i18n/fr.po` (add `msgid "Saved"` with `msgstr "Enregistré"`, next to the existing `Saving…` entry)
- Modify: `core-front/CLAUDE.md` (add one "Auto-save feedback" row to the conventions table, directly after the "Undo toast" row)

**Interfaces:**
- Produces: no code exports. The convention row must state: any control that persists without a Save button must run its write through `trackSave`; errors still go to banners.

- [ ] **Step 1: Add the i18n entries**

Only `Saved` is new. Verify first that `Saving…` is not duplicated:

```bash
rg -n 'msgid "Saving…"' core-front/apps/shell/i18n/fr.po core-front/apps/shell/i18n/shell.pot
```

Expected: exactly one match per file (fr.po:185, shell.pot:237).

- [ ] **Step 2: Add the convention row**

One row, same table format as the neighbouring rows, naming `trackSave` and `views/save-feedback.tsx` and stating that errors still go to banners.

- [ ] **Step 3: Run the front gate**

```bash
make test-front
```

Expected: PASS (install + core-front build + lint + typecheck + coverage, 80% thresholds).

- [ ] **Step 4: Run the full gate before pushing**

```bash
make test
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add core-front/apps/shell/i18n/shell.pot core-front/apps/shell/i18n/fr.po core-front/CLAUDE.md
git commit -m "docs(front): add Saved translation and auto-save feedback convention"
```

- [ ] **Step 6: Open the PR**

State in the PR description: presentation-only change, no MCP impact, no schema change / no `tools/eerp-upgrade` step. Reference issue #143. Do not push until `make test` passes.
