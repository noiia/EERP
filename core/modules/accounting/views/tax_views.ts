import { registerHeaderMenu, type FrontRoute, type ViewDescriptor } from '@eerp/core-front'

// account_tax — a reusable tax definition (core/modules/accounting/module.go's
// AccountTax): a percentage (0..1 ratio, applied to a line's own base price)
// or a flat fixed amount, picked by `kind`. Tagged onto account_move_line
// (move_line_views.ts's `taxes` field) through account_move_line_tax.
// `type_tax_use` selects customer ("sale") vs vendor ("purchase") taxes.
// Port of sale's sale_tax_views.ts, retargeted onto account_tax.

/** One account_tax row. */
export interface AccountTax {
  id: string
  name: string
  /** Selects which of rate/amount below the backend actually applies. */
  kind: 'percentage' | 'fixed'
  /** 0..1 ratio (percent widget ×100); read only when kind is 'percentage'. */
  rate?: number
  /** A flat amount added once per line; read only when kind is 'fixed'. */
  amount?: number
  /** Whether it is a customer ("sale") or vendor ("purchase") tax. */
  type_tax_use: 'sale' | 'purchase'
  /** Cascade rank: lower ranks are computed first, same rank = same base. */
  rank?: number
}

// Both modes stay on the form at once — `states.visible` just switches
// which ONE is relevant for the chosen kind. No `default` on kind or
// type_tax_use: type: 'selection' seeds the FIRST option ('percentage' /
// 'sale') for every new tax on its own, matching Go's type_tax_use default.
const accountTaxFields: ViewDescriptor['fields'] = [
  { name: 'name', label: 'Name', type: 'text', required: true },
  { name: 'kind', label: 'Type', type: 'selection', selection: { options: ['percentage', 'fixed'] } },
  { name: 'type_tax_use', label: 'Use', type: 'selection', selection: { options: ['sale', 'purchase'] } },
  { name: 'rank', label: 'Rank', type: 'number', widget: 'int' },
  {
    name: 'rate',
    label: 'Rate',
    type: 'number',
    widget: 'percent',
    states: { visible: { field: 'kind', op: 'eq', value: 'percentage' } },
  },
  {
    name: 'amount',
    label: 'Amount',
    type: 'number',
    widget: 'monetary',
    states: { visible: { field: 'kind', op: 'eq', value: 'fixed' } },
  },
]

const accountTaxFormView: ViewDescriptor = {
  entity: 'account_tax',
  viewType: 'form',
  fields: accountTaxFields,
  permissions: ['account_tax:account_tax:read'],
}

const accountTaxListView: ViewDescriptor = {
  entity: 'account_tax',
  viewType: 'tree',
  fields: accountTaxFields,
  listFilter: { order: 'rank' },
  inlineEditFields: ['rank'],
  formPath: '/accounting/taxes/:id',
  createPermission: 'account_tax:account_tax:write',
  permissions: ['account_tax:account_tax:read'],
  // Lives inside accounting's Configuration header menu instead of getting
  // its own top-bar button — a tax catalog is workspace configuration.
  hideFromTopBar: true,
}

export const taxRoutes: FrontRoute[] = [
  { path: '/accounting/taxes', descriptor: accountTaxListView, permission: 'account_tax:account_tax:read' },
  { path: '/accounting/taxes/:id', descriptor: accountTaxFormView, permission: 'account_tax:account_tax:read' },
]

// Adds a "Taxes" line to accounting's Configuration header menu.
registerHeaderMenu('accounting', 'configuration', {
  entries: [{ kind: 'line', label: 'Taxes', path: '/accounting/taxes', permission: 'account_tax:account_tax:read' }],
})
