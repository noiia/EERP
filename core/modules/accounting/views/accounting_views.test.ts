import { describe, expect, it, vi } from 'vitest'
import {
  FORM_NOTEBOOK_ID,
  ModuleRegistry,
  behaviorRegistry,
  fieldLabel,
  headerButtonRegistry,
  headerMenuRegistry,
  normalizeLayout,
  type HeaderButtonContext,
} from '@eerp/core-front'
import accounting from './accounting_views'
import warehouse from '../../warehouse/views/warehouse_views'
import { buildPaymentBody } from './move_views'

// The module's contribution is descriptors + route wiring; assert it stays correct.
describe('accounting FrontModule', () => {
  it('is named "accounting", dashboard first, and keeps the wave 3 print report', () => {
    expect(accounting.name).toBe('accounting')
    expect(accounting.routes[0].path).toBe('/accounting')
    expect(accounting.reports?.map((r) => r.name)).toEqual(['accounting.invoice'])
  })

  it('exposes invoices, bills, lines, payments and taxes routes in order', () => {
    expect(accounting.routes.map((r) => r.path)).toEqual([
      '/accounting',
      '/accounting/invoices/list',
      '/accounting/invoices/:id',
      '/accounting/bills/list',
      '/accounting/bills/:id',
      '/accounting/lines/:id',
      '/accounting/payments',
      '/accounting/payments/:id',
      '/accounting/taxes',
      '/accounting/taxes/:id',
    ])
  })

  it('scopes the Invoices list to out_* moves and Bills to in_* moves', () => {
    const invoices = accounting.routes.find((r) => r.path === '/accounting/invoices/list')!
    const bills = accounting.routes.find((r) => r.path === '/accounting/bills/list')!
    expect(invoices.descriptor.listFilter?.in).toEqual({ move_type: ['out_invoice', 'out_refund'] })
    expect(bills.descriptor.listFilter?.in).toEqual({ move_type: ['in_invoice', 'in_refund'] })
    expect(invoices.descriptor.viewType).toBe('tree')
    expect(bills.descriptor.viewType).toBe('tree')
    expect(invoices.descriptor.entity).toBe('account_move')
    expect(bills.descriptor.entity).toBe('account_move')
  })

  it('guards every move route with account_move:account_move:read and gates Create on write', () => {
    for (const path of [
      '/accounting',
      '/accounting/invoices/list',
      '/accounting/bills/list',
      '/accounting/invoices/:id',
      '/accounting/bills/:id',
    ]) {
      expect(accounting.routes.find((r) => r.path === path)!.permission, path).toBe(
        'account_move:account_move:read',
      )
    }
    expect(accounting.routes.find((r) => r.path === '/accounting/invoices/list')!.descriptor.createPermission).toBe(
      'account_move:account_move:write',
    )
    expect(accounting.routes.find((r) => r.path === '/accounting/bills/list')!.descriptor.createPermission).toBe(
      'account_move:account_move:write',
    )
    expect(accounting.routes.find((r) => r.path === '/accounting/invoices/list')!.descriptor.formPath).toBe(
      '/accounting/invoices/:id',
    )
    expect(accounting.routes.find((r) => r.path === '/accounting/bills/list')!.descriptor.formPath).toBe(
      '/accounting/bills/:id',
    )
  })

  it('defaults a new Invoice to out_invoice and a new Bill to in_invoice', () => {
    const invoices = accounting.routes.find((r) => r.path === '/accounting/invoices/:id')!
    const bills = accounting.routes.find((r) => r.path === '/accounting/bills/:id')!
    expect(invoices.descriptor.fields.find((f) => f.name === 'move_type')).toMatchObject({
      default: 'out_invoice',
    })
    expect(bills.descriptor.fields.find((f) => f.name === 'move_type')).toMatchObject({
      default: 'in_invoice',
    })
    // The two entry points are distinct forms over the same entity.
    expect(invoices.descriptor.entity).toBe('account_move')
    expect(bills.descriptor.entity).toBe('account_move')
  })

  it('labels the partner by move_type (Customer for out_*, Vendor for in_*), on both forms', () => {
    for (const path of ['/accounting/invoices/:id', '/accounting/bills/:id']) {
      const form = accounting.routes.find((r) => r.path === path)!
      const partner = form.descriptor.fields.find((f) => f.name === 'partner_id')!
      expect(partner).toMatchObject({
        label: 'Partner',
        labelBy: {
          field: 'move_type',
          values: { out_invoice: 'Customer', out_refund: 'Customer', in_invoice: 'Vendor', in_refund: 'Vendor' },
        },
        type: 'relation',
        required: true,
        relation: { entity: 'contact', kind: 'many2one', labelField: 'name' },
      })
      // One shared declaration: the label follows the live draft, not the entry point.
      expect(fieldLabel(partner, { move_type: 'out_invoice' })).toBe('Customer')
      expect(fieldLabel(partner, { move_type: 'out_refund' })).toBe('Customer')
      expect(fieldLabel(partner, { move_type: 'in_invoice' })).toBe('Vendor')
      expect(fieldLabel(partner, { move_type: 'in_refund' })).toBe('Vendor')
      expect(fieldLabel(partner, {})).toBe('Partner')
    }
  })

  it('shows vendor_reference only on in_* moves and keeps the server-owned fields read-only', () => {
    const form = accounting.routes.find((r) => r.path === '/accounting/invoices/:id')!
    expect(form.descriptor.fields.find((f) => f.name === 'vendor_reference')?.states?.visible).toEqual({
      field: 'move_type',
      op: 'in',
      value: ['in_invoice', 'in_refund'],
    })
    for (const name of ['number', 'state', 'payment_state', 'amount_untaxed', 'amount_tax', 'amount_total']) {
      expect(form.descriptor.fields.find((f) => f.name === name)?.readOnly, name).toBe(true)
    }
    expect(form.descriptor.statusBar).toEqual({ field: 'state' })
    expect(form.descriptor.fields.find((f) => f.name === 'state')?.selection?.options).toEqual([
      'draft',
      'posted',
      'cancelled',
    ])
    expect(form.descriptor.fields.find((f) => f.name === 'payment_state')?.selection?.options).toEqual([
      'not_paid',
      'partial',
      'paid',
    ])
  })

  it('declares the move lines and payments one2many pages on the form', () => {
    const form = accounting.routes.find((r) => r.path === '/accounting/invoices/:id')!
    expect(form.descriptor.fields.find((f) => f.name === 'move_lines')?.relation).toEqual({
      entity: 'account_move_line',
      kind: 'one2many',
      inverseField: 'move_id',
      labelField: 'name',
    })
    expect(form.descriptor.fields.find((f) => f.name === 'payments')?.relation).toEqual({
      entity: 'account_payment',
      kind: 'one2many',
      inverseField: 'move_id',
      labelField: 'reference',
    })
    expect(form.descriptor.fields.find((f) => f.name === 'payments')?.widgetOptions?.deletable).toBe(true)
  })

  it('puts the lines on their own first "Lines" notebook page (registry-level)', () => {
    const registry = new ModuleRegistry()
    registry.register(warehouse) // accounting extends the warehouse product form
    registry.register(accounting, { depends: ['warehouse'] })
    for (const path of ['/accounting/invoices/:id', '/accounting/bills/:id']) {
      const nodes = normalizeLayout(registry.buildRegistry().get(path)!.descriptor)
      const notebook = nodes.find((n) => n.kind !== 'field' && n.id === FORM_NOTEBOOK_ID)!
      expect(notebook.kind).not.toBe('field')
      if (notebook.kind !== 'field') {
        expect(notebook.children.map((p) => (p.kind !== 'field' ? p.title : null))).toEqual(['Lines', 'Settings'])
        const lines = notebook.children[0]
        expect(lines.kind !== 'field' ? lines.children : null).toEqual([{ kind: 'field', name: 'move_lines' }])
      }
    }
  })

  it('wires a Print > Invoice action over accounting.invoice', () => {
    const form = accounting.routes.find((r) => r.path === '/accounting/invoices/:id')!
    expect(form.descriptor.actions).toEqual([
      { kind: 'submenu', label: 'Print', children: [{ kind: 'action', label: 'Invoice', action: 'accounting.printMove' }] },
    ])
  })

  it('registers Customers / Vendors header menus and Taxes under Configuration', () => {
    const customers = headerMenuRegistry.forModule('accounting').find((m) => m.name === 'customers')
    expect(customers?.entries).toContainEqual({
      kind: 'line',
      label: 'Invoices',
      path: '/accounting/invoices/list',
      permission: 'account_move:account_move:read',
    })
    const vendors = headerMenuRegistry.forModule('accounting').find((m) => m.name === 'vendors')
    expect(vendors?.entries).toContainEqual({
      kind: 'line',
      label: 'Bills',
      path: '/accounting/bills/list',
      permission: 'account_move:account_move:read',
    })
    const configuration = headerMenuRegistry.forModule('accounting').find((m) => m.name === 'configuration')
    expect(configuration?.entries).toContainEqual({
      kind: 'line',
      label: 'Taxes',
      path: '/accounting/taxes',
      permission: 'account_tax:account_tax:read',
    })
  })

  it('hides the move lists and taxes from the auto top-bar buttons (menu-driven)', () => {
    for (const path of ['/accounting/invoices/list', '/accounting/bills/list', '/accounting/taxes']) {
      expect(accounting.routes.find((r) => r.path === path)!.descriptor.hideFromTopBar, path).toBe(true)
    }
  })
})

