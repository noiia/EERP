import type { Operation } from '@eerp/core-front'

// product_tax — a product's taxes (modules/sale/product_tax.go). Sale owns the
// tax catalog, so it adds the Taxes field to warehouse's product form itself
// (a view extension, sale_views.ts), next to the price: the same many2many
// tags widget over sale_tax that invoice lines and property billing lines use.
// A quote or invoice line created from the product inherits these taxes, plus
// its variant's Extra taxes (variantTaxesOperations below).
export const productTaxesOperations: Operation[] = [
  {
    op: 'addField',
    field: {
      name: 'taxes',
      label: 'Taxes',
      type: 'relation',
      relation: {
        entity: 'sale_tax',
        kind: 'many2many',
        via: 'product_tax',
        viaFields: { own: 'product_id', related: 'sale_tax_id' },
        labelField: 'name',
      },
    },
    target: 'unit_price',
    position: 'after',
  },
]

// variant_tax — a variant's extra taxes, added on top of its product's
// (modules/sale/variant_tax.go): the Extra taxes field on warehouse's variant
// form, next to its price override.
export const variantTaxesOperations: Operation[] = [
  {
    op: 'addField',
    field: {
      name: 'extra_taxes',
      label: 'Extra taxes',
      type: 'relation',
      relation: {
        entity: 'sale_tax',
        kind: 'many2many',
        via: 'variant_tax',
        viaFields: { own: 'variant_id', related: 'sale_tax_id' },
        labelField: 'name',
      },
    },
    target: 'unit_price',
    position: 'after',
  },
]
