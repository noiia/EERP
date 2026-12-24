import { orderPricingFields } from './price_list_views'
import {
  exportReportPDF,
  FORM_COLUMNS_ID,
  FORM_NOTEBOOK_ID,
  registerFieldFunction,
  registerHeaderButtonAction,
  registerMenuAction,
  type FrontRoute,
  type HeaderButtonContext,
  type HeaderButtonDescriptor,
  type MenuNode,
  type Operation,
  type ViewDescriptor,
} from '@eerp/core-front'

// invoice — the billing document. Every `entity` name is the Go route
// prefix from module.go's orm.Register calls — NOT the module slug 'sale'.

/** The Invoice record as served by Go's /invoice endpoints (BaseModel + business fields). */
export interface Invoice {
  id: string
  /** true ⇔ a picture exists on this record's logo anchor (picture service). */
  logo?: boolean | null
  issuer_name?: string
  // issuer_address_* — the type: 'address' composite field's 7 sibling
  // columns (core-front's AddressWidget). Never edited on the invoice form
  // itself (see formFields below) — blank falls back to the active
  // company's own address at print time (reports/invoice_report.ts's
  // companyFallback).
  issuer_address_number?: number | null
  issuer_address_complement?: string
  issuer_address_street?: string
  issuer_address_zip_code?: string
  issuer_address_city?: string
  issuer_address_state?: string
  issuer_address_country?: string
  issuer_phone?: string
  issuer_email?: string
  number: string
  issue_date?: string | null
  subject?: string
  customer_id?: string | null
  /** Bill-to snapshot, captured at invoice time — see module.go's doc comment. */
  customer_name: string
  customer_email?: string
  // customer_address_* mirrors issuer_address_*'s composite shape — edited
  // on the form (type: 'address' widget, formFields below).
  customer_address_number?: number | null
  customer_address_complement?: string
  customer_address_street?: string
  customer_address_zip_code?: string
  customer_address_city?: string
  customer_address_state?: string
  customer_address_country?: string
  due_date?: string | null
  /** One of the selection field's options: draft/sent/paid/overdue/cancelled. */
  status?: string
  reference?: string
  /** The quote this invoice was created FROM (quote_views.ts's
   * sale.acceptQuote header button handler) — null for an invoice raised
   * directly, never through a quote's Accept flow. */
  quote_id?: string | null
  subtotal?: number | null
  tax_amount?: number | null
  total?: number | null
  payment_method?: string
  payment_terms?: string
  legal_notice?: string
}

// default as a FUNCTION (same name-not-function rule as compute): a new
// invoice starts dated today, same pattern as crm.defaultSatisfaction.
registerFieldFunction({
  entity: 'invoice',
  name: 'sale.defaultIssueDate',
  depends: [],
  handler: () => new Date().toISOString().slice(0, 10),
})

// sale.printInvoice — the invoice form's Print > Invoice menu action
// (docs/adr/ADR-011), reusing the exact "call the BFF, open the PDF" logic
// the old ReportExportButton had (exportReportPDF, engine-shared) rather than
// duplicating the fetch dance here.
registerMenuAction({
  entity: 'invoice',
  name: 'sale.printInvoice',
  handler: ({ recordId, draft }) => exportReportPDF('sale.invoice', recordId, draft),
})

// Invoice workflow: draft -> confirmed -> sent -> paid. Confirm and Send are
// server-side steps (modules/sale/workflow.go, HeaderButtonContext.runAction)
// — Confirm needs at least one line; Send emails the invoice's PDF to its
// Customer and every Recipient. Same shape as quote_views.ts's buttons.
function runAction(ctx: HeaderButtonContext, action: string) {
  if (!ctx.runAction) throw new Error('record actions are not available here')
  return ctx.runAction(action)
}

registerHeaderButtonAction({
  entity: 'invoice',
  name: 'sale.confirmInvoice',
  handler: async (ctx) => {
    await runAction(ctx, 'confirm')
  },
})