describe('accounting — move header buttons (visibility)', () => {
  const form = () => accounting.routes.find((r) => r.path === '/accounting/invoices/:id')!.descriptor

  it('gates each button on state / move_type / payment_state', () => {
    expect(form().headerButtons).toEqual([
      {
        name: 'accounting.postMove',
        label: 'Post',
        states: { visible: { field: 'state', op: 'eq', value: 'draft' } },
      },
      {
        name: 'accounting.sendMove',
        label: 'Send by email',
        states: {
          visible: {
            all: [
              { field: 'state', op: 'eq', value: 'posted' },
              { field: 'move_type', op: 'in', value: ['out_invoice', 'out_refund'] },
            ],
          },
        },
      },
      {
        name: 'accounting.registerPayment',
        label: 'Register payment',
        states: {
          visible: {
            all: [
              { field: 'state', op: 'eq', value: 'posted' },
              { field: 'payment_state', op: 'ne', value: 'paid' },
            ],
          },
        },
      },
      {
        name: 'accounting.addCreditNote',
        label: 'Add credit note',
        states: {
          visible: {
            all: [
              { field: 'state', op: 'eq', value: 'posted' },
              { field: 'move_type', op: 'in', value: ['out_invoice', 'in_invoice'] },
            ],
          },
        },
      },
      {
        name: 'accounting.cancelMove',
        label: 'Cancel',
        variant: 'secondary',
        states: { visible: { field: 'state', op: 'in', value: ['draft', 'posted'] } },
      },
      {
        name: 'accounting.repriceMove',
        label: 'Update prices',
        variant: 'secondary',
        states: {
          visible: {
            all: [
              { field: 'state', op: 'eq', value: 'draft' },
              { field: 'move_type', op: 'in', value: ['out_invoice', 'out_refund'] },
            ],
          },
        },
      },
    ])
  })
})

