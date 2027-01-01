import { describe, expect, it, vi } from 'vitest'
import {
  FORM_COLUMNS_ID,
  FORM_NOTEBOOK_ID,
  ModuleRegistry,
  headerButtonRegistry,
  headerMenuRegistry,
  normalizeLayout,
  DEFAULT_REPORT_NAME,
  reportCompanyFallbackFields,
  reportImageSources,
  reportTableRelations,
  type HeaderButtonContext,
} from '@eerp/core-front'
import sale from './sale_views'
import warehouse from '../../warehouse/views/warehouse_views'

// The module's contribution is descriptors + route wiring; assert it stays correct.
describe('sale FrontModule', () => {
  it('is named "sale" and exposes only the quote and price list routes (invoices live in accounting)', () => {
    expect(sale.name).toBe('sale')
    expect(sale.routes.map((r) => r.path)).toEqual([
      '/sale',
      '/sale/quote/list',
      '/sale/quote/:id',
      '/sale/quote/lines/:id',
      '/sale/price_lists',
      '/sale/price_lists/:id',
      '/sale/price_lists/items/:id',
    ])
    expect(sale.routes.some((r) => ['invoice', 'sale_line', 'sale_tax'].includes(r.descriptor.entity))).toBe(false)
  })

  it('links its Invoices menu entry to the accounting invoices list', () => {
    const invoices = headerMenuRegistry.forModule('sale').find((m) => m.name === 'invoices')
    expect(invoices?.entries).toContainEqual({
      kind: 'line',
      label: 'Invoices',
      path: '/accounting/invoices/list',
      permission: 'account_move:account_move:read',
    })
  })

  it('wires a dashboard, a tree list, and a form, all over the quote entity', () => {
    const dashboard = sale.routes.find((r) => r.path === '/sale')!
    const list = sale.routes.find((r) => r.path === '/sale/quote/list')!
    const form = sale.routes.find((r) => r.path === '/sale/quote/:id')!
    expect(dashboard.descriptor.viewType).toBe('dashboard')
    expect(list.descriptor.viewType).toBe('tree')
    expect(form.descriptor.viewType).toBe('form')
    expect([dashboard, list, form].every((r) => r.descriptor.entity === 'quote')).toBe(true)
  })

  it('makes list rows open the quote form', () => {
    const list = sale.routes.find((r) => r.path === '/sale/quote/list')
    expect(list?.descriptor.formPath).toBe('/sale/quote/:id')
  })

  it('gates the Create button on the write permission — list only, never the dashboard', () => {
    const list = sale.routes.find((r) => r.path === '/sale/quote/list')
    expect(list?.descriptor.createPermission).toBe('quote:quote:write')

    const dashboard = sale.routes.find((r) => r.path === '/sale')
    expect(dashboard?.descriptor.createPermission).toBeUndefined()
  })

  it('guards quote routes with quote:quote:read and the quote_line route with quote_line:quote_line:read', () => {
    for (const path of ['/sale', '/sale/quote/list', '/sale/quote/:id']) {
      expect(sale.routes.find((r) => r.path === path)?.permission).toBe('quote:quote:read')
    }
    expect(sale.routes.find((r) => r.path === '/sale/quote/lines/:id')?.permission).toBe(
      'quote_line:quote_line:read',
    )
  })

  it('exposes the scalar fields on every view and the relation/detail fields on the form only', () => {
    expect(sale.routes.find((r) => r.path === '/sale')!.descriptor.fields.map((f) => f.name)).toEqual([
      'number',
      'customer_name',
      'status',
      'issue_date',
      'due_date',
      'total',
    ])
    const formFieldNames = sale.routes.find((r) => r.path === '/sale/quote/:id')!.descriptor.fields.map((f) => f.name)
    expect(formFieldNames).toContain('customer_id')
    expect(formFieldNames).toContain('logo')
    expect(formFieldNames).toContain('quote_lines')
    expect(formFieldNames).toContain('payment_terms')
    expect(formFieldNames).toContain('legal_notice')
  })

  it('quote: customer_id is the required, primary Customer many2one, auto-filling the customer_name/email snapshot on pick', () => {
      const path = '/sale/quote/:id'
      const fields = sale.routes.find((r) => r.path === path)!.descriptor.fields
      const customerId = fields.find((f) => f.name === 'customer_id')
      expect(customerId).toMatchObject({
        label: 'Customer',
        type: 'relation',
        required: true,
        relation: { entity: 'contact', kind: 'many2one', labelField: 'name' },
      })
      expect(customerId?.widgetOptions).toEqual({
        fillFields: { name: 'customer_name', email: 'customer_email' },
      })
      // The bill-to snapshot itself is relabeled so it reads as distinct
      // from customer_id's own "Customer" — still required (a customer with
      // no linked contact still needs SOME printed name).
      const customerName = fields.find((f) => f.name === 'customer_name')
      expect(customerName).toMatchObject({ label: 'Customer name', type: 'text', required: true })
  })

  it('quote form: no subject; customer name/email and status declared but hidden', () => {
    const fields = sale.routes.find((r) => r.path === '/sale/quote/:id')!.descriptor.fields
    expect(fields.find((f) => f.name === 'subject')).toBeUndefined()
    for (const name of ['customer_name', 'customer_email', 'status']) {
      expect(fields.find((f) => f.name === name)?.invisible, name).toBe(true)
    }
    // The list keeps showing them.
    const list = sale.routes.find((r) => r.path === '/sale/quote/list')!.descriptor.fields
    expect(list.find((f) => f.name === 'customer_name')?.invisible).toBeUndefined()
    expect(list.find((f) => f.name === 'status')?.invisible).toBeUndefined()
  })

  it('total stays read-only where it is still shown (dashboard/list)', () => {
    const total = sale.routes.find((r) => r.path === '/sale')!.descriptor.fields.find((f) => f.name === 'total')
    expect(total?.readOnly).toBe(true)
  })

  it('no bare subtotal/discount/net_subtotal/tax_amount/currency fields on the form — the totals recap replaces them', () => {
    const fields = sale.routes.find((r) => r.path === '/sale/quote/:id')!.descriptor.fields
    for (const name of ['subtotal', 'discount', 'net_subtotal', 'tax_amount', 'currency']) {
      expect(fields.find((f) => f.name === name), `${name} should not be a field`).toBeUndefined()
    }
  })

  it('the quote_totals recap computes from quote_lines, store: false', () => {
    const fields = sale.routes.find((r) => r.path === '/sale/quote/:id')!.descriptor.fields
    const totals = fields.find((f) => f.name === 'quote_totals')
    expect(totals?.type).toBe('totals')
    expect(totals?.store).toBe(false)
    expect(totals?.relation).toEqual({ entity: 'quote_line', kind: 'one2many', inverseField: 'quote_id' })
  })

  it('ships one printable report, over the quote entity (invoices print via accounting.invoice)', () => {
    expect(sale.reports).toHaveLength(1)
    expect(sale.reports?.[0].name).toBe('sale.quote')
    expect(sale.reports?.[0].entity).toBe('quote')
  })

  it('prints the line items as a relation-backed table node', () => {
    const layout = sale.reports?.[0].layout ?? []
    const table = layout.find((n) => n.kind === 'table')
    expect(table?.kind === 'table' ? table.source : null).toBe('lines')
    expect(table?.kind === 'table' ? table.columns.map((c) => c.name) : []).toEqual([
      'variant_name',
      'quantity',
      'unit_price',
      'subtotal',
      'total',
    ])
  })

  it('the quote line table shows the unit and the Taxes tags — never raw ids', () => {
    const field = (path: string, name: string) =>
      sale.routes.find((r) => r.path === path)!.descriptor.fields.find((f) => f.name === name)!
    const quoteLines = field('/sale/quote/:id', 'quote_lines').widgetOptions!
    expect(quoteLines.relatedRelationField).toBe('taxes')
    expect((quoteLines.columns as unknown as { key: string }[]).map((c) => c.key)).toEqual([
      'quantity',
      'unit',
      'unit_price',
      'subtotal',
      'taxes',
      'total',
    ])
  })

  it('the quote line picks its unit of measure', () => {
    const path = '/sale/quote/lines/:id'
    const route = sale.routes.find((r) => r.path === path)
    expect(route, `no route ${path}`).toBeDefined()
    expect(route!.descriptor.fields.find((f) => f.name === 'uom_id')?.relation).toMatchObject({
      entity: 'product_uoms',
      kind: 'many2one',
    })
  })

  it('resolves the printed line items from quote_line, scoped by quote_id', () => {
    expect(reportTableRelations(sale.reports![0])).toEqual([
      { source: 'lines', entity: 'quote_line', inverseField: 'quote_id' },
    ])
  })

  it('prints no issuer block of its own: the letterhead header shows the company', () => {
    expect(reportCompanyFallbackFields(sale.reports![0])).toEqual([])
  })

})