registerHeaderButtonAction({
  entity: 'invoice',
  name: 'sale.sendInvoice',
  handler: async (ctx) => {
    await runAction(ctx, 'send')
  },
})

// Update prices re-prices the draft's lines from today's price lists (lines
// copied from an accepted quote keep their quoted prices).
registerHeaderButtonAction({
  entity: 'invoice',
  name: 'sale.repriceInvoice',
  handler: async (ctx) => {
    if (!ctx.runAction) throw new Error('record actions are not available here')
    await ctx.runAction('reprice', { revalidate: ['sale_line'] })
  },
})

const invoiceHeaderButtons: HeaderButtonDescriptor[] = [
  { name: 'sale.confirmInvoice', label: 'Confirm', states: { visible: { field: 'status', op: 'eq', value: 'draft' } } },
  { name: 'sale.sendInvoice', label: 'Send', states: { visible: { field: 'status', op: 'eq', value: 'confirmed' } } },
  {
    name: 'sale.repriceInvoice',
    label: 'Update prices',
    variant: 'secondary',
    states: { visible: { field: 'status', op: 'eq', value: 'draft' } },
  },
]

export const fields: ViewDescriptor['fields'] = [
  // Never typed: Go gives every new invoice the next number of the company's
  // yearly invoice sequence (INV-2026-0001 — modules/sale/sequence.go).
  { name: 'number', label: 'Number', type: 'text', readOnly: true },
  // The bill-to snapshot printed on the PDF (Invoice.CustomerName's own doc
  // comment, module.go) — kept in the compact/list set since it's what the
  // List's DataGrid can actually render as a readable column (a many2one's
  // raw FK id would not). customer_id below (form-only) is the PRIMARY way
  // to fill it now: picking a contact there auto-fills this via
  // widgetOptions.fillFields, though it stays manually editable/overridable
  // for a customer with no real Contact record.
  { name: 'customer_name', label: 'Customer name', type: 'text', required: true },
  {
    name: 'status',
    label: 'Status',
    type: 'selection',
    selection: { options: ['draft', 'confirmed', 'sent', 'paid', 'overdue', 'cancelled'] },
  },
  { name: 'issue_date', label: 'Issue date', type: 'date', default: 'sale.defaultIssueDate' },
  { name: 'due_date', label: 'Due date', type: 'date' },
  { name: 'total', label: 'Total', type: 'number', widget: 'float', readOnly: true },
]