describe('accounting — move header buttons (handlers)', () => {
  function context(overrides: Partial<HeaderButtonContext> = {}): HeaderButtonContext {
    return {
      entity: 'account_move',
      recordId: 'm1',
      draft: { state: 'draft', move_type: 'out_invoice', amount_residual: 120 },
      setFieldAndCommit: vi.fn(async (patch) => ({ id: 'm1', ...patch })),
      relationOps: null,
      runAction: vi.fn(async () => ({ record: { id: 'm1' } })),
      navigate: vi.fn(),
      ...overrides,
    }
  }

  it.each([
    ['accounting.postMove', 'post', ['account_move_line']],
    ['accounting.sendMove', 'send', undefined],
    ['accounting.cancelMove', 'cancel', undefined],
    ['accounting.repriceMove', 'reprice', ['account_move_line']],
  ] as const)('%s runs the server-side %s step', async (name, action, revalidate) => {
    const ctx = context()
    await headerButtonRegistry.get(name)!.handler(ctx)
    expect(ctx.runAction).toHaveBeenCalledWith(action, { revalidate })
  })

  it('accounting.addCreditNote reverses, then opens the created refund on the right list', async () => {
    const ctx = context({ runAction: vi.fn(async () => ({ id: 'm2', move_type: 'out_refund' })) })
    await headerButtonRegistry.get('accounting.addCreditNote')!.handler(ctx)
    expect(ctx.runAction).toHaveBeenCalledWith('reverse', { revalidate: ['account_move_line'] })
    expect(ctx.navigate).toHaveBeenCalledWith('/accounting/invoices/m2')
  })

  it('accounting.addCreditNote opens an in_refund under Bills', async () => {
    const ctx = context({ runAction: vi.fn(async () => ({ id: 'm3', move_type: 'in_refund' })) })
    await headerButtonRegistry.get('accounting.addCreditNote')!.handler(ctx)
    expect(ctx.navigate).toHaveBeenCalledWith('/accounting/bills/m3')
  })

  it('fails loudly where the host binds no record actions', async () => {
    const ctx = context({ runAction: undefined })
    await expect(headerButtonRegistry.get('accounting.postMove')!.handler(ctx)).rejects.toThrow()
  })
})

