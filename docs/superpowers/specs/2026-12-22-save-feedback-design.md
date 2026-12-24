# "Saving… / Saved" feedback on auto-saving pages — design

Date: 2026-12-22. Status: draft, for implementation from the plan
`docs/superpowers/plans/2026-12-22-save-feedback.md`. Issue: #143
(`feat(front) : "Saving… / Saved" feedback on auto-saving pages`).

The issue body is the authoritative detailed specification. This document
restates its pinned decisions exactly, records the current state as verified
against the code on `feat/save-feedback` (based on `origin/dev`), and corrects
the few claims in the issue that the code contradicts.

## Intent

Several ERP pages persist a change as soon as the user touches a control
(switch, radio, blur, drag), with no Save button. The user gets no visible
confirmation that the change was stored. Add one shared "Saving… / Saved"
feedback and make every auto-saving control use it, so the behaviour is
"by design" and any future auto-saving control gets it for free.

## Goals

- One shared, app-wide save-feedback toast, mounted once, driven by a single
  counter store: `Saving…` while at least one write is in flight, then one
  `Saved` (with a check icon) when the last write succeeds.
- Every auto-saving call site listed in the issue wraps only its persisting
  call in `trackSave`; existing disabled/spinner/error behaviour is untouched.
- Overlapping saves produce a single toast: `Saving…` until the last one
  ends, then one `Saved`.
- A failed write shows no `Saved`; the call site's existing error banner is
  the feedback.
- The two strings go through `useT()`; French translations are added.
- A convention row makes `trackSave` the required path for future
  auto-saving controls.

## Non-goals

- No change to `views/undo-toast.tsx` (do not modify it).
- No change to error handling: errors stay in banners
  (`views/banner.tsx`, `ErrorAlert`, `ViewBanner`); do not move errors into
  the new toast.
