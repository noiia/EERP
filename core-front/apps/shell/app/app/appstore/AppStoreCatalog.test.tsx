import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))
vi.mock('@/lib/module-actions', () => ({ setModuleActive: vi.fn() }))

import { AppStoreCatalog } from './AppStoreCatalog'

describe('AppStoreCatalog', () => {
  it('gives every module row its Active switch, reflecting its state', () => {
    render(
      <AppStoreCatalog
        descriptor={{
          entity: 'modules',
          viewType: 'catalog',
          fields: [{ name: 'display_name', label: 'Display name', type: 'text' }],
          catalog: { title: 'display_name' },
        }}
        modules={[
          { id: 'crm', display_name: 'CRM', active: true },
          { id: 'sale', display_name: 'Sale', active: false, purge: { id: 'p', purge_at: '2027-01-01' } },
        ]}
      />,
    )
    expect(screen.getByRole('switch', { name: 'Active: CRM' })).toBeChecked()
    expect(screen.getByRole('switch', { name: 'Active: Sale' })).not.toBeChecked()
  })
})