describe('accounting — Register payment', () => {
  it('builds a payment body defaulting amount to amount_residual and date to today', () => {
    const body = buildPaymentBody({ amount_residual: 42.5 }, 'm1')
    expect(body).toEqual({
      move_id: 'm1',
      date: new Date().toISOString().slice(0, 10),
      amount: 42.5,
      method: 'transfer',
      reference: '',
    })
  })

  it('lets explicit values override the defaults', () => {
    expect(
      buildPaymentBody({ amount_residual: 42.5 }, 'm1', { amount: 10, method: 'cash', reference: 'PO-1', date: '2026-12-01' }),
    ).toEqual({ move_id: 'm1', date: '2026-12-01', amount: 10, method: 'cash', reference: 'PO-1' })
  })

  it('opens the dialog defaulted to the residual / today / transfer, then POSTs the confirmed values', async () => {
    const create = vi.fn(async () => ({ id: 'p1' }))
    const promptForm = vi.fn(async (config: { initial?: Record<string, unknown> }) => ({
      date: '2026-12-01',
      amount: 75,
      method: 'cash',
      reference: 'PO-9',
    }))
    const ctx: HeaderButtonContext = {
      entity: 'account_move',
      recordId: 'm1',
      draft: { state: 'posted', move_type: 'out_invoice', amount_residual: 120 },
      setFieldAndCommit: vi.fn(),
      relationOps: { list: vi.fn(), get: vi.fn(), create, remove: vi.fn() },
      runAction: vi.fn(),
      navigate: vi.fn(),
      promptForm,
    }
    await headerButtonRegistry.get('accounting.registerPayment')!.handler(ctx)
    expect(promptForm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Register payment',
        initial: {
          date: new Date().toISOString().slice(0, 10),
          amount: 120,
          method: 'transfer',
          reference: '',
        },
        fields: expect.arrayContaining([
          expect.objectContaining({ name: 'amount', type: 'number' }),
          expect.objectContaining({ name: 'method', type: 'selection' }),
          expect.objectContaining({ name: 'reference', type: 'text' }),
        ]),
      }),
    )
    expect(create).toHaveBeenCalledWith('account_payment', {
      move_id: 'm1',
      date: '2026-12-01',
      amount: 75,
      method: 'cash',
      reference: 'PO-9',
    })
    expect(ctx.runAction).not.toHaveBeenCalled()
  })

  it('posts nothing when the dialog is cancelled', async () => {
    const create = vi.fn(async () => ({ id: 'p1' }))
    const ctx: HeaderButtonContext = {
      entity: 'account_move',
      recordId: 'm1',
      draft: { state: 'posted', move_type: 'out_invoice', amount_residual: 120 },
      setFieldAndCommit: vi.fn(),
      relationOps: { list: vi.fn(), get: vi.fn(), create, remove: vi.fn() },
      runAction: vi.fn(),
      promptForm: vi.fn(async () => null),
    }
    await headerButtonRegistry.get('accounting.registerPayment')!.handler(ctx)
    expect(create).not.toHaveBeenCalled()
  })

  it('fails loudly without a dialog primitive or relationOps', async () => {
    const base: HeaderButtonContext = {
      entity: 'account_move',
      recordId: 'm1',
      draft: { amount_residual: 120 },
      setFieldAndCommit: vi.fn(),
      relationOps: { list: vi.fn(), get: vi.fn(), create: vi.fn(), remove: vi.fn() },
      runAction: vi.fn(),
      promptForm: vi.fn(async () => ({ amount: 1 })),
    }
    await expect(
      headerButtonRegistry.get('accounting.registerPayment')!.handler({ ...base, promptForm: undefined }),
    ).rejects.toThrow(/dialog/)
    await expect(
      headerButtonRegistry.get('accounting.registerPayment')!.handler({ ...base, relationOps: null }),
    ).rejects.toThrow(/payment creation/)
  })
})

