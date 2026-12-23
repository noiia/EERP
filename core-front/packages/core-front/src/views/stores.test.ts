import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ViewDescriptor } from './descriptor'
import {
  createDashboardStore,
  createEntityStore,
  createFormStore,
  createTreeStore,
  type EntityActions,
} from './stores'
import { behaviorRegistry, registerFieldFunction, registerOnChange } from './behaviors'
import { useSessionStore } from './session-store'
import { useUiStore } from './ui-store'

interface Contact {
  id: string
  name: string
  parent_id?: string | null
}

const descriptor: ViewDescriptor<Contact> = {
  entity: 'crm',
  viewType: 'form',
  fields: [{ name: 'name', label: 'Name', type: 'text' }],
}

describe('createEntityStore', () => {
  it('seeds records from server initialData and tracks selection', () => {
    const store = createEntityStore(descriptor, [{ id: '1', name: 'A' }])
    expect(store.getState().records).toEqual([{ id: '1', name: 'A' }])
    store.getState().setSelected({ id: '1', name: 'A' })
    expect(store.getState().selected).toEqual({ id: '1', name: 'A' })
  })
})

describe('createFormStore', () => {
  function actions(): EntityActions<Contact> {
    return {
      create: vi.fn(async (body) => ({ id: 'new', name: '', ...body }) as Contact),
      update: vi.fn(async (id, body) => ({ id, name: '', ...body }) as Contact),
    }
  }

  it('routes to create when the draft has no id, then clears dirty', async () => {
    const a = actions()
    const store = createFormStore(descriptor, a, {})
    store.getState().setField('name', 'Ada')
    expect(store.getState().dirty).toBe(true)

    const saved = await store.getState().commit()
    expect(a.create).toHaveBeenCalledWith({ name: 'Ada' })
    expect(a.update).not.toHaveBeenCalled()
    expect(saved).toEqual({ id: 'new', name: 'Ada' })
    expect(store.getState().dirty).toBe(false)
  })

  it('routes to update when the draft has an id', async () => {
    const a = actions()
    const store = createFormStore(descriptor, a, {})
    store.getState().edit({ id: '7', name: 'Grace' })
    store.getState().setField('name', 'Grace H.')

    await store.getState().commit()
    expect(a.update).toHaveBeenCalledWith('7', { id: '7', name: 'Grace H.' })
    expect(a.create).not.toHaveBeenCalled()
    expect(store.getState().dirty).toBe(false)
  })

  it('captures a thrown ApiError instead of clearing dirty', async () => {
    const a: EntityActions<Contact> = {
      create: vi.fn(async () => {
        throw new Error('boom')
      }),
      update: vi.fn(),
    }
    const store = createFormStore(descriptor, a, {})
    store.getState().setField('name', 'X')

    const result = await store.getState().commit()
    expect(result).toBeNull()
    expect(store.getState().error?.code).toBe('INTERNAL_ERROR')
    expect(store.getState().dirty).toBe(true)
  })

  it('blocks commit on a missing required field — client-side, before the action ever runs', async () => {
    const requiredDescriptor: ViewDescriptor<Contact> = {
      ...descriptor,
      fields: [{ name: 'name', label: 'Name', type: 'text', required: true }],
    }
    const a = actions()
    const store = createFormStore(requiredDescriptor, a, {})
    // Dirty via an unrelated field-less path: force dirty without setting name.
    store.setState({ dirty: true })

    const result = await store.getState().commit()
    expect(result).toBeNull()
    expect(a.create).not.toHaveBeenCalled()
    expect(store.getState().error?.code).toBe('VALIDATION_ERROR')
    expect(store.getState().error?.message).toContain('name')
  })

  it('a states.required condition blocks exactly like static required once it holds', async () => {
    const conditionalDescriptor: ViewDescriptor<Contact & { status?: string; comment?: string }> = {
      entity: 'crm',
      viewType: 'form',
      fields: [
        { name: 'name', label: 'Name', type: 'text' },
        { name: 'status', label: 'Status', type: 'text' },
        {
          name: 'comment',
          label: 'Comment',
          type: 'text',
          states: { required: { field: 'status', op: 'eq', value: 'lost' } },
        },
      ],
    }
    const create = vi.fn(async (body) => ({ id: 'new', name: '', ...body }))
    const store = createFormStore(conditionalDescriptor, { create, update: vi.fn() } as never, {})

    store.getState().setField('name', 'Ada')
    store.getState().setField('status', 'lost')
    const blocked = await store.getState().commit()
    expect(blocked).toBeNull()
    expect(create).not.toHaveBeenCalled()

    store.getState().setField('comment', 'lost to a competitor')
    const saved = await store.getState().commit()
    expect(saved).not.toBeNull()
    expect(create).toHaveBeenCalled()
  })

  it('required is satisfied — commit proceeds and the action runs', async () => {
    const requiredDescriptor: ViewDescriptor<Contact> = {
      ...descriptor,
      fields: [{ name: 'name', label: 'Name', type: 'text', required: true }],
    }
    const a = actions()
    const store = createFormStore(requiredDescriptor, a, {})
    store.getState().setField('name', 'Ada')

    const result = await store.getState().commit()
    expect(result).not.toBeNull()
    expect(a.create).toHaveBeenCalledWith({ name: 'Ada' })
  })
})

