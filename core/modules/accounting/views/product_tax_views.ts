import type { Operation } from '@eerp/core-front'

// A product's taxes (core/modules/accounting/module.go's
// AccountProductTax / AccountProductSupplierTax) and a variant's extra
// taxes (core/modules/sale/variant_tax.go's VariantTax). Accounting owns
// the tax catalog, so it adds the Customer taxes and Vendor taxes fields
// to warehouse's product form itself (a view extension, accounting_views.ts),
// next to the price: two many2many tags widgets over account_tax, scoped
// by type_tax_use so a customer tax can only be tagged on the customer
// side and a vendor tax only on the vendor side. A move line created from
// the product inherits the taxes of its own direction. It likewise adds
// the variant form's Extra taxes field (variantTaxesOperations below),
// next to the variant's price override, over the same variant_tax
// junction whose tax column kept the legacy sale_tax_id name.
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

// variant_tax — a variant's extra taxes, added on top of its product's
// (core/modules/sale/variant_tax.go): the Extra taxes field on warehouse's
// variant form, next to its price override. The junction's tax column is
// still named sale_tax_id (kept through the accounting migration, values
// re-keyed to account_tax ids), hence viaFields.related below.
export const variantTaxesOperations: Operation[] = [
  {
    op: 'addField',
    field: {
      name: 'extra_taxes',
      label: 'Extra taxes',
      type: 'relation',
      relation: {
        entity: 'account_tax',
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
