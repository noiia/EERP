# Euro-Office: auto-hide the top bar (#115)

**Why.** The Euro-Office viewer (`OfficeDialog`, `core-front/packages/core-front/src/views/office-file.tsx`) always
shows its 64 px bar (file name, host actions, Download, Close) above the document; on a laptop or a phone that is
space the document needs.

**Constraint.** The document is an iframe from the Euro-Office server: while the pointer or a finger is over it, our
page receives no mouse or touch events. Edge detection and pull-down must therefore use our own elements laid over
the document's top edge.

## Approaches
- **Overlay bar with reveal zones (picked, approved).** The bar floats over the document and slides in/out with a
  transform; the editor keeps the full height, so revealing never resizes the iframe.
- Collapse the bar in the layout (height animation) — rejected: every reveal resizes the editor iframe.
- Hide on scroll inside the document — rejected: the iframe's scroll is invisible to our page.

## Design
- Hidden by default once the document is open. Shown while the document is opening or an error is displayed
  (`pinned`): then the bar stays in the layout, so error banners (`BannerSlot`, `ViewBanner`) sit under it, visible.
  When it stops being pinned it stays visible briefly, then slides away.
- **Desktop:** an invisible 8 px strip along the top edge; the pointer entering it (or the bar) reveals the bar, leaving
  the bar hides it after a short delay.
- **Touch (`(hover: none)`):** a small visible pull tab at the top centre; a tap or a downward drag on it toggles the bar.
- **Keyboard:** focus inside the bar shows it; it hides once focus leaves.
- Slide with `transform` + transition; `prefers-reduced-motion` drops the transition.
- The reveal logic lives in a small hook, `useAutoHideHeader(pinned)`, unit-tested with fake timers.

Left to the builder: delays (600 ms after leaving, 1.5 s after unpinning), the tab's look.
No backend, API, schema or MCP impact; no upgrade-tool step.
