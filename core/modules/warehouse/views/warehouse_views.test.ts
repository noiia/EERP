import { describe, expect, it } from 'vitest'
import { evaluateCondition, FORM_HEADER_ID } from '@eerp/core-front'
import mod from './warehouse_views'

describe('warehouse FrontModule', () => {
  it('registers the expected routes', () => {
    expect(mod.name).toBe('warehouse')
    expect(mod.routes.map((r) => r.path)).toEqual([
      '/warehouse',
      '/warehouse/products/list',
      '/warehouse/products/:id',
      '/warehouse/variants/list',
      '/warehouse/variants/:id',
      '/warehouse/uoms/list',
      '/warehouse/uoms/:id',
      '/warehouse/stock',
      '/warehouse/locations',
      '/warehouse/locations/:id',
      '/warehouse/moves',
      '/warehouse/moves/:id',
      '/warehouse/move_lines/:id',
    ])
  })

  it('the app landing page is a single dashboard route', () => {
    const dashboard = mod.routes.find((r) => r.path === '/warehouse')!
    expect(dashboard.descriptor.viewType).toBe('dashboard')
  })

  it('the product form has a required Type selection and a Companies many2many over product_company', () => {
    const form = mod.routes.find((r) => r.path === '/warehouse/products/:id')!
    const type = form.descriptor.fields.find((f) => f.name === 'type')
    expect(type).toMatchObject({ type: 'selection', required: true, default: 'stocked' })
    expect(type?.selection?.options).toEqual(['stocked', 'consumable', 'service'])
    const companies = form.descriptor.fields.find((f) => f.name === 'companies')
    expect(companies?.relation).toMatchObject({ entity: 'company', kind: 'many2many', via: 'product_company' })
  })

  it('product routes target the product entity', () => {
    const productRoutes = mod.routes.filter((r) => r.path.startsWith('/warehouse/products'))
    for (const route of productRoutes) {
      expect(route.descriptor.entity).toBe('product')
    }
  })

  it('variant routes target the product_variant entity, product_id required', () => {
    const variantRoutes = mod.routes.filter((r) => r.path.startsWith('/warehouse/variants'))
    for (const route of variantRoutes) {
      expect(route.descriptor.entity).toBe('product_variant')
    }
    const formRoute = mod.routes.find((r) => r.path === '/warehouse/variants/:id')!
    const productField = formRoute.descriptor.fields.find((f) => f.name === 'product_id')
    expect(productField?.required).toBe(true)
  })

  it('six tree (list) views exist, over distinct entities — one dashboard tile each', () => {
    // The dashboard itself names no tiles: apps/shell/app/[...module]/resolve.ts's
    // dashboardListViews rolls up every 'tree' viewType route this module owns
    // (ModuleRegistry.listViews) into one card each — so this precondition is
    // what actually produces the Product / Product Variant / Unit tiles.
    const treeRoutes = mod.routes.filter((r) => r.descriptor.viewType === 'tree')
    expect(treeRoutes.map((r) => r.path)).toEqual([
      '/warehouse/products/list',
      '/warehouse/variants/list',
      '/warehouse/uoms/list',
      '/warehouse/stock',
      '/warehouse/locations',
      '/warehouse/moves',
    ])
    expect(treeRoutes.map((r) => r.descriptor.entity)).toEqual([
      'product', 'product_variant', 'product_uoms', 'stock_quant', 'stock_location', 'stock_move',
    ])
  })

  it('move locations show and are required only for the types that use them', () => {
    const form = mod.routes.find((r) => r.path === '/warehouse/moves/:id')!
    const field = (n: string) => form.descriptor.fields.find((f) => f.name === n)!
    const shows = (n: string, t: string) => evaluateCondition(field(n).states!.visible!, { move_type: t })
    expect(['reception', 'delivery', 'discard', 'restocking'].map((t) => shows('source_location_id', t))).toEqual([false, true, true, true])
    expect(['reception', 'delivery', 'discard', 'restocking'].map((t) => shows('destination_location_id', t))).toEqual([true, false, false, true])
    expect(field('source_location_id').states!.required).toEqual(field('source_location_id').states!.visible)
  })

  it('location kind is read-only and defaults to warehouse (markets come from the POS)', () => {
    const form = mod.routes.find((r) => r.path === '/warehouse/locations/:id')!
    const kind = form.descriptor.fields.find((f) => f.name === 'kind')!
    expect(kind.readOnly).toBe(true)
    expect(kind.default).toBe('warehouse')
  })

  it('uom routes target the product_uoms entity, name and type required', () => {
    const uomRoutes = mod.routes.filter((r) => r.path.startsWith('/warehouse/uoms'))
    for (const route of uomRoutes) {
      expect(route.descriptor.entity).toBe('product_uoms')
    }
    const formRoute = mod.routes.find((r) => r.path === '/warehouse/uoms/:id')!
    expect(formRoute.descriptor.fields.find((f) => f.name === 'name')?.required).toBe(true)
    const symbolField = formRoute.descriptor.fields.find((f) => f.name === 'symbol')
    expect(symbolField).toMatchObject({ type: 'text', required: true })
    const typeField = formRoute.descriptor.fields.find((f) => f.name === 'type')
    expect(typeField?.required).toBe(true)
    expect(typeField?.selection?.options).toEqual(['piece', 'length', 'weight', 'volume', 'surface', 'custom'])
  })
})

