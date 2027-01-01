import { FORM_NOTEBOOK_ID, type FrontRoute, type Operation, type ViewDescriptor } from '@eerp/core-front'

// account_move_line — one row of a move's item table, snapshotted from a
// product variant (core/modules/accounting/module.go's AccountMoveLine).
// Subtotal/Total are computed server-side from the line's tax links; name,
// unit and unit price are snapshotted from the variant at creation.

/** One account_move_line row. */
export interface AccountMoveLine {
  id: string
  move_id: string
  variant_id: string
  /** Snapshotted from the variant/product at line creation. */
  name: string
  quantity: number
  uom_id?: string | null
  unit?: string
  unit_price: number
  subtotal?: number
  total?: number
}

const moveLineFields: ViewDescriptor['fields'] = [
  {
    name: 'move_id',
    label: 'Move',
    type: 'relation',
    required: true,
    relation: { entity: 'account_move', kind: 'many2one', labelField: 'number' },
  },
  {
    name: 'variant_id',
    label: 'Product variant',
    type: 'relation',
    required: true,
    relation: { entity: 'product_variant', kind: 'many2one', labelField: 'name' },
  },
  // Snapshotted by Go from the chosen variant (handler.go's
  // snapshotFromVariant) — never hand-typed.
  { name: 'name', label: 'Product', type: 'text', readOnly: true },
  { name: 'quantity', label: 'Quantity', type: 'number', required: true },
  {
    name: 'uom_id',
    label: 'Unit of measure',
    type: 'relation',
    relation: { entity: 'product_uoms', kind: 'many2one', labelField: 'name' },
  },
  { name: 'unit', label: 'Unit', type: 'text', readOnly: true },
  { name: 'unit_price', label: 'Unit price', type: 'number', widget: 'float', readOnly: true },
  // The line's taxes as tags. When no tax_ids are chosen, Go resolves the
  // product's taxes by the parent move's direction (out_* customer taxes,
  // in_* vendor taxes — handler.go's resolveLineTaxes/ProductTaxes); the
  // tags widget itself offers the whole account_tax catalog and Go
  // validates any explicit tax_ids.
  {
    name: 'taxes',
    label: 'Taxes',
    type: 'relation',
    widgetOptions: { unsavedField: 'tax_ids' },
    relation: {
      entity: 'account_tax',
      kind: 'many2many',
      via: 'account_move_line_tax',
      viaFields: { own: 'move_line_id', related: 'tax_id' },
      labelField: 'name',
    },
  },
  // A new line's chosen taxes ({id, name} records), sent with the create.
  { name: 'tax_ids', label: 'Taxes', type: 'text', invisible: true, default: null },
  { name: 'subtotal', label: 'Excl. tax', type: 'number', widget: 'monetary', readOnly: true },
  { name: 'total', label: 'Total', type: 'number', widget: 'monetary', readOnly: true },
]

const moveLineFormView: ViewDescriptor = {
  entity: 'account_move_line',
  viewType: 'form',
  fields: moveLineFields,
  permissions: ['account_move_line:account_move_line:read'],
}

export const moveLineRoutes: FrontRoute[] = [
  { path: '/accounting/lines/:id', descriptor: moveLineFormView, permission: 'account_move_line:account_move_line:read' },
]

// Moves move_lines off the default two-column body into its own first
// notebook page, "Lines" — same self-extension shape as sale's
// orderLinesPageOperations, applied to both move forms in
// accounting_views.ts.
export const moveLinesPageOperations: Operation[] = [
  {
    op: 'addNode',
    node: {
      kind: 'page',
      title: 'Lines',
      children: [{ kind: 'field', name: 'move_lines' }],
    },
    target: FORM_NOTEBOOK_ID,
    position: 'first',
  },
]
