import { registerHeaderButtonAction, type FieldDescriptor, type FrontModule, type FrontRoute, type HeaderButtonDescriptor, type Operation, type ViewDescriptor } from '@eerp/core-front'

// pos frontend (ADR-045): descriptors only. The landing page /app/pos (market picker)
// and the till itself are shell-owned; /pos below is the launcher tile. Tickets,
// lines, payments, events, closures and devices are append-only on the server (a
// trigger refuses UPDATE/DELETE), so their views are read-only and have no create
// action. Money is integer cents, tax rates are basis points: shown as plain numbers.

const ro = (f: FieldDescriptor): FieldDescriptor => ({ ...f, readOnly: true })
const text = (name: string, label: string) => ro({ name, label, type: 'text' })
const num = (name: string, label: string) => ro({ name, label, type: 'number' })
const when = (name: string, label: string) => ro({ name, label, type: 'date', widget: 'datetime' })
const rel = (name: string, label: string, entity: string, labelField: string): FieldDescriptor =>
  ro({ name, label, type: 'relation', relation: { entity, kind: 'many2one', labelField } })

/** A read-only tree + form pair; `formPath` makes rows clickable, never a Create button. */
function readOnlyRoutes(entity: string, base: string, fields: FieldDescriptor[], opts: { hidden?: boolean; headerButtons?: HeaderButtonDescriptor[] } = {}): FrontRoute[] {
  const permission = `${entity}:${entity}:read`
  const tree: ViewDescriptor = { entity, viewType: 'tree', fields, readOnly: true, formPath: `${base}/:id`, permissions: [permission], ...(opts.hidden ? { hideFromTopBar: true } : {}) }
  const form: ViewDescriptor = { entity, viewType: 'form', fields, readOnly: true, permissions: [permission], ...(opts.headerButtons ? { headerButtons: opts.headerButtons } : {}) }
  return [
    { path: base, descriptor: tree, permission },
    { path: `${base}/:id`, descriptor: form, permission },
  ]
}

const marketFields: FieldDescriptor[] = [
  { name: 'name', label: 'Name', type: 'text', required: true },
  { name: 'company_id', label: 'Company', type: 'relation', relation: { entity: 'company', kind: 'many2one', labelField: 'name' } },
  { name: 'reader_id', label: 'Card reader', type: 'text' },
  { name: 'header', label: 'Ticket header', type: 'text', widget: 'long' },
  { name: 'footer', label: 'Ticket footer', type: 'text', widget: 'long' },
  { name: 'allow_cash', label: 'Accept cash', type: 'boolean' },
  { name: 'allow_card', label: 'Accept card', type: 'boolean' },
  { name: 'allow_check', label: 'Accept check', type: 'boolean' },
]

// The market's password is set from the market picker page (/app/pos): the engine's
// header buttons cannot open a dialog, and the password is never a form field.
const marketRoutes: FrontRoute[] = [
  {
    path: '/pos/markets',
    descriptor: { entity: 'pos_market', viewType: 'tree', fields: marketFields, formPath: '/pos/markets/:id', createPermission: 'pos_market:pos_market:write', permissions: ['pos_market:pos_market:read'] },
    permission: 'pos_market:pos_market:read',
  },
  {
    path: '/pos/markets/:id',
    descriptor: { entity: 'pos_market', viewType: 'form', fields: marketFields, permissions: ['pos_market:pos_market:read'] },
    permission: 'pos_market:pos_market:read',
  },
]

const sessionFields = [
  rel('market_id', 'Market', 'pos_market', 'name'),
  rel('device_id', 'Till', 'pos_device', 'code'),
  when('opened_at', 'Opened'),
  when('closed_at', 'Closed'),
  num('opening_float', 'Opening float (cents)'),
  num('closing_count', 'Closing count (cents)'),
  num('expected_cash', 'Expected cash (cents)'),
  num('first_number', 'First ticket'),
  num('last_number', 'Last ticket'),
  num('total_ttc', 'Total incl. tax (cents)'),
  ro({ name: 'report', label: 'Z report', type: 'text', widget: 'long' }),
]

// An administrator closes a session its till can no longer close (lost or reset
// device): Go closes it at the device's server head with no cash count
// (POST /api/v1/pos_session/:id/close, pos_session:pos_session:write).
registerHeaderButtonAction({
  entity: 'pos_session',
  name: 'pos.closeSession',
  handler: async (ctx) => {
    if (!ctx.runAction) throw new Error('record actions are not available here')
    await ctx.runAction('close', {})
  },
})

export const sessionHeaderButtons: HeaderButtonDescriptor[] = [
  {
    name: 'pos.closeSession',
    label: 'Close session',
    variant: 'secondary',
    permission: 'pos_session:pos_session:write',
    confirm: 'Only for a lost or reset till: a till still selling in this session will be blocked. Close it?',
    states: { visible: { field: 'closed_at', op: 'unset' } },
  },
]

