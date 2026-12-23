import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const refreshMock = vi.fn()
const pushMock = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: refreshMock, push: pushMock }),
}))

const setModuleActiveMock = vi.fn()
vi.mock('@/lib/module-actions', () => ({
  setModuleActive: (...args: unknown[]) => setModuleActiveMock(...args),
}))

import { useRecentlyChangedStore, useSessionStore, type Identity } from '@eerp/core-front'
import { ActivateButton } from './ActivateButton'

function identityWith(permissions: string[]): Identity {
  return { userId: 'u1', tenantId: 't1', roles: ['tester'], permissions }
}

beforeEach(() => {
  refreshMock.mockClear()
  pushMock.mockClear()
  setModuleActiveMock.mockReset()
  useSessionStore.setState({ identity: null })
  useRecentlyChangedStore.setState({ ids: new Set() })
})

describe('ActivateButton', () => {
  it('compact: a disabled switch showing the state without modules:modules:write', () => {
    render(<ActivateButton compact name="crm" displayName="CRM" active={true} />)
    const sw = screen.getByRole('switch', { name: 'Active: CRM' })
    expect(sw).toBeChecked()
    expect(sw).toBeDisabled()
  })

  it('compact: the switch toggles the module', async () => {
    useSessionStore.setState({ identity: identityWith(['modules:modules:write']) })
    setModuleActiveMock.mockResolvedValue({ active: true })
    render(<ActivateButton compact name="crm" displayName="CRM" active={false} />)
    fireEvent.click(screen.getByRole('switch', { name: 'Active: CRM' }))
    await waitFor(() => expect(setModuleActiveMock).toHaveBeenCalledWith('crm', true))
  })

  it('renders nothing without modules:modules:write', () => {
    render(<ActivateButton name="crm" active={true} />)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('shows "Deactivate" for an active module and calls the action on click', async () => {
    useSessionStore.setState({ identity: identityWith(['modules:modules:write']) })
    setModuleActiveMock.mockResolvedValue({ active: false })
    render(<ActivateButton name="crm" active={true} />)

    const button = screen.getByRole('button', { name: 'Deactivate' })
    fireEvent.click(button)

    await waitFor(() => expect(setModuleActiveMock).toHaveBeenCalledWith('crm', false))
    await waitFor(() => expect(refreshMock).toHaveBeenCalled())
  })

  it('shows "Activate" for an inactive module and toggles the other way', async () => {
    useSessionStore.setState({ identity: identityWith(['modules:modules:write']) })
    setModuleActiveMock.mockResolvedValue({ active: true })
    render(<ActivateButton name="crm" active={false} />)

    fireEvent.click(screen.getByRole('button', { name: 'Activate' }))
    await waitFor(() => expect(setModuleActiveMock).toHaveBeenCalledWith('crm', true))
  })

  it('disables itself with a hint for the appstore module deactivating itself', () => {
    useSessionStore.setState({ identity: identityWith(['modules:modules:write']) })
    render(<ActivateButton name="appstore" active={true} />)
    expect(screen.getByRole('button', { name: 'Deactivate' })).toBeDisabled()
  })

  it('does NOT self-protect an inactive appstore (reactivating is fine)', () => {
    useSessionStore.setState({ identity: identityWith(['modules:modules:write']) })
    render(<ActivateButton name="appstore" active={false} />)
    expect(screen.getByRole('button', { name: 'Activate' })).toBeEnabled()
  })

  it('flips the label immediately (optimistic), before the write resolves', () => {
    useSessionStore.setState({ identity: identityWith(['modules:modules:write']) })
    setModuleActiveMock.mockReturnValue(new Promise(() => {})) // never resolves
    render(<ActivateButton name="crm" active={true} />)

    fireEvent.click(screen.getByRole('button', { name: 'Deactivate' }))
    expect(screen.getByRole('button', { name: 'Activate' })).toBeInTheDocument()
  })

  it('reverts the optimistic flip and shows an ErrorAlert when the write rejects', async () => {
    useSessionStore.setState({ identity: identityWith(['modules:modules:write']) })
    setModuleActiveMock.mockRejectedValue(new Error('nope'))
    render(<ActivateButton name="crm" active={true} />)

    fireEvent.click(screen.getByRole('button', { name: 'Deactivate' }))
    await waitFor(() => expect(screen.getByText('nope')).toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'Deactivate' })).toBeInTheDocument()
    expect(refreshMock).not.toHaveBeenCalled()
  })

  it('badges the module as recently changed on a successful write — no restart notice', async () => {
    useSessionStore.setState({ identity: identityWith(['modules:modules:write']) })
    setModuleActiveMock.mockResolvedValue({ active: false })
    render(<ActivateButton name="crm" active={true} />)

    fireEvent.click(screen.getByRole('button', { name: 'Deactivate' }))
    await waitFor(() => expect(useRecentlyChangedStore.getState().ids.has('crm')).toBe(true))
    expect(screen.queryByText(/restart/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/rebuild/i)).not.toBeInTheDocument()
  })

  it('lists the active dependents and deactivates only once confirmed', async () => {
    useSessionStore.setState({ identity: identityWith(['modules:modules:write']) })
    setModuleActiveMock.mockResolvedValue({ active: false })
    render(
      <ActivateButton
        name="sale"
        displayName="Sales"
        active={true}
        activeDependents={[{ name: 'event', display_name: 'Events' }, { name: 'pos' }]}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Deactivate' }))
    expect(screen.getByText('Events')).toBeInTheDocument()
    expect(screen.getByText('pos')).toBeInTheDocument()
    expect(setModuleActiveMock).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Deactivate all' }))
    await waitFor(() => expect(setModuleActiveMock).toHaveBeenCalledWith('sale', false))
  })

  it('labels the dependents dialog, does not navigate, and wraps long dependent names', async () => {
    useSessionStore.setState({ identity: identityWith(['modules:modules:write']) })
    setModuleActiveMock.mockResolvedValue({ active: false })
    render(
      <ActivateButton
        name="sale"
        displayName="Sales"
        active={true}
        activeDependents={[{ name: 'a_very_long_dependent_module_name', display_name: 'A very long dependent module name' }]}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Deactivate' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveAttribute('aria-labelledby', 'activate-dialog-title')
    expect(document.getElementById('activate-dialog-title')).toHaveTextContent('Deactivate')
    expect(screen.getByText('A very long dependent module name')).toHaveStyle({ overflowWrap: 'anywhere' })
    fireEvent.click(screen.getByRole('button', { name: 'Deactivate all' }))
    await waitFor(() => expect(setModuleActiveMock).toHaveBeenCalledWith('sale', false))
    expect(pushMock).not.toHaveBeenCalled()
  })

  it('cancelling the dependents dialog changes nothing', async () => {
    useSessionStore.setState({ identity: identityWith(['modules:modules:write']) })
    render(<ActivateButton name="sale" active={true} activeDependents={[{ name: 'event' }]} />)

    fireEvent.click(screen.getByRole('button', { name: 'Deactivate' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(setModuleActiveMock).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Deactivate' })).toBeInTheDocument()
  })

  it('lists the inactive dependencies and activates only once confirmed', async () => {
    useSessionStore.setState({ identity: identityWith(['modules:modules:write']) })
    setModuleActiveMock.mockResolvedValue({ active: true })
    render(
      <ActivateButton
        name="event"
        displayName="Events"
        active={false}
        activeDependents={[{ name: 'unused' }]}
        inactiveDependencies={[{ name: 'sale', display_name: 'Sales' }]}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Activate' }))
    expect(screen.getByText('Sales')).toBeInTheDocument()
    expect(screen.queryByText('unused')).not.toBeInTheDocument()
    expect(setModuleActiveMock).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Activate all' }))
    await waitFor(() => expect(setModuleActiveMock).toHaveBeenCalledWith('event', true))
  })
})
