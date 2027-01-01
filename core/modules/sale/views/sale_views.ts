import { registerHeaderMenu, type FrontModule } from '@eerp/core-front'
import { dashboardRoute, quoteRoutes, quoteLinesPageOperations, quotePartiesOperations } from './quote_views'
import { quoteLineRoutes } from './quote_line_views'
import { priceListRoutes } from './price_list_views'
import './line_onchange'
import './customer_onchange'
import { quoteReport } from '../reports/quote_report'

// Sale frontend — DESCRIPTORS ONLY (same discipline as core/modules/crm's
// crm_views.ts). This file is ONLY an assembler: one FrontModule per
// module.json, per ModuleRegistry.register()'s "idempotent by module name"
// contract (registry.ts) — a second register() call under the same name is
// silently skipped, not merged, so the entities below can't each
// independently register their own FrontModule the way separate modules do.
// Each entity instead owns a dedicated <entity>_views.ts file exporting its
// own pieces (fields, descriptors, routes, behaviors registered at import
// time); this file only imports and assembles them. Reports live in their
// own ../reports/<name>_report.ts files (a sibling of views/, one per
// ReportDescriptor). Only this file is listed in module.json's
// static_files.views — the others are plain ES imports, not separately
// discovered.
//
// Invoices live in the Accounting app: sale keeps quotes and price lists
// only. The Invoices menu entry below points at the accounting list, and
// accepting a quote opens the created account_move there.

registerHeaderMenu('sale', 'invoices', {
  label: 'Invoices',
  entries: [
    { kind: 'line', label: 'Invoices', path: '/accounting/invoices/list', permission: 'account_move:account_move:read' },
  ],
})

const sale: FrontModule = {
  name: 'sale',
  routes: [
    // dashboardRoute MUST be first — Menu.tsx's landing tile links to
    // module.routes[0].path (see quote_views.ts's own doc comment).
    dashboardRoute,
    ...quoteRoutes,
    ...quoteLineRoutes,
    ...priceListRoutes,
  ],
  // Invoices print through accounting.invoice (account_move); sale keeps
  // only the quote report.
  reports: [quoteReport],
  extends: [
    { path: '/sale/quote/:id', operations: [...quoteLinesPageOperations, ...quotePartiesOperations] },
  ],
}

export default sale
