# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

EERP serves a mixed audience. No single trade takes priority. People move between occasional lookup, repeated entry, review and administration. A cashier on a touch device and a planner using a keyboard must both be able to complete their work.

## Product Purpose

Teams run daily operations in a modular, self-hostable ERP. They need to find the right record in the right company, understand its state, make an authorized change and tell whether it took effect.

## Operating Context

Work includes managing contacts and opportunities, issuing quotes and invoices, moving stock, taking payments, planning projects and events, sharing files and administering the workspace. Installed modules, company, permissions, language, units and saved preferences vary. The till supports offline cash sales. The public website and printed documents have separate audiences and rendering contracts.

## Capabilities and Constraints

Go owns business rules and permissions. Module descriptors and extensions define fields, actions and routes. The shared web view engine renders them. Preserve the stack, routes, data contracts, authorization, workflow transitions, shortcuts, saved layouts, theme choices and translations. Keep user data distinct from translated interface labels.

The [visual contract](DESIGN.md) covers the entire internal ERP, including Teams and the till. Give light and dark modes equal priority. Keep the public site and print outputs independent.

## Product Principles

- Make identity, scope and consequences clear before a commitment.
- Keep equivalent tasks predictable across modules and devices.
- Preserve work and context through errors and recovery.
- Distinguish pending, unavailable, estimated and confirmed information.

## Accessibility & Inclusion

Target WCAG 2.2 AA across supported themes. Support keyboard, touch, assistive technology, zoom and reduced motion. Never require color alone to understand a state.