// Everything below renders on the FORM only (same split as crm's
// contact_id/tags): the list's DataGrid stays to the compact scalar set above.
const formFields: ViewDescriptor['fields'] = [
  {
    name: 'logo',
    hideLabel: true,
    label: 'Company logo',
    type: 'boolean',
    widget: 'picture',
  },
  ...fields,
  {
    // The PRIMARY way to set the customer now: picking a real contact here
    // auto-fills customer_name/customer_email above via widgetOptions.
    // fillFields (relation-widgets.tsx's RelationSearchWidget — a plain
    // { sourceColumn: targetField } map applied from the picked record the
    // moment it's chosen, no extra fetch). Still just a many2one FK
    // (nullable) behind those snapshot fields, never resolved live at print
    // time — see Invoice.CustomerID/CustomerName's own doc comments
    // (module.go) for why the snapshot exists at all.
    name: 'customer_id',
    label: 'Customer',
    type: 'relation',
    required: true,
    relation: { entity: 'contact', kind: 'many2one', labelField: 'name' },
    widgetOptions: { fillFields: { name: 'customer_name', email: 'customer_email' } },
  },
  // Filled by the Customer pick (fillFields) and used by Send, never typed:
  // declared so it rides the draft, but not shown.
  { name: 'customer_email', label: 'Customer email', type: 'text', invisible: true },
  { name: 'customer_address', label: 'Billing address', type: 'address', widget: 'form' },
  ...orderPricingFields,
  // No currency field: currency is now the ISSUING COMPANY's own property
  // (internal/company.Company.Currency, Settings -> Company), not duplicated
  // per document.
  // No subject or reference field on the form: the columns stay (the external
  // API and an accepted quote can still set them, and the PDF prints them when
  // set), but they're not typed here.
  // Who else Send emails the invoice to, beside the Customer (accepting a
  // quote copies its recipients here).
  {
    name: 'recipients',
    label: 'Recipients',
    type: 'relation',
    relation: {
      entity: 'contact',
      kind: 'many2many',
      via: 'invoice_recipient',
      viaFields: { own: 'invoice_id', related: 'contact_id' },
      labelField: 'name',
    },
  },
  // System-set provenance link, never hand-picked: accepting a quote
  // (workflow.go's AcceptQuote) is the only writer, at invoice creation. readOnly
  // rather than omitted from the form entirely — a user should be able to
  // SEE which quote (if any) an invoice came from.
  {
    name: 'quote_id',
    label: 'Quote',
    type: 'relation',
    readOnly: true,
    relation: { entity: 'quote', kind: 'many2one', labelField: 'number' },
  },
  // Real child table (core/modules/sale/module.go's SaleLine), not the old
  // Lines JSONB blob — the invoice's line-items table. Adding/removing rows
  // goes through the engine's one2many grid + create wizard
  // (RelationListWidget); each mutation is a real POST/PUT/DELETE against
  // /api/v1/sale_line, which is what recomputes subtotal/tax_amount/total
  // server-side (see handler.go) — not a client-side compute. Declared here
  // so it exists as a field at all; orderLinesPageOperations below (via the
  // module's own `extends`) is what actually MOVES it, and sale_totals right
  // after it, off the two-column body and into their own first-position
  // notebook page — this array's declaration order no longer decides where
  // it renders on the form.
  {
    name: 'sale_lines',
    label: 'Line items',
    type: 'relation',
    relation: { entity: 'sale_line', kind: 'one2many', inverseField: 'invoice_id', labelField: 'variant_name' },
    // Explicit columns: the line's Taxes tags (resolved per row from the line
    // form's own `taxes` many2many), the unit Go
    // prints from the line's UoM, and no raw ids (variant_id, uom_id).
    widgetOptions: {
      deletable: true,
      relatedRelationField: 'taxes',
      columns: [
        { key: 'quantity', label: 'Quantity' },
        { key: 'unit', label: 'Unit' },
        { key: 'unit_price', label: 'Unit price' },
        { key: 'subtotal', label: 'Subtotal' },
        { key: 'taxes', label: 'Taxes' },
        { key: 'total', label: 'Total' },
      ],
    },
  },
  // The HT -> tax-by-rate -> TTC recap block (docs/roadmaps — sale totals):
  // computes itself, live, from the SAME sale_lines above (each line's own
  // tax_rate, from its product/variant) rather than reading the stored
  // subtotal/tax_amount/total columns — see widgets.tsx's TaxTotalsWidget.
  // store: false — nothing here round-trips to the server.
  {
    name: 'sale_totals',
    label: 'Totals',
    type: 'totals',
    hideLabel: true,
    store: false,
    // Hovering the Tax row shows each tax rank by rank (GET /invoice/:id/taxes).
    widgetOptions: { taxDetail: true },
    relation: { entity: 'sale_line', kind: 'one2many', inverseField: 'invoice_id' },
  },
  { name: 'payment_method', label: 'Payment method', type: 'text' },
  { name: 'payment_terms', label: 'Payment terms', type: 'text', widget: 'long' },
  { name: 'legal_notice', label: 'Legal notice', type: 'text', widget: 'long' },
]

const dashboardView: ViewDescriptor = {
  entity: 'invoice',
  viewType: 'dashboard',
  fields,
  permissions: ['invoice:invoice:read'],
}

const listView: ViewDescriptor = {
  entity: 'invoice',
  viewType: 'tree',
  fields,
  formPath: '/sale/:id',
  createPermission: 'invoice:invoice:write',
  permissions: ['invoice:invoice:read'],
  // Newest first: numbers come from a yearly sequence, created_at breaks ties.
  listFilter: { order: '-number,-created_at' },
}

