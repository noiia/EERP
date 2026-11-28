import { describe, expect, it } from 'vitest'
import posModule, { productTillOperations } from './PosViews'

const byPath = (p: string) => posModule.routes.find((r) => r.path === p)!

describe('pos views', () => {
  it('starts with the launcher dashboard', () => {
    expect(posModule.name).toBe('pos')
    expect(posModule.routes[0]!.path).toBe('/pos')
  })

  it('has a tree and form for every entity', () => {
    for (const base of ['markets', 'sessions', 'tickets', 'events', 'devices', 'closures']) {
      expect(byPath(`/pos/${base}`).descriptor.viewType).toBe('tree')
      expect(byPath(`/pos/${base}/:id`).descriptor.viewType).toBe('form')
    }
  })

  it('lets only markets be created', () => {
    const creatable = posModule.routes.filter((r) => r.descriptor.createPermission).map((r) => r.descriptor.entity)
    expect(creatable).toEqual(['pos_market'])
  })

  it('makes every immutable entity field read-only', () => {
    for (const base of ['sessions', 'tickets', 'events', 'devices', 'closures', 'ticket_lines', 'ticket_payments']) {
      const d = byPath(`/pos/${base}/:id`).descriptor
      expect(d.fields.length).toBeGreaterThan(0)
      expect(d.fields.every((f) => f.readOnly)).toBe(true)
    }
  })

  it('marks every immutable entity view readOnly, and markets not', () => {
    for (const r of posModule.routes.filter((r) => r.descriptor.entity !== 'pos_market' && r.path !== '/pos')) expect(r.descriptor.readOnly).toBe(true)
    expect(byPath('/pos/markets/:id').descriptor.readOnly).toBeUndefined()
  })

  it('shows the ticket lines and payments on its form', () => {
    const names = byPath('/pos/tickets/:id').descriptor.fields.map((f) => f.name)
    expect(names).toEqual(expect.arrayContaining(['lines', 'payments']))
  })

  it('extends the product form with the till flag', () => {
    expect(posModule.extends![0]!.path).toBe('/warehouse/products/:id')
    expect(productTillOperations[0]).toMatchObject({ op: 'addField', field: { name: 'pos_hidden' } })
  })
})
