# EERP Till and final acceptance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. The owner selected **superpowers:subagent-driven-development**.

**Goal:** Finish POS, reconcile every route and verify the whole migration.

**Architecture:** Change the shared engine and MUI theme first. Prove the system on invoices and stock movements before applying it to every specialized workspace. Treat inheritance as a valid result when measured.

**Tech Stack:** Next.js App Router, React, TypeScript, MUI + Emotion, Zustand, pnpm 12.18.0, Vitest and Testing Library.

**Spec:** [Internal ERP visual migration](../../specs/2026-12-23-erp-ui-design.md) · [Visual contract](../../../../DESIGN.md) · [Product](../../../../PRODUCT.md)

## Global Constraints

- Preserve routes, query parameters, descriptor order and extensions, ACLs, data contracts, calculations, workflow transitions, mutations, localization, shortcuts, persistence and recovery behavior.
- Keep Next.js 16, React 19, TypeScript, MUI 9, MUI X, Emotion, Zustand, Font Awesome and existing workspace dependencies. No framework change, UI kit, runtime Markdown parser or feature flag.
- Use DESIGN.md for visual values and PRODUCT.md for scope. Use existing code and tests for behavior. Keep the public site, embedded site preview, print/PDF content and external editor UI independent.
- Light and dark are peers. Require WCAG 2.2 AA, 4.5:1 text and 3:1 meaningful non-text contrast, visible keyboard focus and no color-only meaning.
- Keep a 48 px bar, 12/16/24 px insets below 600/at 600/at 1200 px, 36 px desktop grid headers, 40 px desktop rows, 48 px touch rows and at least 44 px touch targets. Keep POS 56/72 px exceptions.
- Preserve public exports, lazy loading, SSR and hydration. Never edit generated output, secrets, production records, the Go backend or business descriptors for a visual match.

## Review Focus

- Lock after Back.
- Basket resize.
- Unknown card outcome.
- Offline cash.
- Print fallback.

## Worker conventions

Read your extracted brief, referenced contract sections and the existing owner tests. Paths below are relative to the repository root. Read the indicated DESIGN.md section and both matching `docs/design/{list,form,states,mobile}-{light,dark}.png` boards when relevant. The YAML governs exact values. If vision is unavailable, use computed metrics and obtain independent visual review. Never copy sample records.

Work in the named owners, preserving existing signatures unless an addition is specified. Use existing test setups. For new behavior add the named failing case before editing. For purely visual work record the failing browser check first. Keep existing behavioral assertions. Update obsolete visual expectations alongside their owners. Use the existing translation pipeline and `core-front/apps/shell/i18n/{shell.pot,fr.po}` for new UI strings. No dependency changes.

Run commands from the worktree root. Rebuild with `(cd core-front && pnpm --filter @eerp/core-front build)` after engine edits before shell, module or browser checks. Run the task's test command again after changes. Require passing suites with actual tests collected. Check the real surface at 390 and 1280 px in both modes, keyboard and touch, console and network. Report evidence paths and unavailable checks separately. Use disposable fixtures, never live payments or administrative operations.

For each commit step use `git diff --check`, stage only changed task paths by name with `git --literal-pathspecs add --`, review `git diff --cached --stat`, then use the given message. A verified inherited result needs evidence only. No empty commits, push, merge, or changes outside the isolated worktree. Return your report to the controller without spawning agents.

**Batch 8 of 8.** Start from the reviewed result of 07-collaboration.md. Use the resolved ERP theme from buildAppTheme, standard MUI slots and optional theme.erp for extra roles. [Controller guide](../2026-12-23-erp-ui.md). Preserve prop, callback and export signatures except for the explicit additions below.

---

### Task 1: Till access and sessions

**Files**

- Modify `core-front/apps/shell/src/pos/ui/PosMarkets.tsx`, `core-front/apps/shell/src/pos/ui/Till.tsx`, `core-front/apps/shell/src/pos/ui/Lock.tsx`, `core-front/apps/shell/src/pos/ui/Home.tsx`, `core-front/apps/shell/app/app/pos/page.tsx`, `core-front/apps/shell/app/app/pos/till/page.tsx`
- Test `core-front/apps/shell/src/pos/ui/PosMarkets.test.tsx`, `core-front/apps/shell/src/pos/ui/Till.test.tsx`, `core-front/apps/shell/src/pos/ui/Lock.test.tsx`, `core-front/apps/shell/src/pos/ui/Home.test.tsx`, `core-front/apps/shell/app/app/pos/page.test.tsx`, `core-front/apps/shell/app/app/pos/till/page.test.tsx`

**Interfaces** POS session phases and existing nested theme.

**Design** Specialized workspaces.

