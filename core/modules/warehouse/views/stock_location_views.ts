import { type FrontRoute, type ViewDescriptor } from '@eerp/core-front'

// stock_location — a place stock lives. Markets are created by the point of
// sale only (Go refuses another kind on a write), so the kind is read-only:
// a new location is always a warehouse.

const locationFields: ViewDescriptor['fields'] = [
  { name: 'name', label: 'Name', type: 'text', required: true },
  {
    name: 'kind',
    label: 'Kind',
    type: 'selection',
    default: 'warehouse',
    readOnly: true,
    selection: { options: ['warehouse', 'market'] },
  },
  { name: 'active', label: 'Active', type: 'boolean', default: true },
]

const locationFormFields: ViewDescriptor['fields'] = [
  ...locationFields,
  {
    name: 'company_id',
    label: 'Company',
    type: 'relation',
    relation: { entity: 'company', kind: 'many2one', labelField: 'name' },
  },
]

export const locationRoutes: FrontRoute[] = [
  {
    path: '/warehouse/locations',
    descriptor: {
      entity: 'stock_location',
      viewType: 'tree',
      navLabel: 'Locations',
      fields: locationFields,
      formPath: '/warehouse/locations/:id',
      createPermission: 'stock_location:stock_location:write',
      permissions: ['stock_location:stock_location:read'],
    },
    permission: 'stock_location:stock_location:read',
  },
  {
    path: '/warehouse/locations/:id',
    descriptor: {
      entity: 'stock_location',
      viewType: 'form',
      fields: locationFormFields,
      permissions: ['stock_location:stock_location:read'],
    },
    permission: 'stock_location:stock_location:read',
  },
]
