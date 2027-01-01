import { registerHeaderMenu, type FrontModule } from '@eerp/core-front'
import { billRoutes, dashboardRoute, invoiceRoutes } from './move_views'
import { moveLineRoutes, moveLinesPageOperations } from './move_line_views'
import { paymentRoutes } from './payment_views'
import { taxRoutes } from './tax_views'
import { productTaxesOperations, variantTaxesOperations } from './product_tax_views'
import { invoiceReport } from '../reports/invoice_report'

// Accounting frontend — DESCRIPTORS ONLY (same discipline as
// core/modules/sale/views/sale_views.ts). This file is ONLY an assembler:
// one FrontModule per module.json, per ModuleRegistry.register()'s
// "idempotent by module name" contract. Each entity owns a dedicated
// <entity>_views.ts file exporting its own pieces (fields, descriptors,
// routes, header menus registered at import time); this file only imports
// and assembles them. Only this file is listed in module.json's
// static_files.views — the others are plain ES imports, not separately
// discovered.

const moveRead = 'account_move:account_move:read'

// Customers / Vendors: the move lists live under these two header menus
// (their tree routes are hideFromTopBar), splitting the one account_move
// entity by direction — Invoices + Credit notes for customers, Bills +
// Refunds for vendors. Credit notes / Refunds open the same list seeded
// with a move_type filter.
registerHeaderMenu('accounting', 'customers', {
  label: 'Customers',
  entries: [
    { kind: 'line', label: 'Invoices', path: '/accounting/invoices/list', permission: moveRead },
    { kind: 'line', label: 'Credit notes', path: '/accounting/invoices/list?filter[move_type]=out_refund', permission: moveRead },
  ],
})

registerHeaderMenu('accounting', 'vendors', {
  label: 'Vendors',
  entries: [
    { kind: 'line', label: 'Bills', path: '/accounting/bills/list', permission: moveRead },
    { kind: 'line', label: 'Refunds', path: '/accounting/bills/list?filter[move_type]=in_refund', permission: moveRead },
  ],
})

const accounting: FrontModule = {
  name: 'accounting',
  routes: [
    // dashboardRoute MUST be first — Menu.tsx's landing tile links to
    // module.routes[0].path.
    dashboardRoute,
    ...invoiceRoutes,
    ...billRoutes,
    ...moveLineRoutes,
    ...paymentRoutes,
    ...taxRoutes,
  ],
  reports: [invoiceReport],
  extends: [
    { path: '/accounting/invoices/:id', operations: moveLinesPageOperations },
    { path: '/accounting/bills/:id', operations: moveLinesPageOperations },
    // A product's Customer / Vendor taxes, next to its price
    // (product_tax_views.ts).
    { path: '/warehouse/products/:id', operations: productTaxesOperations },
    // A variant's Extra taxes, next to its price override
    // (product_tax_views.ts).
    { path: '/warehouse/variants/:id', operations: variantTaxesOperations },
  ],
}

export default accounting
