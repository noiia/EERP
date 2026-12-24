import {
  FORM_COLUMNS_ID,
  FORM_HEADER_ID,
  FORM_NOTEBOOK_ID,
  registerHeaderButtonAction,
  type Condition,
  type FrontRoute,
  type HeaderButtonContext,
  type HeaderButtonDescriptor,
  type ViewDescriptor,
} from '@eerp/core-front'

// stock_move — a reception, delivery, discard or restocking. Reference,
// status, effective date, counterpart and company are server-owned (read-only
// here); Validate and Cancel are server-side steps (move_guard.go / stock.go),
// same shape as sale's workflow buttons.

function runAction(ctx: HeaderButtonContext, action: string) {
  if (!ctx.runAction) throw new Error('record actions are not available here')
  return ctx.runAction(action, { revalidate: ['stock_move_line', 'stock_quant'] })
}

// Validate answers {record, negative}: the keys of lines that left stock below
// zero. HeaderButtonContext has no toast/notify helper, so that non-blocking
// warning is not shown here (no new engine API for it).
registerHeaderButtonAction({
  entity: 'stock_move',
  name: 'warehouse.validateMove',
  handler: async (ctx) => {
    await runAction(ctx, 'validate')
  },
})

registerHeaderButtonAction({
  entity: 'stock_move',
  name: 'warehouse.cancelMove',
  handler: async (ctx) => {
    await runAction(ctx, 'cancel')
  },
})

const planned = { visible: { field: 'status', op: 'eq', value: 'planned' } } as const

const moveHeaderButtons: HeaderButtonDescriptor[] = [
  { name: 'warehouse.validateMove', label: 'Validate', states: planned },
  { name: 'warehouse.cancelMove', label: 'Cancel', variant: 'secondary', states: planned },
]

const location = (name: string, label: string): ViewDescriptor['fields'][number] => ({
  name,
  label,
  type: 'relation',
  relation: { entity: 'stock_location', kind: 'many2one', labelField: 'name' },
})

const usesSource: Condition = { field: 'move_type', op: 'in', value: ['delivery', 'discard', 'restocking'] }
const usesDestination: Condition = { field: 'move_type', op: 'in', value: ['reception', 'restocking'] }

const moveFields: ViewDescriptor['fields'] = [
  { name: 'reference', label: 'Reference', type: 'text', readOnly: true },
  {
    name: 'move_type',
    label: 'Type',
    type: 'selection',
    required: true,
    selection: { options: ['reception', 'delivery', 'discard', 'restocking'] },
  },
  {
    name: 'status',
    label: 'Status',
    type: 'selection',
    readOnly: true,
    selection: { options: ['planned', 'done', 'cancelled'] },
  },
  { name: 'planned_date', label: 'Planned date', type: 'date', widget: 'datetime' },
  { name: 'effective_date', label: 'Effective date', type: 'date', widget: 'datetime', readOnly: true },
]

const addressColumns = [
  'address_number',
  'address_complement',
  'address_street',
  'address_zip_code',
  'address_city',
  'address_state',
  'address_country',
]