describe('accounting — move lines', () => {
  it('wires a form over account_move_line with variant, quantity and Taxes tags', () => {
    const lineForm = accounting.routes.find((r) => r.path === '/accounting/lines/:id')!
    expect(lineForm.descriptor.entity).toBe('account_move_line')
    expect(lineForm.descriptor.viewType).toBe('form')
    expect(lineForm.descriptor.fields.find((f) => f.name === 'move_id')).toMatchObject({
      type: 'relation',
      required: true,
      relation: { entity: 'account_move', kind: 'many2one', labelField: 'number' },
    })
    expect(lineForm.descriptor.fields.find((f) => f.name === 'variant_id')).toMatchObject({
      type: 'relation',
      required: true,
      relation: { entity: 'product_variant', kind: 'many2one', labelField: 'name' },
    })
    expect(lineForm.descriptor.fields.find((f) => f.name === 'quantity')).toMatchObject({
      type: 'number',
      required: true,
    })
    const taxes = lineForm.descriptor.fields.find((f) => f.name === 'taxes')
    expect(taxes?.type).toBe('relation')
    expect(taxes?.relation).toMatchObject({ entity: 'account_tax', kind: 'many2many', via: 'account_move_line_tax' })
    // Direction-filtered: the tags resolve tax_use from the draft and filter
    // account_tax by type_tax_use (out_* -> sale, in_* -> purchase).
    expect(taxes?.relation?.filterFields).toEqual({ type_tax_use: 'tax_use' })
    expect(lineForm.descriptor.fields.find((f) => f.name === 'tax_use')).toMatchObject({
      type: 'selection',
      selection: { options: ['sale', 'purchase'] },
      invisible: true,
      store: false,
      compute: 'accounting.lineTaxUse',
    })
    expect(lineForm.descriptor.fields.find((f) => f.name === 'move_type')).toMatchObject({
      invisible: true,
      store: false,
    })
    // The move form presets its move_type into a new line's draft.
    const moveForm = accounting.routes.find((r) => r.path === '/accounting/invoices/:id')!
    expect(moveForm.descriptor.fields.find((f) => f.name === 'move_lines')?.widgetOptions?.presetFromDraft).toEqual([
      'move_type',
    ])
    expect(taxes?.widgetOptions?.unsavedField).toBe('tax_ids')
    // Standalone editing (/accounting/lines/:id, no move-form preset): the
    // tags fetch the parent move via move_id and map its move_type to
    // tax_use, so an out_* line offers only sale taxes and an in_* line
    // only purchase ones there too.
    expect(taxes?.widgetOptions?.scopeFromParent).toEqual({
      fkField: 'move_id',
      entity: 'account_move',
      field: 'move_type',
      targetField: 'tax_use',
      values: {
        out_invoice: 'sale',
        out_refund: 'sale',
        in_invoice: 'purchase',
        in_refund: 'purchase',
      },
    })
    expect(lineForm.descriptor.fields.find((f) => f.name === 'tax_ids')?.invisible).toBe(true)
    for (const name of ['subtotal', 'total', 'unit_price']) {
      expect(lineForm.descriptor.fields.find((f) => f.name === name)?.readOnly, name).toBe(true)
    }
  })

  it('derives tax_use from the preset move_type (out_* -> sale, in_* -> purchase)', () => {
    const fn = behaviorRegistry.fieldFunction('accounting.lineTaxUse')!
    expect(fn.depends).toEqual(['move_type'])
    expect(fn.handler({ move_type: 'out_invoice' })).toBe('sale')
    expect(fn.handler({ move_type: 'out_refund' })).toBe('sale')
    expect(fn.handler({ move_type: 'in_invoice' })).toBe('purchase')
    expect(fn.handler({ move_type: 'in_refund' })).toBe('purchase')
    expect(fn.handler({})).toBeNull()
  })
})

