import { linePriceListField } from './price_list_views'
import { type FrontRoute, type ViewDescriptor } from '@eerp/core-front'

// quote_line — mirrors sale_line (sale_line_views.ts), scoped to a Quote.

/** One quote_line row — mirrors SaleLine, scoped to a Quote. */
export interface QuoteLine {
  id: string
  quote_id: string
  variant_id: string
  variant_name?: string
  quantity: number
  unit?: string
  unit_price?: number
  /** Server-computed, like SaleLine's — from the line's `taxes` (quote_line_tax). */
  subtotal?: number
  total?: number
}

// quote_line's own descriptor — needed for the quote form's one2many
// create-wizard, same reasoning as sale_line_views.ts's own descriptor.
const quoteLineFields: ViewDescriptor['fields'] = [
  {
    name: 'quote_id',
    label: 'Quote',
    type: 'relation',
    required: true,
    relation: { entity: 'quote', kind: 'many2one', labelField: 'number' },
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
  // The line's taxes: they start as its variant's (variant_tax.go); quote_line_tax
  // Create/Delete are hand-mounted so (un)tagging recomputes total below.
  {
    name: 'taxes',
    label: 'Taxes',
    type: 'relation',
    // Before the line's first save, the tags edit tax_ids (below), sent with the create.
    widgetOptions: { unsavedField: 'tax_ids' },
    relation: { entity: 'sale_tax', kind: 'many2many', via: 'quote_line_tax', labelField: 'name' },
  },
  // A new line's chosen taxes ({id, name} records), filled with its variant's
  // by the preview (line_onchange.ts); Go links them at creation, ignores them after.
  { name: 'tax_ids', label: 'Taxes', type: 'text', invisible: true, default: null },
  // Which variant tax_ids was filled for (form-only).
  { name: 'tax_ids_variant', label: 'Taxes', type: 'text', invisible: true, store: false, default: null },
  { name: 'total', label: 'Total', type: 'number', widget: 'monetary', readOnly: true },
]

const quoteLineFormView: ViewDescriptor = {
  entity: 'quote_line',
  viewType: 'form',
  fields: quoteLineFields,
  permissions: ['quote_line:quote_line:read'],
}

export const quoteLineRoutes: FrontRoute[] = [
  { path: '/sale/quote/lines/:id', descriptor: quoteLineFormView, permission: 'quote_line:quote_line:read' },
]
