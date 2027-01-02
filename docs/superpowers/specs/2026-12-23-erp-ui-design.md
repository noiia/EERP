# Internal ERP visual migration

## Intent

Adopt the stone and petrol system in [DESIGN.md](../../../DESIGN.md) across the internal EERP frontend. [PRODUCT.md](../../../PRODUCT.md) defines the audience. A mixed team should recognize the same control and distinguish keyboard focus, selection, business state and errors from one module to the next. The deliverable is a visual and accessibility refactor with continuous functional parity.

This specification is for a small local model working with Superpowers. The owner selected shared foundations followed by invoice and stock pilots, then all remaining workspaces. Preparation does not authorize implementation. The owner must approve the visual contract and launch the implementation separately. The reference baseline is `UI-design` at `fd189e03`, based on `dev` at `41c532f4`. Start from the revision containing the approved spec and plan so both travel with every worktree.

## Approaches

| Approach | Benefit | Cost |
| --- | --- | --- |
| **Shared foundations, two pilots, then rollout** | A real list and form expose common defects early. Later workers inherit tested examples. | Some screens inherit new defaults before their local overrides are reconciled. Keep work on the integration branch until the complete review. |
| All layers in sequence | Fewer returns to shared files | End-to-end feedback comes late, after many changes have accumulated. |
| One business module at a time | A narrow demonstration after each pass | Shared renderers make modules interdependent. Repeated changes to them risk inconsistent results. |

## Global constraints

- Preserve routes, query parameters, descriptor order and extensions, ACLs, data contracts, calculations, workflow transitions, mutations, localization, shortcuts, persistence and recovery behavior.
- Keep Next.js 16, React 19, TypeScript, MUI 9, MUI X, Emotion, Zustand, Font Awesome and existing workspace dependencies. No framework change, UI kit, runtime Markdown parser or feature flag.
- Use DESIGN.md for visual values and PRODUCT.md for scope. Use existing code and tests for behavior. Keep the public site, embedded site preview, print/PDF content and external editor UI independent.
- Light and dark are peers. Require WCAG 2.2 AA, 4.5:1 text and 3:1 meaningful non-text contrast, visible keyboard focus and no color-only meaning.
- Keep a 48 px bar, 12/16/24 px insets below 600/at 600/at 1200 px, 36 px desktop grid headers, 40 px desktop rows, 48 px touch rows and at least 44 px touch targets. Keep POS 56/72 px exceptions.
- Preserve public exports, lazy loading, SSR and hydration. Never edit generated output, secrets, production records, the Go backend or business descriptors for a visual match.

## Architecture and decisions

### Foundation

The workspace exposes the shared engine through `@eerp/core-front`. Its source is `core-front/packages/core-front/src/views/`. The shell in `core-front/apps/shell/` and external modules consume the compiled package. Rebuild the engine before any consumer verification, including the first baseline. An existing dist directory may come from another branch. Use the actual installed workspace manifest, including module translations. Keep module activation and authorization in the current layers.

Translate frontmatter values once into the existing tokens and palette modules. Keep old export names as the supported interface. Use one paired semantic role table and resolve user choices in the shared theme. Extend the existing theme with a typed role surface for values MUI cannot express, available to the shell through the existing package. Plain MUI themes used in tests and non-ERP contexts must still render. Use standard MUI slots for text, background, action, divider, error, info, warning and success wherever possible. Use component overrides for shared defaults, renderer props for grid geometry and local layout rules only for real exceptions. Keep business-specific data colors and accessible labels.

**Proposed migration rule.** Preserve both complete historical default palettes for recognition. Upgrade exact case-insensitive matches of all five keys to the new defaults in both the cookie read and store merge. Missing keys take defaults. Keep partial custom palettes, invalid-cookie rejection and reset semantics. Do not write resolved contrast corrections back to user preferences. The new defaults are the light role values for deepOcean/ink, goBlue/primary, softWhite/canvas, steelGrey/secondary and successGreen/success. Resolve unmodified roles using the active mode. For custom colors validate each dependent foreground/background pair, including hover, pressed and selected. If a custom surface fails, restore that surface to the mode default and recheck all foregrounds. Restore only failing role pairs to safe mode values. Keep light-only choices out of dark text. Ensure SSR, the hydration render and settled mode agree for matching preferences.

**Isolation.** The root app layout wraps ERP, public site and print. Keep public `SiteTheme`, scoped preview and report CSS intact. Scope any global rules narrowly, including body-level MUI portals. Do not put ERP-wide selectors on public or print markup. Preserve the POS overlay layer above ERP dialogs and the dedicated Teams viewport. Keep the standalone database administration page outside the authenticated app chrome. Apply visual rules there without changing its access model. Cover the EERP-owned diagram launcher in Euro Office as a standalone two-control surface with host-compatible static styles. Do not modify the external editor or vendor files.

### Pilot A, invoices

Use `/app/sale/list` and an existing `/app/sale/:id`. Match [light](../../design/list-light.png) and [dark](../../design/list-dark.png) using existing live configuration. Preserve the route-derived title and enabled modes. The board shows optional modes and synthetic data. A narrower permission set must remove those options normally.

The keyboard user must be able to filter, select two records, distinguish a focused cell from both rows, open the correct authorized record and get back without an unintended write. Keep checkbox and row activation independent, estimate markers distinct from exact totals, units and numeric precision intact, and selected counts scoped to loaded rows. A failed request must not appear as a successful empty search. Keep no-data, no-match, local loading and partial-count states distinct.

### Pilot B, warehouse

