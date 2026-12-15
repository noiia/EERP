import { type FrontRoute, type ViewDescriptor } from '@eerp/core-front'

// stock_quant — on-hand quantity per location, product and variant. Written
// only by validated movements (Go answers 405 on any other write), so the list
// is read-only; its Graph mode shows the stock_quant preset (presets.go).

const quantFields: ViewDescriptor['fields'] = [
  { name: 'location_id', label: 'Location', type: 'relation', relation: { entity: 'stock_location', kind: 'many2one', labelField: 'name' } },
  { name: 'product_id', label: 'Product', type: 'relation', relation: { entity: 'product', kind: 'many2one', labelField: 'name' } },
  { name: 'variant_id', label: 'Variant', type: 'relation', relation: { entity: 'product_variant', kind: 'many2one', labelField: 'name' } },
  { name: 'quantity', label: 'Quantity', type: 'number', widget: 'float' },
  { name: 'value', label: 'Value', type: 'number', widget: 'float' },
  { name: 'negative', label: 'Negative', type: 'boolean' },
]

export const quantRoutes: FrontRoute[] = [
  {
    path: '/warehouse/stock',
    descriptor: {
      entity: 'stock_quant',
      viewType: 'tree',
      navLabel: 'Stock',
      fields: quantFields,
      viewModeDefaults: { enableGraphs: true },
      permissions: ['stock_quant:stock_quant:read'],
    },
    permission: 'stock_quant:stock_quant:read',
  },
]
