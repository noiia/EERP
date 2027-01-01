import {
  exportReportPDF,
  registerFieldFunction,
  registerHeaderButtonAction,
  registerMenuAction,
  type FrontRoute,
  type HeaderButtonContext,
  type HeaderButtonDescriptor,
  type MenuNode,
  type ViewDescriptor,
} from '@eerp/core-front'

// account_move — one billing document: a customer invoice or credit note
// (out_invoice / out_refund) or a vendor bill or refund (in_invoice /
// in_refund). Every `entity` name is the Go route prefix from module.go's
// orm.Register calls — NOT the module slug 'accounting'.

/** The AccountMove record as served by Go's /account_move endpoints (BaseModel + business fields). */
export interface AccountMove {
  id: string
  /** true ⇔ a picture exists on this record's logo anchor (picture service). */
  logo?: boolean | null
  /** One of: out_invoice / out_refund / in_invoice / in_refund. */
  move_type: string
  /** Drafts carry no number; Go mints it at post. */
  number: string
  /** One of: draft / posted / cancelled. */
  state?: string
  is_sent?: boolean | null
  /** One of: not_paid / partial / paid. */
  payment_state?: string
  partner_id?: string | null
  /** Partner snapshot, captured at document time. */
  partner_name: string
  partner_email?: string
  // partner_address_* mirrors the type: 'address' composite field's 7
  // sibling columns, prefixed to match the frontend field name.
  partner_address_number?: number | null
  partner_address_complement?: string
  partner_address_street?: string
  partner_address_zip_code?: string
  partner_address_city?: string
  partner_address_state?: string
  partner_address_country?: string
  issue_date?: string | null
  due_date?: string | null
  delivery_date?: string | null
  /** 'now' or 'delivery' — the pricing day Go prices the lines at. */
  pricing_date?: string
  subject?: string
  reference?: string
  vendor_reference?: string
  reversed_move_id?: string | null
  amount_untaxed?: number | null
  amount_tax?: number | null
  amount_total?: number | null
  amount_paid?: number | null
  amount_residual?: number | null
  payment_method?: string
  payment_terms?: string
  legal_notice?: string
}

// default as a FUNCTION (same name-not-function rule as compute): a new
// move starts dated today, same pattern as sale.defaultIssueDate.
registerFieldFunction({
  entity: 'account_move',
  name: 'accounting.defaultIssueDate',
  depends: [],
  handler: () => new Date().toISOString().slice(0, 10),
})

// accounting.printMove — the move form's Print > Invoice menu action,
// reusing exportReportPDF like sale.printInvoice.
registerMenuAction({
  entity: 'account_move',
  name: 'accounting.printMove',
  handler: ({ recordId, draft }) => exportReportPDF('accounting.invoice', recordId, draft),
})

// Move workflow: draft -> posted -> cancelled (server-side steps,
// modules/accounting/workflow.go, HeaderButtonContext.runAction). Post
// mints the number; Send emails a posted out-move's PDF; Reprice re-prices
// a draft out-move's unlocked lines; Reverse drafts the mirror refund.
function runAction(ctx: HeaderButtonContext, action: string, revalidate?: string[]) {
  if (!ctx.runAction) throw new Error('record actions are not available here')
  return ctx.runAction(action, { revalidate })
}

registerHeaderButtonAction({
  entity: 'account_move',
  name: 'accounting.postMove',
  handler: async (ctx) => {
    await runAction(ctx, 'post', ['account_move_line'])
  },
})

registerHeaderButtonAction({
  entity: 'account_move',
  name: 'accounting.sendMove',
  handler: async (ctx) => {
    await runAction(ctx, 'send')
  },
})

registerHeaderButtonAction({
  entity: 'account_move',
  name: 'accounting.cancelMove',
  handler: async (ctx) => {
    await runAction(ctx, 'cancel')
  },
})

registerHeaderButtonAction({
  entity: 'account_move',
  name: 'accounting.repriceMove',
  handler: async (ctx) => {
    await runAction(ctx, 'reprice', ['account_move_line'])
  },
})

// Add credit note: Reverse answers 201 with the NEW draft move directly
// (workflow.go's Reverse), then open it — out_refund under Invoices,
// in_refund under Bills.
registerHeaderButtonAction({
  entity: 'account_move',
  name: 'accounting.addCreditNote',
  handler: async (ctx) => {
    const res = await runAction(ctx, 'reverse', ['account_move_line'])
    if (typeof res.id === 'string') {
      ctx.navigate?.(res.move_type === 'in_refund' ? `/accounting/bills/${res.id}` : `/accounting/invoices/${res.id}`)
    }
  },
})

