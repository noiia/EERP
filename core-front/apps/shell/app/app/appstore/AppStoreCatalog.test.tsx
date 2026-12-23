import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const pushMock = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: pushMock, refresh: vi.fn() }) }))
const setModuleActiveMock = vi.fn()
vi.mock('@/lib/module-actions', () => ({
  setModuleActive: (...args: unknown[]) => setModuleActiveMock(...args),
}))

import { useSessionStore, type Identity } from '@eerp/core-front'
import { AppStoreCatalog } from './AppStoreCatalog'

function identityWith(permissions: string[]): Identity {
  return { userId: 'u1', tenantId: 't1', roles: ['tester'], permissions }
}

const descriptor = {
  entity: 'modules',
  viewType: 'catalog',
  fields: [{ name: 'display_name', label: 'Display name', type: 'text' }],
  catalog: { title: 'display_name' },
  formPath: '/appstore/:id',
} as Parameters<typeof AppStoreCatalog>[0]['descriptor']

beforeEach(() => {
  pushMock.mockClear()
  setModuleActiveMock.mockReset()
  useSessionStore.setState({ identity: null })
})

describe('AppStoreCatalog', () => {
  it('gives every module row its Active switch, reflecting its state', () => {
    render(
      <AppStoreCatalog
        descriptor={descriptor}
        modules={[
          { id: 'crm', display_name: 'CRM', active: true },
          { id: 'sale', display_name: 'Sale', active: false, purge: { id: 'p', purge_at: '2027-01-01' } },
        ]}
      />,
    )
    expect(screen.getByRole('switch', { name: 'Active: CRM' })).toBeChecked()
    expect(screen.getByRole('switch', { name: 'Active: Sale' })).not.toBeChecked()
  })

  it('navigates from a row but keeps the Active switch separate from navigation', async () => {
    useSessionStore.setState({ identity: identityWith(['modules:modules:write']) })
    setModuleActiveMock.mockResolvedValue({ active: true })
    render(
      <AppStoreCatalog
        descriptor={descriptor}
        modules={[{ id: 'crm', display_name: 'CRM', active: false }]}
      />,
    )

    fireEvent.click(screen.getByRole('switch', { name: 'Active: CRM' }))
    await waitFor(() => expect(setModuleActiveMock).toHaveBeenCalledWith('crm', true))
    expect(pushMock).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText('CRM'))
    expect(pushMock).toHaveBeenCalledWith('/app/appstore/crm')
  })

  it('shows an empty state for an unavailable module set', () => {
    render(<AppStoreCatalog descriptor={descriptor} modules={[]} />)
    expect(screen.getByText('No entries.')).toBeInTheDocument()
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
  })
})
