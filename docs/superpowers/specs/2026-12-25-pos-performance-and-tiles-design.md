# POS Performance Optimization & Airy Tile Redesign

**Date:** 2026-12-25
**Branch:** `feat/ui-design`
**Status:** Approved for autonomous execution

## Intent & Why

On large product catalogs (thousands to tens of thousands of products), the POS till still feels sluggish during startup/background catalog merges and search typing, and its product grid looks cramped with stretched/unrecognizable product images:
1. **Main-thread stalls on large catalogs:**
   - `mergeCatalog` in `src/pos/store.ts` sorts the entire accumulated catalog on every downloaded page using `String.prototype.localeCompare` (instantiating a collator on every comparison — O(N² log N) across pages).
   - Cold-starting a fresh till requests `CATALOG_PAGE = 2000` products (plus all taxes and variants) before showing the lock screen.
   - `Collection.tsx` runs Unicode `fold()` (`normalize('NFD')` + regex strip) on every product's name and reference on **every keystroke**.
2. **Stretched images & cramped tile wall:**
   - Inside `Collection.tsx`'s `<Button sx={{ flexDirection: 'column', minHeight: 112 }}>`, the image box (`aspectRatio: '4 / 3'`) defaults to `flexShrink: 1`, so multi-line product names squish the image container vertically into a distorted strip.
   - Tight `gap: 8px`, `p: 4px`, raw outlined buttons, and un-clamped titles create uneven heights and a dense wall of boxes; `Till.tsx` shows a bare `CircularProgress` during startup; `Home.tsx` stretches `96px`-tall buttons edge-to-edge on wide desktop monitors.

## Goals

1. **Fast Cold-Start, Background Merge & Keystroke Search:**
   - Use a single hoisted `Intl.Collator` in `mergeCatalog` and skip resorting when a delta has no added/updated products and no removals.
   - Use `INITIAL_CATALOG_PAGE = 200` on cold start (`!cached`) so a brand-new till opens ~10× faster, keeping `CATALOG_PAGE = 2000` for subsequent background pages.
   - Pre-index folded search keys once per `boot.products` change in `Collection.tsx` so filtering thousands of products per keystroke stays sub-5ms.
2. **Zero-Distortion Image Frames & Skeletons:**
   - Lock the product image frame to `aspectRatio: '4 / 3'` with `flexShrink: 0`, `objectFit: 'cover'`, `objectPosition: 'center'` so images NEVER stretch or collapse regardless of title length.
   - Show a `<Skeleton>` placeholder in `TilePicture` while queued/loading, fade/reveal on load, and render a clean Font Awesome `box-open` icon placeholder for products without a photo or when an image permanently fails retries.
   - Replace `Till.tsx`'s bare startup spinner with a till-shaped skeleton layout (`role="status"`).
3. **Breathable, Standardized POS Cards & Centered Home:**
   - Restyle `Collection.tsx` product tiles as uniform `surface` cards (`1px solid divider`, `8px` radius, `2`-line clamped title, tabular-nums price, optional subtle variant count cue) in a breathable responsive grid (`repeat(2, minmax(0, 1fr))` / `gap: 12px` on phone; `repeat(auto-fill, minmax(164px, 1fr))` / `gap: 16px` on `>= 600px`).
   - Give the basket column a distinct `background.paper` surface with clean row dividers while keeping all existing touch target sizes (`TOUCH = 56px`, `PAY = 72px`) and keyboard/long-press editing intact.
   - Center `Home.tsx`'s action buttons (`maxWidth: 560px`, `mx: 'auto'`) so wide screens don't stretch full-width mega-buttons.

## Non-Goals

- Do not alter the POS offline cryptographic chain, IndexedDB schema version, SumUp card flow, printer protocol, or Go bootstrap API contract (already paginated and `changedSince`-optimized via `origin/dev`).
- Do not change `AT_ONCE = 4` concurrency throttling in `TilePicture.tsx` (protects nginx `limit_conn` shared across shop tills).

## Global Constraints

- Keep all existing POS exports (`TOUCH`, `PAGE`, `AT_ONCE`, `CATALOG_PAGE`, `mergeCatalog`, `fetchCatalog`, `basketLines`, `addToBasket`, `setQuantity`, `fold`) and touch target minimums (`>= 56px` keys/controls, `72px` PAY button) intact.
- Preserve offline behavior, service worker versioned image URLs (`/api/pictures/:id?v=:version`), keyboard editing (`Edit quantity`), and tabular figures (`tnum`, `lnum`).
- Zero horizontal overflow at `320px`–`1920px` in both light and dark modes.
