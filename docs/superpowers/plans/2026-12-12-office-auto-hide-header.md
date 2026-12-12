# Euro-Office auto-hide bar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** the Euro-Office viewer's top bar hides by default and reveals on top edge hover, a touch pull tab, or focus.
**Architecture:** an overlay bar driven by `useAutoHideHeader(pinned)`; reveal zones are our own elements over the iframe.
**Tech Stack:** React, MUI, vitest + testing-library.
**Spec:** docs/superpowers/specs/2026-12-12-office-auto-hide-header-design.md

## Global Constraints
- No resize of the editor iframe on reveal/hide (transform only). Error banners stay visible.

## Review Focus
- Bar pinned during loading/error; error banners never covered.
- Keyboard: tabbing into the bar reveals it; Escape/close still works.
- Touch: the tab is reachable and toggles; hover strip harmless on touch.
- Timers cleared on unmount (no state update after close).

### Task 1: Hook + wiring
**Files:** create `core-front/packages/core-front/src/views/office-header.ts` (+ `office-header.test.tsx`); modify `office-file.tsx`, `office-file.test.tsx`; i18n (shell `.po`).
**Interfaces — Produces:** `useAutoHideHeader(pinned: boolean): { shown: boolean; reveal(): void; scheduleHide(): void; toggle(): void; focusProps: { onFocus; onBlur } }`.
- [ ] Tests first: hook (pinned shows; reveal then scheduleHide hides after 600 ms; reveal cancels a pending hide; unpin keeps shown 1.5 s; toggle; focus/blur leaving the bar; unmount clears timers); dialog (bar `data-shown` false once loaded, true while loading and on error; hover strip and pull tab reveal; focus reveals).
- [ ] Implement, run, PASS; prettier, typecheck, engine suite. Commit `feat(office): auto-hide the viewer's top bar (#115)`.