- No change of behaviour for components with an explicit Save button
  (`BackupSettings`, `CronLimitsSettings`, `EventSettings`,
  `PropertyManagementSettings`, `StatusBarSettings`,
  `StripeConnectorSettings`, `WarehouseSettings`, `ModulePurgeSettings`,
  every form view, Graph mode's edit mode).
- No change to the website `PageEditor` (it already announces its save state
  in a `role="status"` line) or to `AppearanceSettings` (client-side state
  only, no network).
- Presentation-only change: no MCP impact, no schema change, no
  `tools/eerp-upgrade` step.

## Current state (verified)

All paths below were read on this branch; line numbers are as verified.

- Toast infrastructure: `core-front/packages/core-front/src/views/undo-toast.tsx`
  exports `useUndoToastStore` (a plain zustand store, no `persist`) and
  `UndoToastHost`, a MUI `Snackbar` anchored bottom/centre (`anchorOrigin`
  `{ vertical: 'bottom', horizontal: 'center' }`, `Slide` transition) whose
  `Paper` uses `elevation={6}`, `borderRadius: 2`, `pl: 1`, `pr: 1`,
  `py: 0.5`, `gap: 2`, `minWidth: 320`. It is a single slot with a
  `Recover` button, so it cannot be reused for save feedback.
  `UndoToastHost` is mounted once in
  `core-front/apps/shell/app/app/layout.tsx` (line 106, after
  `<NotificationsInit />`), imported from `@eerp/core-front`.
- Barrel: `core-front/packages/core-front/src/views/index.ts` line 88 is
  `export * from './undo-toast'`.
- Shell save results: `core-front/apps/shell/src/lib/save-result.ts` defines
  `SaveResult = { ok: true } | { ok: false; message: string }` and the
  never-throwing `attempt()` helper. Call sites that go through it inspect
  `result.ok` themselves.
- `ActionError`: `core-front/packages/core-front/src/api/errors.ts` lines
  108–116 define the `__eerpActionError` marker, the `ActionError`
  interface, and the type guard `isActionError(value): value is ActionError`.
  It is re-exported via `core-front/packages/core-front/src/api/index.ts`
  (`export * from './errors'`). `settleAction` (errors.ts:119) returns an
  `ActionError` value instead of throwing; `unwrapActionResult` /
  `unwrapActions` (errors.ts:138–156) turn it back into a thrown `ApiError`.
  Engine code in `views/` imports it directly from `../api/errors`
  (e.g. `use-optimistic-field-move.ts` line 2).
- Icons: `core-front/packages/core-front/src/views/icons.ts` already
  includes `faCheck` (line 18) in `BUILT_IN`, so
  `byPrefixAndName.fas['check']` resolves; `FontAwesomeIcon` is exported
  from the same file and used by `undo-toast.tsx`.
- Auto-saving call sites, all verified to persist on change/blur/toggle/drag
  with no Save button:

  | Site | Persisting call (verified) |
  |---|---|
  | `apps/shell/src/components/TaxSettings.tsx` | `save()` — `setTaxSettings({ price_mode: next })`, line 34 |
  | `apps/shell/src/components/UnitSettings.tsx` | `setUnitSettings({ system: next })`, line 35 |
  | `apps/shell/src/components/FormatSettings.tsx` | `setWorkspaceNumberFormat(...)`, line 61; `setWorkspaceDateFormat(next)`, line 77 |
  | `apps/shell/src/components/ChatterSettings.tsx` | `setEntityChatterVisibility(entity, enabled)`, line 42 |
  | `apps/shell/src/components/PictureSizeSettings.tsx` | `setModulePictureSize(module, next)`, line 46 |
  | `apps/shell/src/components/ReportsGlobalSettings.tsx` | `setReportsLayout(next)`, line 32 |
  | `apps/shell/src/components/OSMConnectorSettings.tsx` | `setOSMConnector(next)`, line 34 |
  | `apps/shell/src/components/TranslationSettings.tsx` | `saveDefaultLocale(next)`, line 223 |
  | `apps/shell/src/components/AccountSettings.tsx` | `setMyPreferredLocale(next)`, line 57 |
  | `apps/shell/app/app/Menu.tsx` | `save()` — `setMyMenuOrder(ids)`, line 257; also `reset()` calls `save([])`, line 268 |
  | `apps/shell/src/lib/use-reorder.ts` | `moveTo()` — `save(next.map((x) => x.id))`, line 28, with a `.catch` that restores the previous order and calls `onError` |
  | `apps/shell/src/pos/ui/Settings.tsx` | `toggle()` — `client.setVisibility(p.id, !onTill)`, line 137 (the following `refreshCatalog()` is a read, not the write) |
  | `packages/core-front/src/views/use-optimistic-field-move.ts` | `moveFields()` — `actions.update(id, patch)`, line 66, inside try/catch that reverts the record and sets `error` on rejection |
  | `packages/core-front/src/views/diagram/diagram-canvas.tsx` | `save()` helper — `saveViewLayout(entity, layoutMode, layout).then(onSaved, onError)`, line 466; `setSaveError(...)` on rejection |

- i18n: `Saving…` already exists in the shell catalog —
  `core-front/apps/shell/i18n/fr.po` line 185 (`msgstr "Enregistrement…"`)
  and `core-front/apps/shell/i18n/shell.pot` line 237. `Saved` (exact msgid)
  is not present in any `.po`/`.pot` file. See "Deviations from the issue
  text" below.
- Conventions table: `core-front/CLAUDE.md` has a conventions table whose
  last entry before the following section is the "Undo toast" row
  (line 126). There is no "Auto-save feedback" row yet.
- Tests that already exist and must keep passing: `TaxSettings.test.tsx`,
  `OSMConnectorSettings.test.tsx`, `use-reorder.test.ts`,
  `use-optimistic-field-move.test.ts`, `diagram/diagram-canvas.test.tsx`.

## Approach

### New module: `views/save-feedback.tsx`

Create `core-front/packages/core-front/src/views/save-feedback.tsx`
(`'use client'`) with its test `save-feedback.test.tsx`, following the
shape of `undo-toast.tsx` (zustand `create`, no `persist` — purely transient
client UI state).

Store, exported as `useSaveFeedbackStore`:

```ts
interface SaveFeedbackStore {
  pending: number
  savedAt: number | null
  begin(): void
  end(ok: boolean): void
}
```

- `begin` increments `pending`.
- `end` decrements `pending`, never below 0. When `ok` is true and
  `pending` reaches 0, it sets `savedAt = Date.now()`. A failure never sets
  `savedAt`.

Helper, exported:

```ts
export async function trackSave<T>(
  run: () => Promise<T>,
  isFailure = defaultIsFailure,
): Promise<T>
```

- Calls `begin()`, awaits `run()`, then `end(!isFailure(result))` and
  returns the result.
- If `run` throws: `end(false)` and rethrow the same error.
- `defaultIsFailure(r)` is true when `r` is an object with `ok === false`
  (the shell's `SaveResult`) or an `ActionError` value. Reuse the existing
  type guard `isActionError` from `../api/errors` rather than re-checking
  the `__eerpActionError` marker.
- The `isFailure` parameter defaults to `defaultIsFailure`; the default is
  part of the pinned contract (call sites pass only the thunk).

`SaveFeedbackHost` component:

- A MUI `Snackbar` anchored `bottom` / `left` (the undo toast is
  bottom-centre), with a `Paper` styled like `UndoToastHost` (same
  elevation, radius, padding — i.e. `elevation={6}`, `borderRadius: 2`,
  `pl: 1`, `pr: 1`, `py: 0.5`).
- While `pending > 0` it shows the text `Saving…`.
- When `pending` is 0 and `savedAt` was just set it shows a check icon
  (`byPrefixAndName.fas['check']`) and the text `Saved`, and hides itself
  after 2000 ms via `autoHideDuration`.
- It shows nothing for a failure (the call site's own error banner is the
  feedback).
- The text container has `role="status"` and `aria-live="polite"`.
- Both strings go through `useT()`.
- Overlapping saves produce one toast: `Saving…` until the last one ends,
  then one `Saved`. This follows from the counter, not from any queue.
  The host distinguishes "a fresh `Saved`" from a stale `savedAt` by
  remembering the `savedAt` value it has already dismissed (local state);
  a new `begin()` while `Saved` is showing switches the toast back to
  `Saving…`, and `pending` returning to 0 re-arms `Saved` on the next
  successful `end()`.

### Export and mount

- Add `export * from './save-feedback'` in
  `core-front/packages/core-front/src/views/index.ts` next to the
  `export * from './undo-toast'` line (line 88).
- Mount `<SaveFeedbackHost />` in
  `core-front/apps/shell/app/app/layout.tsx` right after the existing
  `<UndoToastHost />` (line 106), imported from `@eerp/core-front` with the
  other host imports.

### Adoption

Wrap only the persisting call in each site listed under "Current state",
keeping the existing disabled/spinner/error behaviour untouched. Example
(`TaxSettings.tsx`):

```ts
const result = await trackSave(() => setTaxSettings({ price_mode: next }))
if (!result.ok) setError(result.message)
```

Specific wraps:

- Shell settings: wrap the single `await …` line in each `save`/`toggle`/
  `onChange` handler (both saves in `FormatSettings.tsx`; the
  `setMyPreferredLocale` call in `AccountSettings.tsx` keeps its
  revert-on-failure and `saving` flag exactly as-is).
- `Menu.tsx`: wrap `setMyMenuOrder(ids)` inside `save()`; its
  `if (!result.ok) throw new Error(result.message)` behaviour is preserved,
  so `useReorder`'s `.catch` still restores the order and `reset()` still
  routes through `fail`. `use-reorder.ts`: wrap the `save(...)` call in
  `moveTo()`; its `.catch` (restore previous order, call `onError`) stays.
  Nesting `trackSave` (Menu's wrap inside `use-reorder`'s wrap) is safe
  by counter design: two `begin()`/`end()` pairs still yield one toast.
- `pos/ui/Settings.tsx`: wrap only `client.setVisibility(...)` in
  `toggle()`, not the subsequent `refreshCatalog()` read; the existing
  `try/catch` → `fail(e)` behaviour is preserved.
- `use-optimistic-field-move.ts`: wrap the `actions.update(id, patch)` call
  in `moveFields()`; the existing try/catch still reverts the record and
  sets `error` on a thrown rejection. Do not change the return contract:
  `moveFields` still returns `true` unless the write throws.
- `diagram-canvas.tsx`: wrap the `saveViewLayout(...)` promise in the
  `save()` helper (line 466), keeping its `.then(() => setSaveError(null),
  (e) => setSaveError(...))` handlers intact.

### i18n

Add the msgid `Saved` to `core-front/apps/shell/i18n/shell.pot` and
`core-front/apps/shell/i18n/fr.po` with French translation `Enregistré`.
`Saving…` already exists in both files with `Enregistrement…` (verified
above) and needs no change — the issue's "if it is not already in the
catalog" condition is false.

### Convention

Add one row "Auto-save feedback" to the conventions table of
`core-front/CLAUDE.md` (after the "Undo toast" row): any control that
persists without a Save button must run its write through `trackSave`;
errors still go to banners.

## Alternatives considered

- Reusing `UndoToastHost` / `useUndoToastStore`: rejected. It is a single
  slot with a `Recover` button and a 6 s expiry timer tied to undo
  semantics; save feedback needs a counter (several overlapping saves) and
  no action button. The issue pins: do not modify `undo-toast.tsx`.
- Per-component local "Saved" state: rejected. It duplicates the toast,
  cannot collapse overlapping saves into one toast, and every future
  auto-saving control would have to remember the pattern.
- A queue of toasts (one per save): rejected. The issue pins a single
  toast: `Saving…` until the last save ends, then one `Saved`.
- Detecting failures only via `ok === false`: rejected. Engine writes go
  through `settleAction`, which returns an `ActionError` value instead of
  throwing; `defaultIsFailure` must recognise both shapes, reusing
  `isActionError`.
- Moving errors into the new toast: rejected. Errors stay in the call
  site's banners; the host shows nothing for a failure.

## Constraints

- Presentation-only: no MCP impact (state it in the PR), no schema
  change, no `tools/eerp-upgrade` step.
- Do not modify `views/undo-toast.tsx`.
- Errors stay in banners; the new toast never shows a failure state.
- `trackSave` is a transparent wrapper: the result is returned unchanged
  and a thrown error is rethrown unchanged, so every call site's existing
  disabled/spinner/error behaviour is preserved.
- `useSaveFeedbackStore` has no `persist` (transient client UI state, like
  `useUndoToastStore`).
- Follow-ups (not part of this issue): inline list editing (tax rank
  issue) and the POS bulk visibility issue should call `trackSave` too.
  `ViewsSettings.tsx` also has an auto-saving `apply()` (line 118) but is
  not in the issue's adoption list; leave it untouched here.

## Acceptance criteria

- Toggling the Tax price mode, changing the unit system, blurring the
  Reports footer field, reordering home tiles, moving a Kanban card, etc.
  shows `Saving…` then `Saved` for about 2 s at the bottom-left.
- A rejected write shows no `Saved`; the usual error banner appears.
- Two saves in quick succession show a single toast that ends with one
  `Saved`.
- No change of behaviour for components with a Save button.

## Test plan

- `save-feedback.test.tsx` (new): success, `{ ok: false }` result, thrown
  error, `ActionError` value, two concurrent saves, `pending` never
  negative. Plus host rendering: `Saving…` while pending, `Saved` with
  check icon after success, nothing after failure, `role="status"` /
  `aria-live="polite"`, auto-hide after 2000 ms.
- Extend `TaxSettings.test.tsx` and `OSMConnectorSettings.test.tsx`:
  render the component together with `SaveFeedbackHost`, change the
  control, assert `Saved` is found.
- Extend `use-reorder.test.ts` and `use-optimistic-field-move.test.ts`:
  assert the store's `begin`/`end` are called, including on a rejected
  write. For `diagram-canvas.test.tsx`, assert the store transitions when
  a layout save succeeds and is rejected (or, if the canvas harness makes
  that brittle, assert at least that `saveViewLayout` is still called
  once per flush and `setSaveError` behaviour is unchanged — the
  `trackSave` contract itself is covered by `save-feedback.test.tsx`).
- Verification gates: targeted tests first, then `make test-front`, then
  full `make test` before pushing. Coverage must stay above 80%.

## Deviations from the issue text

Verified against the code; the spec above follows the code where they
differ:

1. `Saving…` is already in the i18n catalog
   (`core-front/apps/shell/i18n/fr.po:185`, `shell.pot:237`, French
   `Enregistrement…`). Only `Saved` / `Enregistré` is new. The issue's
   step 5 was conditional ("if it is not already in the catalog"), so
   this is a scope reduction, not a contradiction.
2. `isActionError` already exists (`core-front/packages/core-front/src/api/errors.ts:114`)
   and is exported from the api barrel; the issue anticipated this
   ("reuse its type guard if one exists") — reuse it.
3. `ViewsSettings.tsx` (`apply()`, line 118) persists on change without a
   Save button but is in neither the adoption nor the out-of-scope list.
   Left untouched; flagged as a follow-up candidate rather than silently
   adopted.
4. `Menu.tsx`'s `save()` (line 257) and `use-reorder.ts`'s `save(...)`
   (line 28) are both listed; wrapping both nests `trackSave` for tile
   drags. This is safe by counter design and is pinned explicitly so the
   implementer does not "deduplicate" one of them away.
5. All other file/line claims in the issue verified as stated:
   `TaxSettings.tsx:34`, `UnitSettings.tsx:35`, `FormatSettings.tsx:61,77`,
   `ChatterSettings.tsx:42`, `PictureSizeSettings.tsx:46`,
   `ReportsGlobalSettings.tsx:32`, `OSMConnectorSettings.tsx:34`,
   `TranslationSettings.tsx:223`, `AccountSettings.tsx:57`,
   `Menu.tsx:257`, `use-reorder.ts:28`, `pos/ui/Settings.tsx:137`,
   `use-optimistic-field-move.ts:66`, `diagram-canvas.tsx:466`,
   `views/index.ts:88`, `layout.tsx:106`.