const moveFormFields: ViewDescriptor['fields'] = [
  ...moveFields,
  // Each location shows only for the move types that use it (Go clears the other).
  {
    ...location('source_location_id', 'Source location'),
    states: { visible: usesSource, required: usesSource },
  },
  {
    ...location('destination_location_id', 'Destination location'),
    states: { visible: usesDestination, required: usesDestination },
  },
  {
    // Plain uuid in warehouse (no import of contact): the form makes it a contact many2one,
    // and picking one copies its address into the move's delivery address.
    name: 'partner_id',
    label: 'Partner',
    type: 'relation',
    relation: { entity: 'contact', kind: 'many2one', labelField: 'name' },
    widgetOptions: { fillFields: Object.fromEntries(addressColumns.map((c) => [c, c])) },
  },
  {
    name: 'origin_ref',
    label: 'Original document',
    type: 'text',
    states: { readOnly: { field: 'status', op: 'ne', value: 'planned' } },
  },
  {
    name: 'lines',
    label: 'Lines',
    type: 'relation',
    relation: {
      entity: 'stock_move_line',
      kind: 'one2many',
      inverseField: 'move_id',
      labelField: 'product_id',
      formPath: '/warehouse/move_lines/:id',
    },
    widgetOptions: {
      deletable: true,
      columns: [
        { key: 'product_id', label: 'Product' },
        { key: 'variant_id', label: 'Variant' },
        { key: 'asked_qty', label: 'Asked quantity' },
        { key: 'done_qty', label: 'Done quantity' },
        { key: 'packages', label: 'Packages' },
        { key: 'uom_id', label: 'Unit of measure' },
      ],
    },
  },
  { name: 'address', label: 'Delivery address', type: 'address', widget: 'form' },
  { name: 'carrier', label: 'Carrier', type: 'text' },
  { name: 'tracking_number', label: 'Tracking number', type: 'text' },
  { name: 'weight', label: 'Weight', type: 'number', widget: 'float' },
  {
    name: 'weight_uom_id',
    label: 'Weight unit',
    type: 'relation',
    relation: { entity: 'product_uoms', kind: 'many2one', labelField: 'name', filter: { type: 'weight' } },
  },
  { name: 'shipping_date', label: 'Shipping date', type: 'date', widget: 'datetime' },
  {
    name: 'incoterm',
    label: 'Incoterm',
    type: 'selection',
    selection: { options: ['EXW', 'FCA', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP', 'FAS', 'FOB', 'CFR', 'CIF'] },
  },
  { name: 'delivery_note', label: 'Delivery note', type: 'text', widget: 'long' },
]

const moveListView: ViewDescriptor = {
  entity: 'stock_move',
  viewType: 'tree',
  navLabel: 'Movements',
  fields: moveFields,
  formPath: '/warehouse/moves/:id',
  createPermission: 'stock_move:stock_move:write',
  permissions: ['stock_move:stock_move:read'],
  viewModeDefaults: { kanbanStatusField: 'status' },
}

const moveFormView: ViewDescriptor = {
  entity: 'stock_move',
  viewType: 'form',
  fields: moveFormFields,
  permissions: ['stock_move:stock_move:read'],
  statusBar: { field: 'status' },
  headerButtons: moveHeaderButtons,
  layout: [
    { kind: 'row', id: FORM_HEADER_ID, children: [{ kind: 'field', name: 'reference', variant: 'title' }] },
    {
      kind: 'group',
      id: FORM_COLUMNS_ID,
      columns: 2,
      children: [
        { kind: 'field', name: 'move_type' },
        { kind: 'field', name: 'status' },
        { kind: 'field', name: 'source_location_id' },
        { kind: 'field', name: 'destination_location_id' },
        { kind: 'field', name: 'partner_id' },
        { kind: 'field', name: 'planned_date' },
        { kind: 'field', name: 'effective_date' },
        { kind: 'field', name: 'origin_ref' },
      ],
    },
    {
      kind: 'notebook',
      id: FORM_NOTEBOOK_ID,
      children: [
        { kind: 'page', id: 'move_lines_page', title: 'Lines', children: [{ kind: 'field', name: 'lines' }] },
        {
          kind: 'page',
          id: 'move_delivery_page',
          title: 'Delivery details',
          children: ['address', 'carrier', 'tracking_number', 'weight', 'weight_uom_id', 'shipping_date', 'incoterm', 'delivery_note'].map(
            (name) => ({ kind: 'field' as const, name }),
          ),
        },
      ],
    },
  ],
}

export const moveRoutes: FrontRoute[] = [
  { path: '/warehouse/moves', descriptor: moveListView, permission: 'stock_move:stock_move:read' },
  { path: '/warehouse/moves/:id', descriptor: moveFormView, permission: 'stock_move:stock_move:read' },
]