/** The body Register payment posts to POST /api/v1/account_payment. */
export interface PaymentBody {
  move_id: string
  date: string
  amount: number
  method: string
  reference: string
}

/**
 * Register payment defaults: the whole residual, today, `transfer`.
 * The handler opens the engine's `promptForm` dialog pre-filled with these
 * defaults and posts only on Confirm — the same Server-Action POST path
 * the relation widgets use for POST /api/v1/<entity>.
 */
export function buildPaymentBody(
  draft: Record<string, unknown>,
  moveId: string,
  overrides: Partial<Omit<PaymentBody, 'move_id'>> = {},
): PaymentBody {
  return {
    move_id: moveId,
    date: overrides.date ?? new Date().toISOString().slice(0, 10),
    amount: overrides.amount ?? Number(draft.amount_residual ?? 0),
    method: overrides.method ?? 'transfer',
    reference: overrides.reference ?? '',
  }
}

registerHeaderButtonAction({
  entity: 'account_move',
  name: 'accounting.registerPayment',
  handler: async (ctx) => {
    if (!ctx.promptForm) throw new Error('payment dialog is not available here')
    if (!ctx.relationOps) throw new Error('payment creation is not available here')
    const picked = await ctx.promptForm({
      title: 'Register payment',
      initial: {
        date: new Date().toISOString().slice(0, 10),
        amount: Number(ctx.draft.amount_residual ?? 0),
        method: 'transfer',
        reference: '',
      },
      fields: [
        { name: 'date', label: 'Date', type: 'date', required: true },
        { name: 'amount', label: 'Amount', type: 'number', required: true },
        { name: 'method', label: 'Method', type: 'selection', options: ['cash', 'card', 'transfer', 'cheque', 'online'], required: true },
        { name: 'reference', label: 'Reference', type: 'text' },
      ],
    })
    // Cancel: nothing is posted.
    if (!picked) return
    const overrides: Partial<Omit<PaymentBody, 'move_id'>> = {}
    if (typeof picked.date === 'string' && picked.date !== '') overrides.date = picked.date
    if (typeof picked.amount === 'number' && Number.isFinite(picked.amount)) overrides.amount = picked.amount
    if (typeof picked.method === 'string' && picked.method !== '') overrides.method = picked.method
    if (typeof picked.reference === 'string') overrides.reference = picked.reference
    await ctx.relationOps.create('account_payment', { ...buildPaymentBody(ctx.draft, ctx.recordId, overrides) })
  },
})

// The visual slot each button occupies is driven by `states.visible`
// against the live draft — Post only on a draft, Send only on a posted
// out-move, Register payment only until paid, and so on.
const moveHeaderButtons: HeaderButtonDescriptor[] = [
  { name: 'accounting.postMove', label: 'Post', states: { visible: { field: 'state', op: 'eq', value: 'draft' } } },
  {
    name: 'accounting.sendMove',
    label: 'Send by email',
    states: {
      visible: {
        all: [
          { field: 'state', op: 'eq', value: 'posted' },
          { field: 'move_type', op: 'in', value: ['out_invoice', 'out_refund'] },
        ],
      },
    },
  },
  {
    name: 'accounting.registerPayment',
    label: 'Register payment',
    states: {
      visible: {
        all: [
          { field: 'state', op: 'eq', value: 'posted' },
          { field: 'payment_state', op: 'ne', value: 'paid' },
        ],
      },
    },
  },
  {
    name: 'accounting.addCreditNote',
    label: 'Add credit note',
    states: {
      visible: {
        all: [
          { field: 'state', op: 'eq', value: 'posted' },
          { field: 'move_type', op: 'in', value: ['out_invoice', 'in_invoice'] },
        ],
      },
    },
  },
  {
    name: 'accounting.cancelMove',
    label: 'Cancel',
    variant: 'secondary',
    states: { visible: { field: 'state', op: 'in', value: ['draft', 'posted'] } },
  },
  {
    name: 'accounting.repriceMove',
    label: 'Update prices',
    variant: 'secondary',
    states: {
      visible: {
        all: [
          { field: 'state', op: 'eq', value: 'draft' },
          { field: 'move_type', op: 'in', value: ['out_invoice', 'out_refund'] },
        ],
      },
    },
  },
]

