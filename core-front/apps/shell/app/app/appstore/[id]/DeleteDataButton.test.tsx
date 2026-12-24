import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const refreshMock = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: refreshMock }) }))

const scheduleMock = vi.fn()
vi.mock('@/lib/module-purges', () => ({
  schedulePurge: (...a: unknown[]) => scheduleMock(...a),
  getPurgeDelay: () => Promise.resolve(7),
}))

import { useSessionStore } from '@eerp/core-front'
import { DeleteDataButton } from './DeleteDataButton'

const base = { name: 'crm', displayName: 'CRM', active: false, purgeable: true }

beforeEach(() => {
  refreshMock.mockClear()
  scheduleMock.mockReset()
  useSessionStore.setState({
    identity: { userId: 'u', tenantId: 't', roles: [], permissions: ['module_purges:module_purges:write'] },
  })
})

describe('DeleteDataButton', () => {
  it('is hidden when not purgeable or without permission', () => {
    const { container, rerender } = render(<DeleteDataButton {...base} purgeable={false} />)
    expect(container).toBeEmptyDOMElement()
    useSessionStore.setState({ identity: { userId: 'u', tenantId: 't', roles: [], permissions: [] } })
    rerender(<DeleteDataButton {...base} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('is disabled while the module is active', () => {
    render(<DeleteDataButton {...base} active />)
    expect(screen.getByRole('button', { name: 'Delete data' })).toBeDisabled()
  })

  it('schedules on confirm and refreshes', async () => {
    scheduleMock.mockResolvedValue({})
    render(<DeleteDataButton {...base} />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete data' }))
    const buttons = await screen.findAllByRole('button', { name: 'Delete data' })
    fireEvent.click(buttons[buttons.length - 1])
    await waitFor(() => expect(scheduleMock).toHaveBeenCalledWith('crm'))
    await waitFor(() => expect(refreshMock).toHaveBeenCalled())
  })

  it('lists the tables in the confirmation dialog', async () => {
    render(<DeleteDataButton {...base} tables={['crm_lead', 'crm_tag']} />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete data' }))
    expect(await screen.findByText('Tables deleted: crm_lead, crm_tag')).toBeInTheDocument()
  })

  it('shows the scheduled chip', () => {
    render(<DeleteDataButton {...base} purge={{ id: 'p', purge_at: '2026-12-20T00:00:00Z' }} />)
    expect(screen.getByText(/Data deletion scheduled/)).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('shows the deleted chip', () => {
    render(<DeleteDataButton {...base} dataPurgedAt="2026-12-01T00:00:00Z" />)
    expect(screen.getByText('Data deleted')).toBeInTheDocument()
  })

  it('shows an ErrorAlert when scheduling fails', async () => {
    scheduleMock.mockRejectedValue(new Error('conflict'))
    render(<DeleteDataButton {...base} />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete data' }))
    const buttons = await screen.findAllByRole('button', { name: 'Delete data' })
    fireEvent.click(buttons[buttons.length - 1])
    expect(await screen.findByText('conflict')).toBeInTheDocument()
    expect(refreshMock).not.toHaveBeenCalled()
  })
})
