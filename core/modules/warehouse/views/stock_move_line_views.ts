import { type FrontRoute, type ViewDescriptor } from '@eerp/core-front'

// stock_move_line — one product of a move. Reached from the move form's Lines
// page; read-only once its move is done or cancelled (Go refuses the write).

const lineFields: ViewDescriptor['fields'] = [
  { name: 'move_id', label: 'Movement', type: 'relation', required: true, relation: { entity: 'stock_move', kind: 'many2one', labelField: 'reference' } },
  { name: 'product_id', label: 'Product', type: 'relation', required: true, relation: { entity: 'product', kind: 'many2one', labelField: 'name' } },
  { name: 'variant_id', label: 'Variant', type: 'relation', relation: { entity: 'product_variant', kind: 'many2one', labelField: 'name' } },
  { name: 'asked_qty', label: 'Asked quantity', type: 'number', widget: 'float', required: true },
  { name: 'done_qty', label: 'Done quantity', type: 'number', widget: 'float' },
  { name: 'packages', label: 'Packages', type: 'number' },
  { name: 'uom_id', label: 'Unit of measure', type: 'relation', relation: { entity: 'product_uoms', kind: 'many2one', labelField: 'name' } },
  { name: 'unit_cost', label: 'Unit cost', type: 'number', widget: 'float' },
]

export const moveLineRoutes: FrontRoute[] = [
  {
    path: '/warehouse/move_lines/:id',
    descriptor: {
      entity: 'stock_move_line',
      viewType: 'form',
      fields: lineFields,
      permissions: ['stock_move_line:stock_move_line:read'],
    },
    permission: 'stock_move_line:stock_move_line:read',
  },
]