describe('createTreeStore', () => {
  const tree: ViewDescriptor<Contact> = { ...descriptor, viewType: 'tree' }
  const data: Contact[] = [
    { id: 'root', name: 'Root', parent_id: null },
    { id: 'a', name: 'A', parent_id: 'root' },
    { id: 'b', name: 'B', parent_id: 'root' },
  ]

  it('computes roots and children and toggles expansion', () => {
    const store = createTreeStore(tree, data)
    expect(store.getState().roots().map((r) => r.id)).toEqual(['root'])
    expect(store.getState().children('root').map((r) => r.id)).toEqual(['a', 'b'])

    store.getState().toggle('root')
    expect(store.getState().expanded.has('root')).toBe(true)
    store.getState().toggle('root')
    expect(store.getState().expanded.has('root')).toBe(false)
  })
})

describe('createDashboardStore', () => {
  it('refreshes widgets through the Server Action', async () => {
    const refresh = vi.fn(async () => [{ id: 'w1', title: 'Sales' }])
    const store = createDashboardStore({ ...descriptor, viewType: 'dashboard' }, refresh)
    await store.getState().refresh()
    expect(store.getState().widgets).toEqual([{ id: 'w1', title: 'Sales' }])
  })
})

describe('persisted stores', () => {
  beforeEach(() => {
    localStorage.clear()
    useSessionStore.setState({ identity: null })
    useUiStore.setState({ theme: 'light', sidebarOpen: true, lastRoute: null })
  })

  it('persists the session mirror to localStorage on write', () => {
    const identity = { userId: 'u1', tenantId: 't1', roles: ['admin'], permissions: ['*:*:read'] }
    useSessionStore.getState().setIdentity(identity)

    const persisted = JSON.parse(localStorage.getItem('eerp-session') ?? '{}')
    expect(persisted.state.identity).toEqual(identity)
  })

  it('rehydrates the session mirror from localStorage on load', async () => {
    // Simulate a fresh tab: storage already holds an identity before the store reads it.
    const identity = { userId: 'u2', tenantId: 't1', roles: [], permissions: ['crm:*:read'] }
    localStorage.setItem('eerp-session', JSON.stringify({ state: { identity }, version: 0 }))

    await useSessionStore.persist.rehydrate()
    expect(useSessionStore.getState().identity).toEqual(identity)
  })

  it('round-trips UI prefs through localStorage', () => {
    useUiStore.getState().setTheme('dark')
    useUiStore.getState().setLastRoute('/crm/contacts')

    const persisted = JSON.parse(localStorage.getItem('eerp-ui') ?? '{}')
    expect(persisted.state.theme).toBe('dark')
    expect(persisted.state.lastRoute).toBe('/crm/contacts')
  })
})

// ── form store × behavior layer (compute / on_change / store:false) ───────────