- [ ] Reproduce and pin **till access and sessions**. Mock offline cached startup, pending sync and failed opening. Confirm Back re-locks, overlay covers ERP and wrong-market data stays isolated. No registration against a real terminal.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/shell exec vitest run 'src/pos/ui/PosMarkets.test.tsx' 'src/pos/ui/Till.test.tsx' 'src/pos/ui/Lock.test.tsx' 'src/pos/ui/Home.test.tsx' 'app/app/pos/page.test.tsx' 'app/app/pos/till/page.test.tsx')
```

- [ ] Keep the till above ERP chrome and its dialogs above the till. Show device, connectivity, pending sync and failures with text. Keep 56 px controls, market selection, offline startup, lock and session handling unchanged.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align till access and sessions"`.

### Task 2: Product lookup and basket

**Files**

- Modify `core-front/apps/shell/src/pos/ui/Collection.tsx`
- Test `core-front/apps/shell/src/pos/ui/Collection.test.tsx`, `core-front/apps/shell/src/pos/pricing.test.ts`

**Interfaces** Collection and Basket, existing TOUCH and paging constants.

**Design** Specialized workspaces, mobile boards.

- [ ] Reproduce and pin **product lookup and basket**. At 899/900 and 390/768/1280/1536 check basket totals and focus. Repeat French 390/1280. In the empty fixture assert the Pay control is disabled. Compare four-line 180,00 € board example and zero-quantity removal.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/shell exec vitest run 'src/pos/ui/Collection.test.tsx' 'src/pos/pricing.test.ts')
```

- [ ] Keep 4:3 product images, labeled lookup, variants, additive quantities, 56 px controls and accessible equivalent for long-press quantity editing. Retain desktop basket 380 px, below 900 bottom summary and 70dvh drawer. Use 72 px basket Pay, compact 56 px Pay and tabular total.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align product lookup and basket"`.

### Task 3: Payment and uncertain outcomes

**Files**

- Modify `core-front/apps/shell/src/pos/ui/Payment.tsx`
- Test `core-front/apps/shell/src/pos/ui/Payment.test.tsx`, `core-front/apps/shell/src/pos/ui/Till.test.tsx`, `core-front/apps/shell/src/pos/payment.test.ts`, `core-front/apps/shell/src/pos/sync.test.ts`

**Interfaces** Existing terminal callbacks and transaction state only.

**Design** Specialized workspaces.

- [ ] Reproduce and pin **payment and uncertain outcomes**. Using the existing fake client and timers assert `expect(startCard).toHaveBeenCalledTimes(1)` with startCard bound to the fixture start spy after pending, rerender and reconnect. Verify resumed payment does not start again, offline card unavailable and cash completes once.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/shell exec vitest run 'src/pos/ui/Payment.test.tsx' 'src/pos/ui/Till.test.tsx' 'src/pos/payment.test.ts' 'src/pos/sync.test.ts')
```

- [ ] Use amount style for remaining/change, minimum 56 px keypad and labeled, mutually distinct offline, waiting, failed and successful states. Retain split amounts, keyboard input, Back restrictions, cutoff, poll, confirmation and resume logic. Never infer failure from elapsed time.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align payment and uncertain outcomes"`.

### Task 4: Receipt, history and till settings

**Files**

- Modify `core-front/apps/shell/src/pos/ui/ReceiptPreview.tsx`, `core-front/apps/shell/src/pos/ui/Former.tsx`, `core-front/apps/shell/src/pos/ui/Settings.tsx`
- Test `core-front/apps/shell/src/pos/ui/ReceiptPreview.test.tsx`, `core-front/apps/shell/src/pos/ui/Former.test.tsx`, `core-front/apps/shell/src/pos/ui/Settings.test.tsx`, `core-front/apps/shell/src/pos/ui/Payment.test.tsx`

**Interfaces** Screen controls around receipts, earlier sales and device configuration.

**Design** Specialized workspaces.

- [ ] Reproduce and pin **receipt, history and till settings**. Mock missing printer, long receipt, cancelled password prompt and closing blocked offline. Verify identical receipt data and no physical print, terminal action or session close.
- [ ] Run the baseline below. Confirm the intended failure or record the visual gap.

```bash
(cd core-front && pnpm --filter @eerp/shell exec vitest run 'src/pos/ui/ReceiptPreview.test.tsx' 'src/pos/ui/Former.test.tsx' 'src/pos/ui/Settings.test.tsx' 'src/pos/ui/Payment.test.tsx')
```

- [ ] Preserve printed content, ESC/POS, Z report, pairing and cancellation checks. Align history figures and statuses. Use clear selection, isolated errors and touch-safe confirmation actions.
- [ ] Repeat the command and check. Require PASS and record evidence.
- [ ] Commit `git commit -m "refactor(ui): align receipt, history and till settings"`.
