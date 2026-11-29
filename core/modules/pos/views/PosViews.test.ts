import { headerButtonRegistry } from '@eerp/core-front'
import { describe, expect, it, vi } from 'vitest'
import posModule, { productTillOperations, sessionHeaderButtons } from './PosViews'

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

  it('offers Close session on an open session only', () => {
    expect(byPath('/pos/sessions/:id').descriptor.headerButtons).toEqual(sessionHeaderButtons)
    expect(sessionHeaderButtons).toEqual([expect.objectContaining({ name: 'pos.closeSession', variant: 'secondary', permission: 'pos_session:pos_session:write', states: { visible: { field: 'closed_at', op: 'unset' } } })])
    expect(sessionHeaderButtons[0]!.confirm).toMatch(/blocked/)
  })

  it('Close session runs the server close action', async () => {
    const runAction = vi.fn(async () => ({ record: { id: 's1' } }))
    await headerButtonRegistry.get('pos.closeSession')!.handler({ entity: 'pos_session', recordId: 's1', draft: {}, setFieldAndCommit: vi.fn(), runAction } as never)
    expect(runAction).toHaveBeenCalledWith('close', {})
  })

  it('shows a device\'s sync refusal and a ticket\'s late flag', () => {
    expect(byPath('/pos/devices/:id').descriptor.fields.map((f) => f.name)).toEqual(expect.arrayContaining(['blocked_number', 'blocked_reason', 'blocked_at']))
    expect(byPath('/pos/tickets/:id').descriptor.fields.map((f) => f.name)).toContain('late')
  })

  it('extends the product form with the till flag', () => {
    expect(posModule.extends![0]!.path).toBe('/warehouse/products/:id')
    expect(productTillOperations[0]).toMatchObject({ op: 'addField', field: { name: 'pos_hidden' } })
  })
})