const ticketFields = [
  text('ref', 'Ticket'),
  text('kind', 'Kind'),
  text('cancels_ref', 'Cancels'),
  when('issued_at', 'Issued'),
  rel('market_id', 'Market', 'pos_market', 'name'),
  rel('device_id', 'Till', 'pos_device', 'code'),
  num('total_ttc', 'Total incl. tax (cents)'),
  num('total_tax', 'Tax (cents)'),
  num('change', 'Change (cents)'),
  num('grand_total', 'Grand total (cents)'),
  num('reprints', 'Reprints'),
  ro({ name: 'late', label: 'Arrived after its closure', type: 'boolean' }),
  text('hash', 'Hash'),
  text('prev_hash', 'Previous hash'),
  text('signature', 'Signature'),
]

const ticketForm: FieldDescriptor[] = [
  ...ticketFields,
  ro({ name: 'lines', label: 'Lines', type: 'relation', relation: { entity: 'pos_ticket_line', kind: 'one2many', inverseField: 'ticket_id', labelField: 'name' } }),
  ro({ name: 'payments', label: 'Payments', type: 'relation', relation: { entity: 'pos_ticket_payment', kind: 'one2many', inverseField: 'ticket_id', labelField: 'method' } }),
]

const lineFields = [
  rel('ticket_id', 'Ticket', 'pos_ticket', 'ref'),
  text('name', 'Product'),
  num('quantity', 'Quantity'),
  num('unit_ttc', 'Unit price (cents)'),
  num('total_ttc', 'Total (cents)'),
  num('tax', 'Tax (cents)'),
  num('rate_bp', 'Tax rate (basis points)'),
]

const paymentFields = [
  rel('ticket_id', 'Ticket', 'pos_ticket', 'ref'),
  text('method', 'Method'),
  num('amount', 'Amount (cents)'),
]

const eventFields = [
  rel('device_id', 'Till', 'pos_device', 'code'),
  num('seq', 'Sequence'),
  text('kind', 'Event'),
  when('at', 'At'),
  text('payload', 'Details'),
  text('hash', 'Hash'),
  text('signature', 'Signature'),
]

const deviceFields = [
  text('code', 'Code'),
  text('name', 'Name'),
  num('last_number', 'Last ticket'),
  num('last_event_seq', 'Last event'),
  num('grand_total', 'Grand total (cents)'),
  num('blocked_number', 'Sync refused at ticket'),
  text('blocked_reason', 'Sync refusal'),
  when('blocked_at', 'Sync refused since'),
  text('public_key', 'Public key'),
  text('genesis', 'Genesis hash'),
]

const closureFields = [
  rel('device_id', 'Till', 'pos_device', 'code'),
  text('kind', 'Kind'),
  text('period', 'Period'),
  num('tickets', 'Tickets'),
  num('total_ttc', 'Total incl. tax (cents)'),
  num('total_tax', 'Tax (cents)'),
  num('grand_total', 'Grand total (cents)'),
  text('signature', 'Signature'),
]

// A product's till visibility, next to its price. The engine can't invert a switch,
// so the field is the stored flag itself: "Hidden from the till".
export const productTillOperations: Operation[] = [
  { op: 'addField', field: { name: 'pos_hidden', label: 'Hidden from the till', type: 'boolean' }, target: 'unit_price', position: 'after' },
]

const dashboard: FrontRoute = {
  path: '/pos',
  descriptor: { entity: 'pos_market', viewType: 'dashboard', fields: [], permissions: [] },
}

const posModule: FrontModule = {
  name: 'pos',
  routes: [
    dashboard, // first: the launcher tile links to routes[0]
    ...marketRoutes,
    ...readOnlyRoutes('pos_session', '/pos/sessions', sessionFields, { headerButtons: sessionHeaderButtons }),
    ...readOnlyRoutes('pos_ticket', '/pos/tickets', ticketFields).map((r) => (r.path.endsWith(':id') ? { ...r, descriptor: { ...r.descriptor, fields: ticketForm } } : r)),
    ...readOnlyRoutes('pos_ticket_line', '/pos/ticket_lines', lineFields, { hidden: true }),
    ...readOnlyRoutes('pos_ticket_payment', '/pos/ticket_payments', paymentFields, { hidden: true }),
    ...readOnlyRoutes('pos_event', '/pos/events', eventFields),
    ...readOnlyRoutes('pos_device', '/pos/devices', deviceFields),
    ...readOnlyRoutes('pos_closure', '/pos/closures', closureFields),
  ],
  extends: [{ path: '/warehouse/products/:id', operations: productTillOperations }],
}

export default posModule
