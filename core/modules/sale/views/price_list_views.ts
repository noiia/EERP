import { registerHeaderMenu, type FrontRoute, type ViewDescriptor } from '@eerp/core-front'

// Price lists (#112, modules/sale/pricelist.go): a list maps products to
// prices for a period (date_start..date_end, both optional and inclusive)
// and/or some clients (none = every customer). Quote and invoice lines take
// their unit price from the winning list: highest priority first (10 by
// default, 20 once a client is mapped). Editing a list never re-prices
// existing documents — a draft's "Update prices" button, or its
// confirmation, does.

const listFields: ViewDescriptor['fields'] = [
  { name: 'name', label: 'Name', type: 'text', required: true },
  { name: 'active', label: 'Active', type: 'boolean', default: true },
  { name: 'date_start', label: 'Valid from', type: 'date' },
  { name: 'date_end', label: 'Valid until', type: 'date' },
  { name: 'priority', label: 'Priority', type: 'number' },
]

const listFormFields: ViewDescriptor['fields'] = [
  ...listFields,
  // Mapped clients: a company covers its people too.
  {
    name: 'clients',
    label: 'Clients',
    type: 'relation',
    relation: {
      entity: 'contact',
      kind: 'many2many',
      via: 'price_list_client',
      viaFields: { own: 'price_list_id', related: 'contact_id' },
      labelField: 'name',
    },
  },
  { name: 'description', label: 'Description', type: 'text', widget: 'long' },
  {
    name: 'items',
    label: 'Prices',
    type: 'relation',
    relation: { entity: 'price_list_item', kind: 'one2many', inverseField: 'price_list_id', labelField: 'kind' },
    widgetOptions: {
      deletable: true,
      columns: [
        { key: 'min_quantity', label: 'Minimum quantity' },
        { key: 'kind', label: 'Type' },
        { key: 'price', label: 'Price' },
        { key: 'discount_percent', label: 'Discount (%)' },
      ],
    },
  },
]

const itemFields: ViewDescriptor['fields'] = [
  {
    name: 'price_list_id',
    label: 'Price list',
    type: 'relation',
    required: true,
    relation: { entity: 'price_list', kind: 'many2one', labelField: 'name' },
  },
  {
    name: 'product_id',
    label: 'Product',
    type: 'relation',
    required: true,
    relation: { entity: 'product', kind: 'many2one', labelField: 'name' },
  },
  // Empty = every variant of the product.
  {
    name: 'variant_id',
    label: 'Variant',
    type: 'relation',
    relation: { entity: 'product_variant', kind: 'many2one', labelField: 'name', filterFields: { product_id: 'product_id' } },
  },
  { name: 'min_quantity', label: 'Minimum quantity', type: 'number', default: 0 },
  { name: 'kind', label: 'Type', type: 'selection', selection: { options: ['fixed', 'discount'] } },
  {
    name: 'price',
    label: 'Unit price',
    type: 'number',
    widget: 'float',
    states: { visible: { field: 'kind', op: 'eq', value: 'fixed' } },
  },
  {
    name: 'discount_percent',
    label: 'Discount (%)',
    type: 'number',
    states: { visible: { field: 'kind', op: 'eq', value: 'discount' } },
  },
]

const priceListListView: ViewDescriptor = {
  entity: 'price_list',
  viewType: 'tree',
  fields: listFields,
  formPath: '/sale/price_lists/:id',
  createPermission: 'price_list:price_list:write',
  permissions: ['price_list:price_list:read'],
  // Configuration, like the tax catalog.
  hideFromTopBar: true,
}

const priceListFormView: ViewDescriptor = {
  entity: 'price_list',
  viewType: 'form',
  fields: listFormFields,
  permissions: ['price_list:price_list:read'],
}

const priceListItemFormView: ViewDescriptor = {
  entity: 'price_list_item',
  viewType: 'form',
  fields: itemFields,
  permissions: ['price_list_item:price_list_item:read'],
}

export const priceListRoutes: FrontRoute[] = [
  { path: '/sale/price_lists', descriptor: priceListListView, permission: 'price_list:price_list:read' },
  { path: '/sale/price_lists/:id', descriptor: priceListFormView, permission: 'price_list:price_list:read' },
  { path: '/sale/price_lists/items/:id', descriptor: priceListItemFormView, permission: 'price_list_item:price_list_item:read' },
]

registerHeaderMenu('sale', 'configuration', {
  entries: [{ kind: 'line', label: 'Price lists', path: '/sale/price_lists', permission: 'price_list:price_list:read' }],
})

// The order fields that pick a document's lists (quote and invoice forms).
export const orderPricingFields: ViewDescriptor['fields'] = [
  { name: 'delivery_date', label: 'Delivery date', type: 'date' },
  // "now" prices as of the confirmation day; "delivery" as of the delivery
  // date (today while it's empty).
  {
    name: 'pricing_date',
    label: 'Pricing date',
    type: 'selection',
    widget: 'radio',
    selection: { options: ['now', 'delivery'] },
    default: 'now',
  },
]

// The line's own read-only trace of the list that priced it.
export const linePriceListField: ViewDescriptor['fields'][number] = {
  name: 'price_list_id',
  label: 'Price list',
  type: 'relation',
  readOnly: true,
  relation: { entity: 'price_list', kind: 'many2one', labelField: 'name' },
}
