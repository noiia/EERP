import type { FrontRoute, ViewDescriptor } from '@eerp/core-front'

// account_payment — one payment recorded against a posted move
// (core/modules/accounting/module.go's AccountPayment). Payments are
// immutable once recorded (Go answers 405 to PUT/restore): the form is
// read-only and a wrong payment is deleted and re-recorded instead.

// One account_payment row.
export interface AccountPayment {
  id: string
  move_id: string
  date?: string | null
  amount: number
  /** One of: cash / card / transfer / cheque / online. */
  method: string
  reference?: string
}

const paymentFields: ViewDescriptor['fields'] = [
  {
    name: 'move_id',
    label: 'Move',
    type: 'relation',
    readOnly: true,
    relation: { entity: 'account_move', kind: 'many2one', labelField: 'number' },
  },
  { name: 'date', label: 'Date', type: 'date', readOnly: true },
  { name: 'amount', label: 'Amount', type: 'number', widget: 'monetary', readOnly: true },
  {
    name: 'method',
    label: 'Method',
    type: 'selection',
    readOnly: true,
    selection: { options: ['cash', 'card', 'transfer', 'cheque', 'online'] },
  },
  { name: 'reference', label: 'Reference', type: 'text', readOnly: true },
]

const paymentListView: ViewDescriptor = {
  entity: 'account_payment',
  viewType: 'tree',
  fields: paymentFields,
  formPath: '/accounting/payments/:id',
  // Payments are only ever registered from a move (Register payment), never
  // created directly from the list.
  permissions: ['account_payment:account_payment:read'],
  listFilter: { order: '-date,-created_at' },
  navLabel: 'Payments',
}

const paymentFormView: ViewDescriptor = {
  entity: 'account_payment',
  viewType: 'form',
  fields: paymentFields,
  permissions: ['account_payment:account_payment:read'],
}

export const paymentRoutes: FrontRoute[] = [
  { path: '/accounting/payments', descriptor: paymentListView, permission: 'account_payment:account_payment:read' },
  { path: '/accounting/payments/:id', descriptor: paymentFormView, permission: 'account_payment:account_payment:read' },
]