Use `/app/warehouse/moves` and `/app/warehouse/moves/:id`. Match [light](../../design/form-light.png) and [dark](../../design/form-dark.png) for a planned restocking movement. Check the conditional locations, read-only status, toolbar, notebook, lines and a relation wizard. Trigger a missing destination only with isolated fixtures. Support error summary, linked field feedback and focus recovery, including invalid controls in a non-current panel. Never disable a workflow command based on visual priority. The authorized operation and save timing are unchanged.

Compare the two phone projections and basket in [light](../../design/mobile-light.png) and [dark](../../design/mobile-dark.png). Check editable CRM status separately from read-only sales and stock trails. Use the [light](../../design/states-light.png) and [dark](../../design/states-dark.png) sheets to settle emphasis, error/focus composition, control geometry and feedback. Maintain keyboard and single-pointer equivalents through existing operations and permission checks. Record any missing equivalent as a release gap until addressed.

### Rollout inventory

At the baseline there are 55 internal `app/app/**/page.tsx` entries including the home page and the catch-all, one standalone database manager and 33 non-test descriptor source files under 13 module view directories. The catch-all represents many business routes. Count both explicit entries and registered routes. Reconcile additions before closing. A route inheriting correct visuals needs evidence, not a local override.

| Family | Coverage and preserved behavior |
| --- | --- |
| Navigation and entry | Searchable reorderable launcher, dashboards, catalogs, app menus, notifications, company and presence, login, password change, consent, internal legal notice, database manager |
| Shared records | Lists, hierarchical trees, filters and saved filters, dynamic forms, embedded grids, selection and actions, attachments, relations, address, maps, text editors, notebook, chatter, reports within chatter and undo |
| Module consumers | appstore, contact, crm, crminheritdemo, cron, event, pos, project, propertymanagement, sale, teams, warehouse, website. Keep view modes, extensions, field state and translated formats. |
| Admin and tools | Settings hub and all subsections, roles and rights, integrations, appearance, localization, developer tools, store catalog and module operations, internal website settings, page editor controls and workflow map |
| Planning | Kanban, calendar, charts, Graph dashboard, Gantt, roadmap, dependencies, exchange, WBS, PERT, OBS, PBS, risks, insights, matrices, zones, legends, four project pages. Preserve geometry, project pinning, dates, export and drag semantics. |
| Collaboration | Teams channels, direct messages, files, downloads, shares, permissions, member dialogs, tasks, Office overlays, diagram picker, device-sized canvases and shortcuts |
| Till | Markets, setup, lock, open collection, product lookup, variants, basket, pending payment, receipt preview, history and settings. Preserve offline, device, session, amount, card and cash behavior. |

## Execution and acceptance

**Engineering decisions for review.** Keep Gantt's 32 px drawing rows and 4 px gaps, including the shared coordinate basis for arrows and milestones. The 48 px touch grid rule applies to record tables. For a fine timeline target that cannot fit 44 px, expose its existing operation via an adjacent accessible control or a 44 px action menu outside the drawing, using the same guards and callbacks. Do not enlarge only the painted bar, overlap neighboring targets or change schedule math.

Use the full four-width by two-mode capture matrix for the invoice list, warehouse form, Teams workspace and open POS basket. Use English at all four widths, repeat French at 390 and 1280. Repeat 320 px reflow, zoom, keyboard and accessibility checks once per distinct layout family. For each other dedicated surface and distinct renderer capture at 390 and 1280 in both modes. Reuse those captures for routes sharing the same renderer and layout only after checking their actual fields, permissions and overflow. Link each reused result to its route entry. Exercise the breakpoints that change each layout on both sides. Site, preview and print need before/after isolation comparisons only.

Use one ordered implementation stream with a fresh implementer and independent review per task. The controller owns the progress ledger, baselines, evidence paths, preflight conflict scan and final comparison. Use the installed Superpowers task-brief extractor. Keep each brief self-contained with one task, explicit owners, tests, relevant design sections and the interface inherited from earlier work. A worker may narrow its diff if shared changes already satisfy its scope. Record the test and comparison proving that decision. Avoid mechanical churn. No blind replacement of colors or arbitrary CSS cleanup.

- At foundation, verify paired role mapping, both legacy defaults, custom persistence, hydration, portal scope, keyboard and reduced motion. Prove the public site, preview and print baseline remain independent.
- Before generalization, review both pilots at 390 and 1280 px in both modes. Resolve shared failures at their owner and rerun affected tests. Do not propagate an unreviewed local workaround.
- For each remaining family, record the path or renderer, state, locale, theme, viewport, outcome, relevant commit and private evidence location. Record unavailable data, accounts, hardware or browser capability explicitly. Continue independent work. Missing verification is never a pass.
- Final review applies the acceptance checklist in DESIGN.md, including 320 px reflow, 390/768/1280/1536 px captures, zoom, keyboard, touch, assistive technology, EN/FR, relevant preference combinations, regression tests, build, console, network and design checks. Use disposable fixtures for mutations, mock payments and database operations. Exclude real records, secrets and tokens from screenshots, reports and commits.
- Keep each change reversible by task commits. Revert dependent tasks in reverse order if needed. No reset of user storage, data migration, push, merge, production deployment or changes to existing worktrees as part of this plan.

**Left to the implementer.** Choose the smallest compatible MUI prop, selector or layout composition within each owner. Exact dimensions, color decisions, behavior and scope remain fixed. Update stale visual assertions and documentation alongside their owners. Report any conflict that requires changing a business rule or the design contract.
