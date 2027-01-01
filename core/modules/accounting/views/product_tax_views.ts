import type { Operation } from '@eerp/core-front'

// A product's taxes (core/modules/accounting/module.go's
// AccountProductTax / AccountProductSupplierTax). Accounting owns the tax
// catalog, so it adds the Customer taxes and Vendor taxes fields to
// warehouse's product form itself (a view extension, accounting_views.ts),
// next to the price: two many2many tags widgets over account_tax, scoped
// by type_tax_use so a customer tax can only be tagged on the customer
// side and a vendor tax only on the vendor side. A move line created from
// the product inherits the taxes of its own direction.
export const productTaxesOperations: Operation[] = [
  {
    op: 'addField',
    field: {
      name: 'customer_taxes',
      label: 'Customer taxes',
      type: 'relation',
      relation: {
        entity: 'account_tax',
        kind: 'many2many',
        via: 'account_product_tax',
        viaFields: { own: 'product_id', related: 'tax_id' },
        labelField: 'name',
        filter: { type_tax_use: 'sale' },
      },
    },
    target: 'unit_price',
    position: 'after',
  },
  {
    op: 'addField',
    field: {
      name: 'vendor_taxes',
      label: 'Vendor taxes',
      type: 'relation',
      relation: {
        entity: 'account_tax',
        kind: 'many2many',
        via: 'account_product_supplier_tax',
        viaFields: { own: 'product_id', related: 'tax_id' },
        labelField: 'name',
        filter: { type_tax_use: 'purchase' },
      },
    },
    target: 'customer_taxes',
    position: 'after',
  },
]