const moveTypes = ['out_invoice', 'out_refund', 'in_invoice', 'in_refund']

// Compact scalar set for the dashboard and both lists (a many2one's raw FK
// id would not render as a DataGrid column — partner_name is the snapshot).
const moveFields: ViewDescriptor['fields'] = [
  { name: 'number', label: 'Number', type: 'text', readOnly: true },
  { name: 'partner_name', label: 'Partner name', type: 'text', required: true },
  { name: 'move_type', label: 'Type', type: 'selection', selection: { options: moveTypes } },
  {
    name: 'state',
    label: 'State',
    type: 'selection',
    readOnly: true,
    selection: { options: ['draft', 'posted', 'cancelled'] },
  },
  {
    name: 'payment_state',
    label: 'Payment state',
    type: 'selection',
    readOnly: true,
    selection: { options: ['not_paid', 'partial', 'paid'] },
  },
  { name: 'issue_date', label: 'Issue date', type: 'date', default: 'accounting.defaultIssueDate' },
  { name: 'due_date', label: 'Due date', type: 'date' },
  { name: 'amount_total', label: 'Total', type: 'number', widget: 'monetary', readOnly: true },
]

// Everything below renders on the FORM only. `moveTypeDefault` differs by
// entry point: Invoices default to out_invoice, Bills to in_invoice (the two
// forms share every other field). The partner label follows `move_type`
// itself (labelBy), so switching type in the form relabels it.
function moveFormFields(moveTypeDefault: string): ViewDescriptor['fields'] {
  return [
    { name: 'logo', hideLabel: true, label: 'Company logo', type: 'boolean', widget: 'picture' },
    { name: 'number', label: 'Number', type: 'text', readOnly: true },
    {
      name: 'move_type',
      label: 'Type',
      type: 'selection',
      default: moveTypeDefault,
      selection: { options: moveTypes },
    },
    {
      name: 'state',
      label: 'State',
      type: 'selection',
      readOnly: true,
      selection: { options: ['draft', 'posted', 'cancelled'] },
    },
    {
      name: 'payment_state',
      label: 'Payment state',
      type: 'selection',
      readOnly: true,
      selection: { options: ['not_paid', 'partial', 'paid'] },
    },
    { name: 'issue_date', label: 'Issue date', type: 'date', default: 'accounting.defaultIssueDate' },
    { name: 'due_date', label: 'Due date', type: 'date' },
    {
      name: 'partner_id',
      label: 'Partner',
      labelBy: {
        field: 'move_type',
        values: { out_invoice: 'Customer', out_refund: 'Customer', in_invoice: 'Vendor', in_refund: 'Vendor' },
      },
      type: 'relation',
      required: true,
      relation: { entity: 'contact', kind: 'many2one', labelField: 'name' },
      widgetOptions: { fillFields: { name: 'partner_name', email: 'partner_email' } },
    },
    { name: 'partner_name', label: 'Partner name', type: 'text', required: true },
    // Filled by the partner pick (fillFields) and used by Send, never typed.
    { name: 'partner_email', label: 'Partner email', type: 'text', invisible: true },
    { name: 'partner_address', label: 'Address', type: 'address', widget: 'form' },
    { name: 'delivery_date', label: 'Delivery date', type: 'date' },
    {
      name: 'pricing_date',
      label: 'Pricing date',
      type: 'selection',
      widget: 'radio',
      selection: { options: ['now', 'delivery'] },
      default: 'now',
    },
    { name: 'subject', label: 'Subject', type: 'text' },
    { name: 'reference', label: 'Reference', type: 'text' },
    {
      name: 'vendor_reference',
      label: 'Vendor reference',
      type: 'text',
      states: { visible: { field: 'move_type', op: 'in', value: ['in_invoice', 'in_refund'] } },
    },
    // Server-computed rollups over the move's lines (handler.go's
    // recomputeTotals) — never typed.
    { name: 'amount_untaxed', label: 'Excl. tax', type: 'number', widget: 'monetary', readOnly: true },
    { name: 'amount_tax', label: 'Tax', type: 'number', widget: 'monetary', readOnly: true },
    { name: 'amount_total', label: 'Total', type: 'number', widget: 'monetary', readOnly: true },
    { name: 'amount_paid', label: 'Paid', type: 'number', widget: 'monetary', readOnly: true },
    { name: 'amount_residual', label: 'Residual', type: 'number', widget: 'monetary', readOnly: true },
    {
      name: 'recipients',
      label: 'Recipients',
      type: 'relation',
      relation: {
        entity: 'contact',
        kind: 'many2many',
        via: 'account_move_recipient',
        viaFields: { own: 'move_id', related: 'contact_id' },
        labelField: 'name',
      },
    },
    {
      name: 'reversed_move_id',
      label: 'Reversed move',
      type: 'relation',
      readOnly: true,
      relation: { entity: 'account_move', kind: 'many2one', labelField: 'number' },
    },
    {
      name: 'move_lines',
      label: 'Lines',
      type: 'relation',
      relation: { entity: 'account_move_line', kind: 'one2many', inverseField: 'move_id', labelField: 'name' },
      widgetOptions: {
        deletable: true,
        // Carry the move's direction into a new line's draft so its Taxes
        // tags can filter account_tax by type_tax_use (move_line_views).
        presetFromDraft: ['move_type'],
        relatedRelationField: 'taxes',
        columns: [
          { key: 'name', label: 'Product' },
          { key: 'quantity', label: 'Quantity' },
          { key: 'unit', label: 'Unit' },
          { key: 'unit_price', label: 'Unit price' },
          { key: 'subtotal', label: 'Excl. tax' },
          { key: 'taxes', label: 'Taxes' },
          { key: 'total', label: 'Total' },
        ],
      },
    },
    {
      name: 'payments',
      label: 'Payments',
      type: 'relation',
      relation: { entity: 'account_payment', kind: 'one2many', inverseField: 'move_id', labelField: 'reference' },
      // Payments are immutable (PUT 405 server-side): read-only rows, delete
      // and re-record instead.
      widgetOptions: {
        deletable: true,
        columns: [
          { key: 'date', label: 'Date' },
          { key: 'amount', label: 'Amount' },
          { key: 'method', label: 'Method' },
          { key: 'reference', label: 'Reference' },
        ],
      },
    },
    { name: 'payment_method', label: 'Payment method', type: 'text' },
    { name: 'payment_terms', label: 'Payment terms', type: 'text', widget: 'long' },
    { name: 'legal_notice', label: 'Legal notice', type: 'text', widget: 'long' },
  ]
}