describe('warehouse — product form', () => {
  const form = () => mod.routes.find((r) => r.path === '/warehouse/products/:id')!.descriptor

  it('has no unit and no single tax rate (taxes are sale\'s Taxes field)', () => {
    const names = form().fields.map((f) => f.name)
    expect(names).not.toContain('unit')
    expect(names).not.toContain('tax_rate')
  })

  it('shows the picture on top, beside the name', () => {
    const header = form().layout?.find((n) => n.kind !== 'field' && n.id === FORM_HEADER_ID)
    expect(header && header.kind !== 'field' ? header.children : []).toEqual([
      { kind: 'field', name: 'picture' },
      { kind: 'field', name: 'name', variant: 'title' },
    ])
  })

  it('makes the reference read-only while the warehouse setting auto_reference is on', () => {
    expect(form().formContext).toBe('/settings/warehouse')
    const reference = form().fields.find((f) => f.name === 'reference')!
    expect(reference.required).toBeUndefined()
    expect(reference.states?.readOnly).toEqual({ field: 'context.auto_reference', op: 'eq', value: true })
    expect(evaluateCondition(reference.states!.readOnly!, { 'context.auto_reference': true })).toBe(true)
    expect(evaluateCondition(reference.states!.readOnly!, { 'context.auto_reference': false })).toBe(false)
  })
})