// The Quote tile is the FIRST dashboard tile: resolve.ts's dashboardListViews
// rolls a module's tree ('list') routes into tiles in registration order —
// see warehouse_views.ts's identical doc comment — so this asserts the
// registration order itself, the actual mechanism, not just the route list.
describe('sale — quote registers ahead of the price lists (dashboard tile ordering)', () => {
  it('quote/list is the first tree route, price_lists the second', () => {
    const treeRoutes = sale.routes.filter((r) => r.descriptor.viewType === 'tree')
    expect(treeRoutes.map((r) => r.path)).toEqual(['/sale/quote/list', '/sale/price_lists'])
  })

  it('wires a tree list and a form over the quote entity, plus the quote_line form', () => {
    const list = sale.routes.find((r) => r.path === '/sale/quote/list')!
    const form = sale.routes.find((r) => r.path === '/sale/quote/:id')!
    const lineForm = sale.routes.find((r) => r.path === '/sale/quote/lines/:id')!
    expect(list.descriptor.viewType).toBe('tree')
    expect(form.descriptor.viewType).toBe('form')
    expect(list.descriptor.entity).toBe('quote')
    expect(form.descriptor.entity).toBe('quote')
    expect(lineForm.descriptor.entity).toBe('quote_line')
    expect(list.descriptor.formPath).toBe('/sale/quote/:id')
    expect(list.descriptor.createPermission).toBe('quote:quote:write')
  })

  it('exposes quote_lines as a real one2many relation over quote_line, scoped by quote_id', () => {
    const linesField = sale.routes
      .find((r) => r.path === '/sale/quote/:id')!
      .descriptor.fields.find((f) => f.name === 'quote_lines')
    expect(linesField?.type).toBe('relation')
    expect(linesField?.relation).toEqual({
      entity: 'quote_line',
      kind: 'one2many',
      inverseField: 'quote_id',
      labelField: 'variant_name',
    })
  })
})