const dashboardView: ViewDescriptor = {
  entity: 'account_move',
  viewType: 'dashboard',
  fields: moveFields,
  permissions: ['account_move:account_move:read'],
}

function moveListView(types: string[], formPath: string): ViewDescriptor {
  return {
    entity: 'account_move',
    viewType: 'tree',
    fields: moveFields,
    formPath,
    createPermission: 'account_move:account_move:write',
    permissions: ['account_move:account_move:read'],
    listFilter: { in: { move_type: types }, order: '-number,-created_at' },
    // Reachable through the Customers / Vendors header menus, not an
    // auto-generated top-bar button of its own.
    hideFromTopBar: true,
  }
}

function moveFormView(moveTypeDefault: string): ViewDescriptor {
  return {
    entity: 'account_move',
    viewType: 'form',
    fields: moveFormFields(moveTypeDefault),
    permissions: ['account_move:account_move:read'],
    statusBar: { field: 'state' },
    headerButtons: moveHeaderButtons,
    actions: [
      {
        kind: 'submenu',
        label: 'Print',
        children: [{ kind: 'action', label: 'Invoice', action: 'accounting.printMove' }],
      },
    ] as MenuNode[],
  }
}

// dashboardRoute MUST stay FIRST in accounting_views.ts's routes array:
// Menu.tsx's landing tile links to module.routes[0].path.
export const dashboardRoute: FrontRoute = {
  path: '/accounting',
  descriptor: dashboardView,
  permission: 'account_move:account_move:read',
}

export const invoiceRoutes: FrontRoute[] = [
  {
    path: '/accounting/invoices/list',
    descriptor: moveListView(['out_invoice', 'out_refund'], '/accounting/invoices/:id'),
    permission: 'account_move:account_move:read',
  },
  {
    path: '/accounting/invoices/:id',
    descriptor: moveFormView('out_invoice'),
    permission: 'account_move:account_move:read',
  },
]

export const billRoutes: FrontRoute[] = [
  {
    path: '/accounting/bills/list',
    descriptor: moveListView(['in_invoice', 'in_refund'], '/accounting/bills/:id'),
    permission: 'account_move:account_move:read',
  },
  {
    path: '/accounting/bills/:id',
    descriptor: moveFormView('in_invoice'),
    permission: 'account_move:account_move:read',
  },
]
