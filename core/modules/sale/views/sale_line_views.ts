import { linePriceListField } from './price_list_views'
import { type FrontRoute, type ViewDescriptor } from '@eerp/core-front'

// sale_line — a line item snapshotted from a product.variant, one row per
// invoice line (core/modules/sale/module.go's SaleLine).

/** One sale_line row — a line item snapshotted from a product.variant. */
export interface SaleLine {
  id: string
  invoice_id: string
  variant_id: string
  variant_name?: string
  quantity: number
  unit?: string
  unit_price?: number
  /** Server-computed final price — quantity × unit_price plus every tax in
   * `taxes` (percentage or fixed, cascaded by rank) — see
   * core/modules/sale/handler.go's ComputeLineTotal. Whether this already
   * has tax baked in or tax sits on top of quantity×unit_price depends on
   * the workspace's Settings -> Tax price mode. Never hand-typed. */
  total?: number
  /** Server-computed tax-EXCLUDED contribution — always quantity×unit_price
   * when the workspace prices tax_excluded, but back-derived from total
   * when tax_included. Never hand-typed; not shown on the form (total is
   * what the user cares about), only read by the invoice's own Subtotal
   * rollup (handler.go's sumLines). */
  subtotal?: number
}

// sale_line's own descriptor — needed so the invoice form's one2many
// create-wizard (RelationListWidget/RelationCreateWizard) has a form to
// render: invoice_id is preset+hidden by the wizard's context (same
// contact.crm_records/contact_id pattern), variant_id is the line's real
// "product.variant many2one" first column, and unit_price is read-only
// because the backend snapshots it from the chosen variant's product
// (core/modules/sale/handler.go) — never hand-typed. The line's taxes are
// the Taxes tags (they start as its variant's: the product's taxes plus the
// variant's extra ones — variant_tax.go).
const saleLineFields: ViewDescriptor['fields'] = [
  {
    name: 'invoice_id',
    label: 'Invoice',
    type: 'relation',
    required: true,
    relation: { entity: 'invoice', kind: 'many2one', labelField: 'number' },
  },
  {
    name: 'variant_id',
    label: 'Product variant',
    type: 'relation',
    required: true,
    relation: { entity: 'product_variant', kind: 'many2one', labelField: 'name' },
  },
  { name: 'quantity', label: 'Quantity', type: 'number', required: true },
  // The line's unit: empty takes the product's on save (Go's
  // resolveLineUnit), which also prints it in the table's Unit column.
  {
    name: 'uom_id',
    label: 'Unit of measure',
    type: 'relation',
    relation: { entity: 'product_uoms', kind: 'many2one', labelField: 'name' },
  },
  { name: 'unit_price', label: 'Unit price (excl. tax)', type: 'number', widget: 'float', readOnly: true },
  linePriceListField,
  // The line's taxes (module.go's SaleLine.Total doc comment) — junction is
  // sale_line_tax, hand-mounted Create/Delete (handler.go) so tagging/
  // untagging recomputes total below.
  {
    name: 'taxes',
    label: 'Taxes',
    type: 'relation',
    // Before the line's first save, the tags edit tax_ids (below), sent with the create.
    widgetOptions: { unsavedField: 'tax_ids' },
    relation: { entity: 'sale_tax', kind: 'many2many', via: 'sale_line_tax', labelField: 'name' },
  },
  // A new line's chosen taxes ({id, name} records), filled with its variant's
  // by the preview (line_onchange.ts); Go links them at creation, ignores them after.
  { name: 'tax_ids', label: 'Taxes', type: 'text', invisible: true, default: null },
  // Which variant tax_ids was filled for (form-only).
  { name: 'tax_ids_variant', label: 'Taxes', type: 'text', invisible: true, store: false, default: null },
  { name: 'total', label: 'Total', type: 'number', widget: 'monetary', readOnly: true },
]

const saleLineFormView: ViewDescriptor = {
  entity: 'sale_line',
  viewType: 'form',
  fields: saleLineFields,
  permissions: ['sale_line:sale_line:read'],
}

export const saleLineRoutes: FrontRoute[] = [
  { path: '/sale/lines/:id', descriptor: saleLineFormView, permission: 'sale_line:sale_line:read' },
]