describe('accounting — payments', () => {
  it('lists payments read-only over account_payment with the move form', () => {
    const list = accounting.routes.find((r) => r.path === '/accounting/payments')!
    expect(list.descriptor.entity).toBe('account_payment')
    expect(list.descriptor.viewType).toBe('tree')
    expect(list.descriptor.formPath).toBe('/accounting/payments/:id')
    expect(list.descriptor.createPermission).toBeUndefined()
    expect(list.permission).toBe('account_payment:account_payment:read')
    for (const name of ['move_id', 'date', 'amount', 'method', 'reference']) {
      expect(list.descriptor.fields.find((f) => f.name === name), name).toBeDefined()
    }
    const form = accounting.routes.find((r) => r.path === '/accounting/payments/:id')!
    for (const f of form.descriptor.fields) {
      expect(f.readOnly, f.name).toBe(true)
    }
  })
})

describe('accounting — taxes', () => {
  it('ports the sale tax form with type_tax_use, ordered by rank', () => {
    const list = accounting.routes.find((r) => r.path === '/accounting/taxes')!
    expect(list.descriptor.entity).toBe('account_tax')
    expect(list.descriptor.listFilter).toEqual({ order: 'rank' })
    expect(list.descriptor.inlineEditFields).toEqual(['rank'])
    expect(list.descriptor.hideFromTopBar).toBe(true)
    const form = accounting.routes.find((r) => r.path === '/accounting/taxes/:id')!
    expect(form.descriptor.fields.find((f) => f.name === 'type_tax_use')).toMatchObject({
      type: 'selection',
      selection: { options: ['sale', 'purchase'] },
    })
    expect(form.descriptor.fields.find((f) => f.name === 'rate')?.states?.visible).toEqual({
      field: 'kind',
      op: 'eq',
      value: 'percentage',
    })
    expect(form.descriptor.fields.find((f) => f.name === 'amount')?.states?.visible).toEqual({
      field: 'kind',
      op: 'eq',
      value: 'fixed',
    })
  })
})

describe('accounting — product tax fields (extends the warehouse product form)', () => {
  it('adds Customer taxes and Vendor taxes over the accounting product tax tables, next to the price', () => {
    const registry = new ModuleRegistry().register(warehouse).register(accounting, { depends: ['warehouse'] })
    const form = registry.buildRegistry().get('/warehouse/products/:id')!.descriptor
    expect(form.fields.find((f) => f.name === 'customer_taxes')).toMatchObject({
      label: 'Customer taxes',
      relation: {
        entity: 'account_tax',
        kind: 'many2many',
        via: 'account_product_tax',
        viaFields: { own: 'product_id', related: 'tax_id' },
        labelField: 'name',
        filter: { type_tax_use: 'sale' },
      },
    })
    expect(form.fields.find((f) => f.name === 'vendor_taxes')).toMatchObject({
      label: 'Vendor taxes',
      relation: {
        entity: 'account_tax',
        kind: 'many2many',
        via: 'account_product_supplier_tax',
        viaFields: { own: 'product_id', related: 'tax_id' },
        labelField: 'name',
        filter: { type_tax_use: 'purchase' },
      },
    })
    const body = normalizeLayout(form).find((n) => n.kind !== 'field' && n.id === '__form_columns')
    const names = body && body.kind !== 'field' ? body.children.map((c) => (c.kind === 'field' ? c.name : c.kind)) : []
    expect(names).toEqual(['reference', 'unit_price', 'customer_taxes', 'vendor_taxes', 'type', 'uom_id', 'companies'])
  })
})

describe('accounting — variant tax fields (extends the warehouse variant form)', () => {
  it('adds Extra taxes over variant_tax, right after the price override', () => {
    const registry = new ModuleRegistry().register(warehouse).register(accounting, { depends: ['warehouse'] })
    const form = registry.buildRegistry().get('/warehouse/variants/:id')!.descriptor
    expect(form.fields.find((f) => f.name === 'extra_taxes')).toMatchObject({
      label: 'Extra taxes',
      type: 'relation',
      relation: {
        entity: 'account_tax',
        kind: 'many2many',
        via: 'variant_tax',
        viaFields: { own: 'variant_id', related: 'sale_tax_id' },
        labelField: 'name',
      },
    })
    const body = normalizeLayout(form).find((n) => n.kind !== 'field' && n.id === '__form_columns')
    const names = body && body.kind !== 'field' ? body.children.map((c) => (c.kind === 'field' ? c.name : c.kind)) : []
    // `name` is promoted to the form header by normalizeLayout, so the
    // columns hold only the remaining fields.
    expect(names).toEqual(['product_id', 'unit_price', 'extra_taxes'])
    expect(names.indexOf('extra_taxes')).toBe(names.indexOf('unit_price') + 1)
  })
})