// Self-extension targeting quote's own form route.
describe('sale — self-extended "Quote lines" notebook page (registry-level)', () => {
  function register(): ModuleRegistry {
    const registry = new ModuleRegistry()
    registry.register(warehouse)
    registry.register(sale, { depends: ['warehouse'] })
    return registry
  }

  it('"Quote lines" is the FIRST tab, ahead of the synthesized "Settings" page', () => {
    const registry = register()
    const resolved = registry.buildRegistry().get('/sale/quote/:id')!
    const nodes = normalizeLayout(resolved.descriptor)
    const notebook = nodes.find((n) => n.kind !== 'field' && n.id === FORM_NOTEBOOK_ID)
    expect(notebook && notebook.kind !== 'field' ? notebook.children.map((p) => p.kind !== 'field' && p.title) : []).toEqual([
      'Quote lines',
      'Settings',
    ])
  })

  it('stacks the billing address alone on the left, Customer / Payment method / Recipients on the right', () => {
    const nodes = normalizeLayout(register().buildRegistry().get('/sale/quote/:id')!.descriptor)
    const ids = nodes.map((n) => (n.kind === 'field' ? n.name : n.id))
    expect(ids.indexOf('quote_parties')).toBe(ids.indexOf(FORM_COLUMNS_ID) + 1)
    const names = (id: string): string[] => {
      const find = (list: typeof nodes): (typeof nodes)[number] | undefined => {
        for (const n of list) {
          if (n.kind === 'field') continue
          if (n.id === id) return n
          const hit = find(n.children)
          if (hit) return hit
        }
        return undefined
      }
      const node = find(nodes)
      if (!node || node.kind === 'field') throw new Error(`no ${id}`)
      return node.children.map((c) => (c.kind === 'field' ? c.name : (c.id ?? '')))
    }
    expect(names('quote_parties')).toEqual(['quote_parties_left', 'quote_parties_right'])
    expect(names('quote_parties_left')).toEqual(['customer_address'])
    expect(names('quote_parties_right')).toEqual(['customer_id', 'payment_method', 'recipients'])
    // The dates (pricing ones included) stay in the main columns, alone.
    expect(names(FORM_COLUMNS_ID).filter((n) => !['customer_name', 'status', 'customer_email'].includes(n))).toEqual([
      'issue_date',
      'due_date',
      'delivery_date',
      'pricing_date',
    ])
  })

  it('/sale/quote/list is untouched — the extension targets only /sale/quote/:id', () => {
    const registry = register()
    expect(registry.buildRegistry().get('/sale/quote/list')?.descriptor.fields.map((f) => f.name)).not.toContain(
      'quote_lines',
    )
  })
})