// The invoice form's options menu (docs/adr/ADR-011): one submenu, Print,
// holding the Invoice action registered above.
const formActions: MenuNode[] = [
  {
    kind: 'submenu',
    label: 'Print',
    children: [{ kind: 'action', label: 'Invoice', action: 'sale.printInvoice' }],
  },
]

const formView: ViewDescriptor = {
  entity: 'invoice',
  viewType: 'form',
  fields: formFields,
  permissions: ['invoice:invoice:read'],
  actions: formActions,
  // Read-only status breadcrumb, top-right of the top toolbar (see
  // StatusBarDescriptor's own doc comment): steps come straight from the
  // 'status' field's own selection.options above, so this never re-declares
  // the vocabulary — it just points at it.
  statusBar: { field: 'status' },
  headerButtons: invoiceHeaderButtons,
}

// Moves sale_lines (+ its totals recap) off the default anatomy's
// two-column body and into its own notebook page, "Order lines" — same
// self-extension shape core/modules/crm/views/crm_views.ts uses for its
// Signature page (addField there is unnecessary here since sale_lines is
// already declared in formFields above; addNode alone both creates the page
// AND extracts the field from wherever it currently sits into it).
// `position: 'first'` against FORM_NOTEBOOK_ID inserts it as the notebook's
// first tab, ahead of the synthesized "Settings" page (customer_address/
// payment_terms/legal_notice) — the invoice's line items are the first
// thing a user sees past the header, not squeezed in wherever declaration
// order happened to put it. removeField('total') first: 'total' is still
// part of `fields` (spread into formFields for the compact tree/dashboard
// columns) and would otherwise land in the default two-column body as a
// bare field — sale_totals now shows it as part of the recap instead.
export const orderLinesPageOperations: Operation[] = [
  { op: 'removeField', name: 'total' },
  {
    op: 'addNode',
    node: {
      kind: 'page',
      title: 'Order lines',
      children: [{ kind: 'field', name: 'sale_lines' }, { kind: 'field', name: 'sale_totals' }],
    },
    target: FORM_NOTEBOOK_ID,
    position: 'first',
  },
]

// Below the dates, two independent columns, as on the quote: the billing
// address on the left; the Customer on the right with the other fields
// stacked under it (Payment method, Recipients, the source Quote). The
// default two-column body fills row by row, which left a gap beside the tall
// address; one sub-group per column keeps each side top-to-bottom.
export const invoicePartiesOperations: Operation[] = [
  {
    op: 'addNode',
    node: {
      kind: 'group',
      id: 'invoice_parties',
      columns: 2,
      children: [
        { kind: 'group', id: 'invoice_parties_left', children: [{ kind: 'field', name: 'customer_address' }] },
        {
          kind: 'group',
          id: 'invoice_parties_right',
          children: [
            { kind: 'field', name: 'customer_id' },
            { kind: 'field', name: 'payment_method' },
            { kind: 'field', name: 'recipients' },
            { kind: 'field', name: 'quote_id' },
          ],
        },
      ],
    },
    target: FORM_COLUMNS_ID,
    position: 'after',
  },
]

// Routes this file contributes to sale_views.ts's assembled FrontModule.
// dashboardRoute is exported SEPARATELY from the rest and must stay FIRST in
// the module's overall routes array: Menu.tsx's landing tile links to
// `module.routes[0].path`, so the module's dashboard has to be that first
// entry regardless of which entity file's routes sale_views.ts otherwise
// lists first (quote's, for the tree-view tile-ordering reason documented
// on quote_views.ts's own quoteRoutes).
export const dashboardRoute: FrontRoute = {
  path: '/sale',
  descriptor: dashboardView,
  permission: 'invoice:invoice:read',
}

export const invoiceRoutes: FrontRoute[] = [
  { path: '/sale/list', descriptor: listView, permission: 'invoice:invoice:read' },
  { path: '/sale/:id', descriptor: formView, permission: 'invoice:invoice:read' },
]