describe('warehouse — stock screens', () => {
  const route = (p: string) => mod.routes.find((r) => r.path === p)!.descriptor
  const field = (p: string, n: string) => route(p).fields.find((f) => f.name === n)!
  type Node = { kind: string; title?: string; children?: Node[]; name?: string }
  const pages = (p: string) => {
    const nb = (route(p).layout as Node[]).find((n) => n.kind === 'notebook')!
    return nb.children!.map((c) => ({ title: c.title, fields: c.children!.map((x) => x.name) }))
  }

  it('the move form has Validate/Cancel buttons visible while planned, and a status bar', () => {
    const d = route('/warehouse/moves/:id')
    expect(d.statusBar).toEqual({ field: 'status' })
    expect(d.headerButtons).toEqual([
      expect.objectContaining({ name: 'warehouse.validateMove', states: { visible: { field: 'status', op: 'eq', value: 'planned' } } }),
      expect.objectContaining({ name: 'warehouse.cancelMove', states: { visible: { field: 'status', op: 'eq', value: 'planned' } } }),
    ])
  })

  it('lines come first in a Lines page, then Delivery details', () => {
    const lines = field('/warehouse/moves/:id', 'lines')
    expect(lines.relation).toMatchObject({ entity: 'stock_move_line', kind: 'one2many', inverseField: 'move_id', formPath: '/warehouse/move_lines/:id' })
    expect((lines.widgetOptions as { columns: { key: string }[] }).columns.map((c) => c.key)).toEqual([
      'product_id', 'variant_id', 'asked_qty', 'done_qty', 'packages', 'uom_id',
    ])
    const p = pages('/warehouse/moves/:id')
    expect(p.map((x) => x.title)).toEqual(['Lines', 'Delivery details'])
    expect(p[0].fields).toEqual(['lines'])
    expect(p[1].fields).toEqual([
      'address', 'carrier', 'tracking_number', 'weight', 'weight_uom_id', 'shipping_date', 'incoterm', 'delivery_note',
    ])
  })

  it('delivery fields: address composite, weight unit filter, incoterm codes', () => {
    const f = (n: string) => field('/warehouse/moves/:id', n)
    expect(f('address').type).toBe('address')
    expect(f('weight_uom_id').relation).toMatchObject({ entity: 'product_uoms', kind: 'many2one', filter: { type: 'weight' } })
    expect(f('incoterm').selection?.options).toEqual(['EXW', 'FCA', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP', 'FAS', 'FOB', 'CFR', 'CIF'])
    expect(f('move_type').selection?.options).toEqual(['reception', 'delivery', 'discard', 'restocking'])
    expect(f('status').selection?.options).toEqual(['planned', 'done', 'cancelled'])
  })

  it('partner is a contact many2one copying its address into the move', () => {
    const partner = field('/warehouse/moves/:id', 'partner_id')
    expect(partner.relation).toMatchObject({ entity: 'contact', kind: 'many2one' })
    expect(partner.widgetOptions).toEqual({
      fillFields: {
        address_number: 'address_number', address_complement: 'address_complement', address_street: 'address_street',
        address_zip_code: 'address_zip_code', address_city: 'address_city', address_state: 'address_state', address_country: 'address_country',
      },
    })
  })

  it('origin_ref is an editable Original document while planned', () => {
    const f = field('/warehouse/moves/:id', 'origin_ref')
    expect(f).toMatchObject({ label: 'Original document', type: 'text' })
    expect(f.readOnly).toBeUndefined()
    expect(evaluateCondition(f.states!.readOnly!, { status: 'planned' })).toBe(false)
    expect(evaluateCondition(f.states!.readOnly!, { status: 'done' })).toBe(true)
  })

  it('the movements list has a kanban by status', () => {
    expect(route('/warehouse/moves').viewModeDefaults).toEqual({ kanbanStatusField: 'status' })
  })

  it('stock list opens on the graph-capable list', () => {
    expect(route('/warehouse/stock').viewModeDefaults).toEqual({ enableGraphs: true })
  })

  it('the product form has a read-only Stock page with quants and costs', () => {
    expect(pages('/warehouse/products/:id').map((x) => x.title)).toEqual(['Stock'])
    const quants = field('/warehouse/products/:id', 'stock_quants')
    expect(quants).toMatchObject({ readOnly: true, relation: { entity: 'stock_quant', kind: 'one2many', inverseField: 'product_id' } })
    expect((quants.widgetOptions as { columns: { key: string }[] }).columns.map((c) => c.key)).toEqual([
      'location_id', 'variant_id', 'quantity', 'value', 'negative',
    ])
    const costs = field('/warehouse/products/:id', 'stock_costs')
    expect(costs).toMatchObject({ readOnly: true, relation: { entity: 'stock_cost', kind: 'one2many', inverseField: 'product_id' } })
    expect((costs.widgetOptions as { columns: { key: string }[] }).columns.map((c) => c.key)).toEqual(['variant_id', 'average_cost'])
  })
})