describe('sale — quote workflow (header buttons)', () => {
  it('status options run draft -> confirmed -> sent -> accepted/declined, plus expired', () => {
    const status = sale.routes
      .find((r) => r.path === '/sale/quote/:id')!
      .descriptor.fields.find((f) => f.name === 'status')
    expect(status?.selection?.options).toEqual(['draft', 'confirmed', 'sent', 'accepted', 'declined', 'expired'])
  })

  it('declares Confirm/Send/Accept as primary buttons and Decline as secondary, each gated on status', () => {
    const headerButtons = sale.routes.find((r) => r.path === '/sale/quote/:id')!.descriptor.headerButtons
    expect(headerButtons).toEqual([
      {
        name: 'sale.confirmQuote',
        label: 'Confirm',
        states: { visible: { field: 'status', op: 'eq', value: 'draft' } },
      },
      {
        name: 'sale.sendQuote',
        label: 'Send',
        states: { visible: { field: 'status', op: 'eq', value: 'confirmed' } },
      },
      {
        name: 'sale.acceptQuote',
        label: 'Accept',
        states: { visible: { field: 'status', op: 'eq', value: 'sent' } },
      },
      {
        name: 'sale.declineQuote',
        label: 'Decline',
        variant: 'secondary',
        states: { visible: { field: 'status', op: 'eq', value: 'sent' } },
      },
      {
        name: 'sale.repriceQuote',
        label: 'Update prices',
        variant: 'secondary',
        states: { visible: { field: 'status', op: 'eq', value: 'draft' } },
      },
      {
        name: 'sale.recalculateQuote',
        label: 'Recalculate',
        variant: 'secondary',
        states: { visible: { field: 'status', op: 'in', value: ['confirmed', 'sent', 'accepted'] } },
      },
    ])
  })

  function context(overrides: Partial<HeaderButtonContext> = {}): HeaderButtonContext {
    return {
      entity: 'quote',
      recordId: 'q1',
      draft: { number: 'Q-2026-0001' },
      setFieldAndCommit: vi.fn(async (patch) => ({ id: 'q1', ...patch })),
      relationOps: null,
      runAction: vi.fn(async () => ({ record: { id: 'q1' } })),
      navigate: vi.fn(),
      ...overrides,
    }
  }

  it.each([
    ['sale.confirmQuote', 'confirm'],
    ['sale.sendQuote', 'send'],
  ])('%s runs the server-side %s step, nothing client-side', async (name, action) => {
    const ctx = context()
    await headerButtonRegistry.get(name)!.handler(ctx)
    expect(ctx.runAction).toHaveBeenCalledWith(action, { revalidate: undefined })
    expect(ctx.setFieldAndCommit).not.toHaveBeenCalled()
  })

  it('sale.declineQuote sets status to declined', async () => {
    const ctx = context()
    await headerButtonRegistry.get('sale.declineQuote')!.handler(ctx)
    expect(ctx.setFieldAndCommit).toHaveBeenCalledWith({ status: 'declined' })
  })

  it('sale.acceptQuote converts server-side, then opens the new accounting invoice', async () => {
    const ctx = context({ runAction: vi.fn(async () => ({ record: { id: 'q1' }, invoice_id: 'inv1' })) })
    await headerButtonRegistry.get('sale.acceptQuote')!.handler(ctx)
    expect(ctx.runAction).toHaveBeenCalledWith('accept', {
      revalidate: ['account_move', 'account_move_line', 'account_move_recipient'],
    })
    expect(ctx.navigate).toHaveBeenCalledWith('/accounting/invoices/inv1')
  })

  it.each([
    [true, 1],
    [false, 0],
  ])('sale.acceptQuote names the lines whose taxes changed first; confirmed %s -> %i accept', async (yes, accepts) => {
    const runAction = vi.fn(async (action: string) => (action === 'tax_check' ? { changed: ['Oak desk'] } : { invoice_id: 'inv1' }))
    const confirm = vi.fn(async () => yes)
    await headerButtonRegistry.get('sale.acceptQuote')!.handler(context({ runAction, confirm } as Partial<HeaderButtonContext>))
    expect(runAction).toHaveBeenCalledWith('tax_check', { revalidate: undefined })
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Oak desk'))
    expect(runAction.mock.calls.filter(([a]) => a === 'accept')).toHaveLength(accepts)
  })

  it('fails loudly where the host binds no record actions', async () => {
    const ctx = context({ runAction: undefined })
    await expect(headerButtonRegistry.get('sale.confirmQuote')!.handler(ctx)).rejects.toThrow()
  })
})