describe('createFormStore behaviors', () => {
  interface Line {
    id: string
    qty?: number
    price?: number
    subtotal?: number
    country?: string
    vat_rate?: number
  }

  const behaviorDescriptor: ViewDescriptor<Line> = {
    entity: 'lines',
    viewType: 'form',
    fields: [
      { name: 'qty', label: 'Qty', type: 'number' },
      { name: 'price', label: 'Price', type: 'number' },
      // Computed AND display-only: recomputes from qty/price, never persisted.
      { name: 'subtotal', label: 'Subtotal', type: 'number', compute: 'lines.subtotal', store: false },
      { name: 'country', label: 'Country', type: 'text' },
      { name: 'vat_rate', label: 'VAT', type: 'number' },
    ],
  }

  function lineActions() {
    const update = vi.fn(async (id: string, body: Partial<Line>) => ({ id, ...body }) as Line)
    const create = vi.fn(async (body: Partial<Line>) => ({ id: 'new', ...body }) as Line)
    return { actions: { create, update } as EntityActions<Line>, create, update }
  }

  beforeEach(() => {
    behaviorRegistry.clear()
    registerFieldFunction({
      entity: 'lines',
      name: 'lines.subtotal',
      depends: ['qty', 'price', 'vat_rate'],
      handler: (d) =>
        (((d.qty as number) ?? 0) * ((d.price as number) ?? 0)) *
        (1 + ((d.vat_rate as number) ?? 0)),
    })
    registerOnChange({
      entity: 'lines',
      name: 'lines.countryDefaults',
      onChange: ['country'],
      handler: (d) => ({ vat_rate: d.country === 'FR' ? 0.2 : 0 }),
    })
  })

  it('seeds computed values from initial data without marking the form dirty', () => {
    const { actions } = lineActions()
    const store = createFormStore(behaviorDescriptor, actions, { id: '1', qty: 2, price: 10 })
    expect(store.getState().draft.subtotal).toBe(20)
    expect(store.getState().dirty).toBe(false)
  })

  it('recomputes dependent fields on setField', () => {
    const { actions } = lineActions()
    const store = createFormStore(behaviorDescriptor, actions, { id: '1', qty: 2, price: 10 })
    store.getState().setField('price', 25)
    expect(store.getState().draft.subtotal).toBe(50)
    expect(store.getState().dirty).toBe(true)
  })

  it('an on_change patch cascades into the compute in the same edit', () => {
    const { actions } = lineActions()
    const store = createFormStore(behaviorDescriptor, actions, { id: '1', qty: 1, price: 100 })
    store.getState().setField('country', 'FR')
    expect(store.getState().draft.vat_rate).toBe(0.2)
    expect(store.getState().draft.subtotal).toBe(120)
  })

  describe('async on_change', () => {
    function deferred<V>() {
      let resolve!: (v: V) => void
      const promise = new Promise<V>((r) => (resolve = r))
      return { promise, resolve }
    }

    it('applies the patch once it resolves, cascading into computes', async () => {
      behaviorRegistry.clear()
      registerFieldFunction({
        entity: 'lines', name: 'lines.subtotal', depends: ['qty', 'price', 'vat_rate'],
        handler: (d) => ((d.qty as number) ?? 0) * ((d.price as number) ?? 0),
      })
      registerOnChange({
        entity: 'lines', name: 'lines.priceOf', onChange: ['country'],
        handler: async (d) => ({ price: d.country === 'FR' ? 7 : 3 }),
      })
      const { actions } = lineActions()
      const store = createFormStore(behaviorDescriptor, actions, { id: '1', qty: 2 })
      store.getState().setField('country', 'FR')
      await vi.waitFor(() => expect(store.getState().draft.price).toBe(7))
      expect(store.getState().draft.subtotal).toBe(14)
    })

    it.each([
      [{ id: '1' }, '1'],
      [{}, 'new'],
    ])('ctx.action asks the server for the record (%o -> %s)', async (seed, id) => {
      behaviorRegistry.clear()
      registerFieldFunction({ entity: 'lines', name: 'lines.subtotal', depends: [], handler: () => 0 })
      registerOnChange({
        entity: 'lines', name: 'lines.priceOf', onChange: ['country'],
        handler: async (d, ctx) => (d.country ? { price: (await ctx.action!('onchange', { country: d.country })).price as number } : undefined),
      })
      const call = vi.fn(async () => ({ price: 9 }))
      const store = createFormStore(behaviorDescriptor, lineActions().actions, seed, call)
      store.getState().setField('country', 'FR')
      await vi.waitFor(() => expect(store.getState().draft.price).toBe(9))
      expect(call).toHaveBeenCalledWith(id, 'onchange', { country: 'FR' })
    })

    it('ctx.action is absent when the host gave none', () => {
      behaviorRegistry.clear()
      registerFieldFunction({ entity: 'lines', name: 'lines.subtotal', depends: [], handler: () => 0 })
      const seen = vi.fn()
      registerOnChange({ entity: 'lines', name: 'lines.priceOf', onChange: ['country'], handler: (_d, ctx) => void seen(ctx.action) })
      createFormStore(behaviorDescriptor, lineActions().actions, { id: '1' }).getState().setField('country', 'FR')
      expect(seen).toHaveBeenCalledWith(undefined)
    })

    it('drops a stale run when a newer one started', async () => {
      behaviorRegistry.clear()
      registerFieldFunction({ entity: 'lines', name: 'lines.subtotal', depends: [], handler: () => 0 })
      const first = deferred<{ price: number }>()
      const second = deferred<{ price: number }>()
      const queue = [first.promise, second.promise]
      registerOnChange({
        entity: 'lines', name: 'lines.priceOf', onChange: ['country'],
        handler: () => queue.shift()!,
      })
      const { actions } = lineActions()
      const store = createFormStore(behaviorDescriptor, actions, { id: '1' })
      store.getState().setField('country', 'FR')
      store.getState().setField('country', 'DE')
      second.resolve({ price: 2 })
      await vi.waitFor(() => expect(store.getState().draft.price).toBe(2))
      first.resolve({ price: 1 })
      await first.promise
      await Promise.resolve()
      expect(store.getState().draft.price).toBe(2)
    })

    it('drops a run whose draft was reloaded, and commit waits for runs in flight', async () => {
      behaviorRegistry.clear()
      registerFieldFunction({ entity: 'lines', name: 'lines.subtotal', depends: [], handler: () => 0 })
      const run = deferred<{ price: number }>()
      registerOnChange({
        entity: 'lines', name: 'lines.priceOf', onChange: ['country'], handler: () => run.promise,
      })
      const { actions, update } = lineActions()
      const store = createFormStore(behaviorDescriptor, actions, { id: '1', price: 1 })
      store.getState().setField('country', 'FR')
      const saving = store.getState().commit()
      run.resolve({ price: 9 })
      await saving
      expect(update.mock.calls[0][1].price).toBe(9)

      const late = deferred<{ price: number }>()
      behaviorRegistry.clear()
      registerFieldFunction({ entity: 'lines', name: 'lines.subtotal', depends: [], handler: () => 0 })
      registerOnChange({
        entity: 'lines', name: 'lines.priceOf', onChange: ['country'], handler: () => late.promise,
      })
      const other = createFormStore(behaviorDescriptor, actions, { id: '2', price: 1 })
      other.getState().setField('country', 'FR')
      other.getState().edit({ id: '3', price: 5 })
      late.resolve({ price: 9 })
      await late.promise
      await Promise.resolve()
      expect(other.getState().draft.price).toBe(5)
    })

    it('surfaces a failed run as the form error', async () => {
      behaviorRegistry.clear()
      registerFieldFunction({ entity: 'lines', name: 'lines.subtotal', depends: [], handler: () => 0 })
      registerOnChange({
        entity: 'lines', name: 'lines.priceOf', onChange: ['country'],
        handler: () => Promise.reject(new Error('boom')),
      })
      const { actions } = lineActions()
      const store = createFormStore(behaviorDescriptor, actions, { id: '1' })
      store.getState().setField('country', 'FR')
      await vi.waitFor(() => expect(store.getState().error).not.toBeNull())
    })
  })

  it('strips store:false fields from the commit payload and re-seeds them after', async () => {
    const { actions, update } = lineActions()
    const store = createFormStore(behaviorDescriptor, actions, { id: '1', qty: 2, price: 10 })
    store.getState().setField('price', 30)
    await store.getState().commit()

    const payload = update.mock.calls[0][1]
    expect(payload).not.toHaveProperty('subtotal')
    expect(payload.price).toBe(30)
    // The server response has no subtotal column; the reconcile recomputes it.
    expect(store.getState().draft.subtotal).toBe(60)
    expect(store.getState().dirty).toBe(false)
  })

  it('fails store creation on an unregistered compute name', () => {
    behaviorRegistry.clear()
    const { actions } = lineActions()
    expect(() => createFormStore(behaviorDescriptor, actions, { id: '1' })).toThrowError(
      /lines\.subtotal" is not registered/,
    )
  })

  it('seeds a NEW record with field defaults — zero values, declared, and function — clean', () => {
    registerFieldFunction({
      entity: 'lines',
      name: 'lines.defaultQty',
      depends: [],
      handler: () => 3,
    })
    const withDefaults: ViewDescriptor<Line> = {
      ...behaviorDescriptor,
      fields: [
        { name: 'qty', label: 'Qty', type: 'number', default: 'lines.defaultQty' },
        { name: 'price', label: 'Price', type: 'number' },
        { name: 'subtotal', label: 'Subtotal', type: 'number', compute: 'lines.subtotal', store: false },
        { name: 'country', label: 'Country', type: 'text', default: 'FR' },
        { name: 'vat_rate', label: 'VAT', type: 'number' },
      ],
    }
    const { actions } = lineActions()
    const store = createFormStore(withDefaults, actions, {})
    const { draft, dirty } = store.getState()
    expect(draft.qty).toBe(3) // function default
    expect(draft.price).toBe(0) // number zero default
    expect(draft.country).toBe('FR') // declared literal default
    expect(draft.subtotal).toBe(0) // defaults fed the seed compute pass
    expect(dirty).toBe(false)
  })

  it('defaults never clobber loaded record values', () => {
    const { actions } = lineActions()
    const store = createFormStore(behaviorDescriptor, actions, { id: '1', qty: 2, price: 10 })
    expect(store.getState().draft.qty).toBe(2)
    expect(store.getState().draft.country).toBe('') // absent column still defaults
  })

  it('regression: an on_change-suggested value the user overrides survives commit reconcile', async () => {
    // The exact reported bug: crm.scoreFromStatus suggests `score` from
    // `status`, but stars are editable — the user may set a DIFFERENT value.
    // The post-commit reconcile re-seeds the draft from what Go returned; if
    // that re-seed fired on_change again, the suggestion would silently
    // stomp the value that was just saved.
    registerOnChange({
      entity: 'lines',
      name: 'lines.scoreFromCountry',
      onChange: ['country'],
      handler: (d) => ({ vat_rate: d.country === 'FR' ? 0.2 : 0.5 }),
    })
    const update = vi.fn(async (id: string, body: Partial<Line>) => ({ id, ...body }) as Line)
    const create = vi.fn(async (body: Partial<Line>) => ({ id: 'new', ...body }) as Line)
    const actions: EntityActions<Line> = { create, update }

    const store = createFormStore(behaviorDescriptor, actions, { id: '1', country: 'FR', vat_rate: 0.2 })
    // The user picks a value the suggestion would NOT have chosen.
    store.getState().setField('vat_rate', 0.99)
    expect(store.getState().draft.vat_rate).toBe(0.99)

    await store.getState().commit()
    // Go echoes back exactly what was sent (country unchanged) — the reconcile
    // must not re-run the country->vat_rate suggestion and overwrite 0.99.
    expect(store.getState().draft.vat_rate).toBe(0.99)
  })

  it('a genuinely NEW record (no id) DOES get the on_change suggestion at seed', () => {
    registerOnChange({
      entity: 'lines',
      name: 'lines.vatFromCountry',
      onChange: ['country'],
      handler: (d) => ({ vat_rate: d.country === 'FR' ? 0.2 : 0 }),
    })
    const withCountryDefault: ViewDescriptor<Line> = {
      ...behaviorDescriptor,
      fields: behaviorDescriptor.fields.map((f) =>
        f.name === 'country' ? { ...f, default: 'FR' } : f,
      ),
    }
    const { actions } = lineActions()
    const store = createFormStore(withCountryDefault, actions, {})
    expect(store.getState().draft.country).toBe('FR')
    expect(store.getState().draft.vat_rate).toBe(0.2)
    expect(store.getState().dirty).toBe(false)
  })
})