describe('sale — numbers and recipients', () => {
  const form = (path: string) => sale.routes.find((r) => r.path === path)!.descriptor

  it('the quote number is read-only (Go assigns it), never required', () => {
    const path = '/sale/quote/:id'
    expect(form(path).fields.find((f) => f.name === 'number')).toMatchObject({ readOnly: true })
    expect(form(path).fields.find((f) => f.name === 'number')?.required).toBeUndefined()
  })

  it('the quote form has no reference field', () => {
    expect(form('/sale/quote/:id').fields.some((f) => f.name === 'reference')).toBe(false)
  })

  it('the quote form has a Recipients many2many over quote_recipient', () => {
    const path = '/sale/quote/:id'
    const via = 'quote_recipient'
    const own = 'quote_id'
    expect(form(path).fields.find((f) => f.name === 'recipients')?.relation).toEqual({
      entity: 'contact',
      kind: 'many2many',
      via,
      viaFields: { own, related: 'contact_id' },
      labelField: 'name',
    })
  })
})

describe('sale — quote report', () => {
  const registry = () => new ModuleRegistry().register(warehouse).register(sale, { depends: ['warehouse'] })
  const report = (name: string) => registry().buildReportRegistry().get(name)!

  it.each(['sale.quote'])('%s extends the default report: letterhead header + footer', (name) => {
    expect(sale.reports?.find((r) => r.name === name)?.extends).toBe(DEFAULT_REPORT_NAME)
    expect(report(name).chrome).toEqual({ header: true, footer: true })
  })

  it.each(['sale.quote'])(
    '%s prints the Customer in the rent receipt\'s address block, no own logo or issuer block',
    (name) => {
      const layout = report(name).layout
      const customer = layout.find((n) => n.kind === 'section' && n.className === 'eerp-report-address')
      expect(customer && customer.kind === 'section' ? customer.children[0] : null).toEqual({
        kind: 'text',
        text: 'Customer:',
        className: 'eerp-report-label',
      })
      expect(reportImageSources(report(name))).toEqual([])
      expect(JSON.stringify(layout)).not.toContain('issuer_')
    },
  )

  it('the quote lists quote_line rows and "Valid until", and prints no reference', () => {
    expect(reportTableRelations(report('sale.quote'))).toEqual([{ source: 'lines', entity: 'quote_line', inverseField: 'quote_id' }])
    expect(JSON.stringify(report('sale.quote').layout)).toContain('Valid until:')
    expect(JSON.stringify(report('sale.quote').layout)).not.toContain('"reference"')
  })
})

describe('sale — price lists (#112)', () => {
  const route = (path: string) => sale.routes.find((r) => r.path === path)!
  const field = (path: string, name: string) => route(path).descriptor.fields.find((f) => f.name === name)

  it('guards the price list routes and keeps them out of the top bar', () => {
    for (const path of ['/sale/price_lists', '/sale/price_lists/:id']) {
      expect(route(path).permission).toBe('price_list:price_list:read')
    }
    expect(route('/sale/price_lists/items/:id').permission).toBe('price_list_item:price_list_item:read')
    expect(route('/sale/price_lists').descriptor.hideFromTopBar).toBe(true)
  })

  it('registers a Price lists line in the Configuration menu', () => {
    const configuration = headerMenuRegistry.forModule('sale').find((m) => m.name === 'configuration')
    expect(configuration?.entries).toContainEqual({
      kind: 'line',
      label: 'Price lists',
      path: '/sale/price_lists',
      permission: 'price_list:price_list:read',
    })
  })

  it('edits clients as contact tags and items as a one2many', () => {
    expect(field('/sale/price_lists/:id', 'clients')?.relation).toMatchObject({
      entity: 'contact',
      kind: 'many2many',
      via: 'price_list_client',
      viaFields: { own: 'price_list_id', related: 'contact_id' },
    })
    expect(field('/sale/price_lists/:id', 'items')?.relation).toMatchObject({
      entity: 'price_list_item',
      kind: 'one2many',
      inverseField: 'price_list_id',
    })
    for (const name of ['date_start', 'date_end', 'priority', 'active']) {
      expect(field('/sale/price_lists/:id', name)).toBeDefined()
    }
  })

  it('an item is a fixed price or a discount, each shown for its kind', () => {
    const item = '/sale/price_lists/items/:id'
    expect(field(item, 'kind')?.selection?.options).toEqual(['fixed', 'discount'])
    expect(field(item, 'price')?.states?.visible).toEqual({ field: 'kind', op: 'eq', value: 'fixed' })
    expect(field(item, 'discount_percent')?.states?.visible).toEqual({ field: 'kind', op: 'eq', value: 'discount' })
    expect(field(item, 'variant_id')?.relation?.filterFields).toBeDefined()
  })

  it('the quote form has a delivery date and a now/delivery pricing date', () => {
    const path = '/sale/quote/:id'
    expect(field(path, 'delivery_date')).toMatchObject({ type: 'date' })
    expect(field(path, 'pricing_date')).toMatchObject({
      type: 'selection',
      widget: 'radio',
      default: 'now',
      selection: { options: ['now', 'delivery'] },
    })
  })

  it('Update prices on a draft quote runs the reprice step', async () => {
    const path = '/sale/quote/:id'
    const name = 'sale.repriceQuote'
    const lines = 'quote_line'
    const button = route(path).descriptor.headerButtons?.find((b) => b.name === name)
    expect(button).toMatchObject({ label: 'Update prices', states: { visible: { field: 'status', op: 'eq', value: 'draft' } } })
    const runAction = vi.fn(async () => ({}))
    await headerButtonRegistry.get(name)!.handler({
      entity: 'quote', recordId: 'r1', draft: {}, setFieldAndCommit: vi.fn(), relationOps: null, runAction,
    } as unknown as HeaderButtonContext)
    expect(runAction).toHaveBeenCalledWith('reprice', { revalidate: [lines] })
  })

  it('Recalculate on an issued quote re-taxes its lines', async () => {
    const button = route('/sale/quote/:id').descriptor.headerButtons?.find((b) => b.name === 'sale.recalculateQuote')
    expect(button).toMatchObject({ label: 'Recalculate', states: { visible: { field: 'status', op: 'in', value: ['confirmed', 'sent', 'accepted'] } } })
    const runAction = vi.fn(async () => ({}))
    await headerButtonRegistry.get('sale.recalculateQuote')!.handler({
      entity: 'quote', recordId: 'r1', draft: {}, setFieldAndCommit: vi.fn(), relationOps: null, runAction,
    } as unknown as HeaderButtonContext)
    expect(runAction).toHaveBeenCalledWith('recalculate', { revalidate: ['quote_line', 'quote_line_tax'] })
  })

  it('the quote line shows which price list priced it, read-only', () => {
    const path = '/sale/quote/lines/:id'
    expect(field(path, 'price_list_id')).toMatchObject({
      readOnly: true,
      relation: { entity: 'price_list', kind: 'many2one', labelField: 'name' },
    })
  })
})

describe('report totals', () => {
  it('print subtotal, tax and total as money, rounded to the currency digits', async () => {
    const { totalsSection } = await import('../reports/document_parts')
    const fields = JSON.stringify(totalsSection).match(/"name":"(subtotal|tax_amount|total)","format":"\w+"/g)
    expect(fields).toEqual([
      '"name":"subtotal","format":"monetary"',
      '"name":"tax_amount","format":"monetary"',
      '"name":"total","format":"monetary"',
    ])
  })
})
