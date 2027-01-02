import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { HeaderButtonDescriptor } from './descriptor'
import { headerButtonRegistry, registerHeaderButtonAction, type HeaderButtonContext } from './header-button-actions'
import { HeaderButtonContainer } from './header-button-container'
import { RelationOpsProvider, type RelationOps } from './relation-ops'
import { useSessionStore } from './session-store'

afterEach(() => {
  headerButtonRegistry.clear()
})

const confirmButton: HeaderButtonDescriptor = {
  name: 'sale.confirmQuote',
  label: 'Confirm',
  states: { visible: { field: 'status', op: 'eq', value: 'draft' } },
}

const declineButton: HeaderButtonDescriptor = {
  name: 'sale.declineQuote',
  label: 'Decline',
  variant: 'secondary',
  states: { visible: { field: 'status', op: 'eq', value: 'sent' } },
}

describe('HeaderButtonContainer', () => {
  it.each([
    ['Confirm', true],
    ['Cancel', false],
  ])('a handler\'s own question: %s answers %s', async (choice, want) => {
    const answered = vi.fn()
    registerHeaderButtonAction({
      entity: 'quote',
      name: 'sale.declineQuote',
      handler: async (ctx) => answered(await ctx.confirm!('Taxes changed on: Oak')),
    })
    render(
      <HeaderButtonContainer entity="quote" buttons={[declineButton]} recordId="r1" draft={{ status: 'sent' }} onFieldsCommit={vi.fn()} />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }))
    expect(await screen.findByText('Taxes changed on: Oak')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: choice }))
    await waitFor(() => expect(answered).toHaveBeenCalledWith(want))
  })

  it('renders nothing with no headerButtons declared', () => {
    const { container } = render(
      <HeaderButtonContainer
        entity="quote"
        buttons={[]}
        recordId="r1"
        draft={{ status: 'draft' }}
        onFieldsCommit={vi.fn()}
      />,
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing on an unsaved (new) record even with buttons declared', () => {
    const { container } = render(
      <HeaderButtonContainer
        entity="quote"
        buttons={[confirmButton]}
        recordId="new"
        draft={{ status: 'draft' }}
        onFieldsCommit={vi.fn()}
      />,
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('renders a button disabled (not omitted) while its states.readOnly condition holds', () => {
    registerHeaderButtonAction({ entity: 'quote', name: 'sale.confirmQuote', handler: () => undefined })
    const readOnlyButton: HeaderButtonDescriptor = {
      name: 'sale.confirmQuote',
      label: 'Confirm',
      states: { readOnly: { field: 'locked', op: 'eq', value: true } },
    }
    render(
      <HeaderButtonContainer
        entity="quote"
        buttons={[readOnlyButton]}
        recordId="r1"
        draft={{ locked: true }}
        onFieldsCommit={vi.fn()}
      />,
    )
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled()
  })

  it('renders a button enabled once its states.readOnly condition no longer holds', () => {
    registerHeaderButtonAction({ entity: 'quote', name: 'sale.confirmQuote', handler: () => undefined })
    const readOnlyButton: HeaderButtonDescriptor = {
      name: 'sale.confirmQuote',
      label: 'Confirm',
      states: { readOnly: { field: 'locked', op: 'eq', value: true } },
    }
    render(
      <HeaderButtonContainer
        entity="quote"
        buttons={[readOnlyButton]}
        recordId="r1"
        draft={{ locked: false }}
        onFieldsCommit={vi.fn()}
      />,
    )
    expect(screen.getByRole('button', { name: 'Confirm' })).not.toBeDisabled()
  })

  it('only shows the button whose states.visible condition currently holds', () => {
    registerHeaderButtonAction({ entity: 'quote', name: 'sale.confirmQuote', handler: () => undefined })
    registerHeaderButtonAction({ entity: 'quote', name: 'sale.declineQuote', handler: () => undefined })
    render(
      <HeaderButtonContainer
        entity="quote"
        buttons={[confirmButton, declineButton]}
        recordId="r1"
        draft={{ status: 'draft' }}
        onFieldsCommit={vi.fn()}
      />,
    )
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Decline' })).not.toBeInTheDocument()
  })

  it('renders a "secondary" button outlined and a default/primary one contained', () => {
    registerHeaderButtonAction({ entity: 'quote', name: 'sale.confirmQuote', handler: () => undefined })
    registerHeaderButtonAction({ entity: 'quote', name: 'sale.declineQuote', handler: () => undefined })
    render(
      <HeaderButtonContainer
        entity="quote"
        buttons={[confirmButton, declineButton]}
        recordId="r1"
        draft={{ status: 'sent' }}
        onFieldsCommit={vi.fn()}
      />,
    )
    expect(screen.getByRole('button', { name: 'Decline' }).className).toContain('outlined')
    expect(screen.queryByRole('button', { name: 'Confirm' })).not.toBeInTheDocument()
  })

  describe('save/workflow priority', () => {
    const validateButton: HeaderButtonDescriptor = { name: 'warehouse.validateMove', label: 'Validate' }
    const confirmButton2: HeaderButtonDescriptor = { name: 'warehouse.confirmMove', label: 'Confirm move' }
    const cancelButton: HeaderButtonDescriptor = {
      name: 'warehouse.cancelMove',
      label: 'Cancel',
      variant: 'secondary',
    }
    const renderPriority = (props: {
      buttons: HeaderButtonDescriptor[]
      saveHasPriority?: boolean
      handlers?: Record<string, () => void>
    }) => {
      for (const name of ['warehouse.validateMove', 'warehouse.confirmMove', 'warehouse.cancelMove']) {
        registerHeaderButtonAction({ entity: 'stock_move', name, handler: props.handlers?.[name] ?? (() => undefined) })
      }
      return render(
        <HeaderButtonContainer
          entity="stock_move"
          buttons={props.buttons}
          recordId="m1"
          draft={{ status: 'planned' }}
          onFieldsCommit={vi.fn()}
          saveHasPriority={props.saveHasPriority}
        />,
      )
    }

    it('emphasizes only the first visible primary workflow action by default', () => {
      renderPriority({ buttons: [validateButton, confirmButton2, cancelButton] })
      expect(screen.getByRole('button', { name: 'Validate' }).className).toContain('contained')
      expect(screen.getByRole('button', { name: 'Confirm move' }).className).toContain('outlined')
      expect(screen.getByRole('button', { name: 'Cancel' }).className).toContain('outlined')
    })

    it('emphasizes the first primary even when a secondary button comes first', () => {
      renderPriority({ buttons: [cancelButton, validateButton, confirmButton2] })
      expect(screen.getByRole('button', { name: 'Validate' }).className).toContain('contained')
      expect(screen.getByRole('button', { name: 'Confirm move' }).className).toContain('outlined')
      expect(screen.getByRole('button', { name: 'Cancel' }).className).toContain('outlined')
    })

    it('demotes every workflow button to outlined when Save has priority, without disabling it', async () => {
      const handler = vi.fn()
      renderPriority({
        buttons: [validateButton, confirmButton2, cancelButton],
        saveHasPriority: true,
        handlers: { 'warehouse.validateMove': handler },
      })
      const validate = screen.getByRole('button', { name: 'Validate' })
      expect(validate.className).toContain('outlined')
      expect(screen.getByRole('button', { name: 'Confirm move' }).className).toContain('outlined')
      expect(validate).toBeEnabled()
      fireEvent.click(validate)
      await waitFor(() => expect(handler).toHaveBeenCalledTimes(1))
    })

    it('keeps the first primary contained when saveHasPriority is explicitly false', () => {
      renderPriority({ buttons: [validateButton, confirmButton2], saveHasPriority: false })
      expect(screen.getByRole('button', { name: 'Validate' }).className).toContain('contained')
      expect(screen.getByRole('button', { name: 'Confirm move' }).className).toContain('outlined')
    })
  })

  it('runs the registered handler with entity, recordId, draft, setFieldAndCommit and relationOps', async () => {
    let received: HeaderButtonContext | null = null
    registerHeaderButtonAction({
      entity: 'quote',
      name: 'sale.confirmQuote',
      handler: (ctx) => {
        received = ctx
      },
    })
    const ops: RelationOps = { list: vi.fn(), get: vi.fn(), create: vi.fn(), remove: vi.fn() }
    const onFieldsCommit = vi.fn(async () => ({ id: 'r1', status: 'confirmed' }))
    render(
      <RelationOpsProvider ops={ops}>
        <HeaderButtonContainer
          entity="quote"
          buttons={[confirmButton]}
          recordId="r1"
          draft={{ status: 'draft' }}
          onFieldsCommit={onFieldsCommit}
        />
      </RelationOpsProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))

    await waitFor(() => expect(received).not.toBeNull())
    expect(received).toMatchObject({ entity: 'quote', recordId: 'r1', draft: { status: 'draft' } })
    expect(typeof received!.setFieldAndCommit).toBe('function')
    // The provider wraps each op (ActionError unwrapping) — calls still reach the host's.
    received!.relationOps!.list('contact')
    expect(ops.list).toHaveBeenCalledWith('contact')
  })

  it('a handler calling setFieldAndCommit patches and commits via the passed-in callback', async () => {
    registerHeaderButtonAction({
      entity: 'quote',
      name: 'sale.confirmQuote',
      handler: async (ctx) => {
        await ctx.setFieldAndCommit({ status: 'confirmed' })
      },
    })
    const onFieldsCommit = vi.fn(async () => ({ id: 'r1', status: 'confirmed' }))
    render(
      <HeaderButtonContainer
        entity="quote"
        buttons={[confirmButton]}
        recordId="r1"
        draft={{ status: 'draft' }}
        onFieldsCommit={onFieldsCommit}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    await waitFor(() => expect(onFieldsCommit).toHaveBeenCalledWith({ status: 'confirmed' }))
  })

  it('shows an inline error when the handler rejects', async () => {
    registerHeaderButtonAction({
      entity: 'quote',
      name: 'sale.confirmQuote',
      handler: () => Promise.reject(new Error('boom')),
    })
    render(
      <HeaderButtonContainer
        entity="quote"
        buttons={[confirmButton]}
        recordId="r1"
        draft={{ status: 'draft' }}
        onFieldsCommit={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(await screen.findByText('Action failed.')).toBeInTheDocument()
  })

  describe('confirm and permission', () => {
    const closeButton: HeaderButtonDescriptor = {
      name: 'pos.closeSession',
      label: 'Close session',
      confirm: 'Really close?',
      permission: 'pos_session:pos_session:write',
    }
    const renderClose = () =>
      render(
        <HeaderButtonContainer entity="pos_session" buttons={[closeButton]} recordId="s1" draft={{}} onFieldsCommit={vi.fn()} />,
      )
    const seed = (permissions: string[]) =>
      useSessionStore.setState({ identity: { userId: 'u1', tenantId: 't1', roles: [], permissions } })
    afterEach(() => useSessionStore.setState({ identity: null }))

    it('hides the button without its permission', () => {
      seed(['pos_session:pos_session:read'])
      registerHeaderButtonAction({ entity: 'pos_session', name: 'pos.closeSession', handler: vi.fn() })
      const { container } = renderClose()
      expect(container).toBeEmptyDOMElement()
    })

    it('runs only after the confirmation, never on Cancel', async () => {
      seed(['pos_session:pos_session:write'])
      const handler = vi.fn()
      registerHeaderButtonAction({ entity: 'pos_session', name: 'pos.closeSession', handler })
      renderClose()
      fireEvent.click(screen.getByRole('button', { name: 'Close session' }))
      expect(screen.getByText('Really close?')).toBeInTheDocument()
      expect(handler).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      await waitFor(() => expect(screen.queryByText('Really close?')).not.toBeInTheDocument())
      expect(handler).not.toHaveBeenCalled()
      fireEvent.click(await screen.findByRole('button', { name: 'Close session' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }))
      await waitFor(() => expect(handler).toHaveBeenCalledTimes(1))
    })
  })

  describe('promptForm', () => {
    const payButton: HeaderButtonDescriptor = { name: 'accounting.registerPayment', label: 'Register payment' }
    it('opens an editable dialog seeded from initial and resolves the confirmed values', async () => {
      const answered = vi.fn()
      registerHeaderButtonAction({
        entity: 'account_move',
        name: 'accounting.registerPayment',
        handler: async (ctx) =>
          answered(
            await ctx.promptForm!({
              title: 'Register payment',
              initial: { amount: 120, method: 'transfer', reference: '' },
              fields: [
                { name: 'amount', label: 'Amount', type: 'number', required: true },
                { name: 'method', label: 'Method', type: 'selection', options: ['cash', 'transfer'], required: true },
                { name: 'reference', label: 'Reference', type: 'text' },
              ],
            }),
          ),
      })
      render(
        <HeaderButtonContainer entity="account_move" buttons={[payButton]} recordId="m1" draft={{}} onFieldsCommit={vi.fn()} />,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Register payment' }))
      const dialog = await screen.findByRole('dialog')
      expect(within(dialog).getByLabelText(/Amount/)).toHaveValue(120)
      fireEvent.change(within(dialog).getByLabelText(/Amount/), { target: { value: '75' } })
      fireEvent.change(within(dialog).getByLabelText('Reference'), { target: { value: 'PO-9' } })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }))
      await waitFor(() => expect(answered).toHaveBeenCalledWith({ amount: 75, method: 'transfer', reference: 'PO-9' }))
    })

    it('resolves null on Cancel', async () => {
      const answered = vi.fn()
      registerHeaderButtonAction({
        entity: 'account_move',
        name: 'accounting.registerPayment',
        handler: async (ctx) =>
          answered(
            await ctx.promptForm!({
              title: 'Register payment',
              fields: [{ name: 'amount', label: 'Amount', type: 'number', required: true }],
              initial: { amount: 10 },
            }),
          ),
      })
      render(
        <HeaderButtonContainer entity="account_move" buttons={[payButton]} recordId="m1" draft={{}} onFieldsCommit={vi.fn()} />,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Register payment' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
      await waitFor(() => expect(answered).toHaveBeenCalledWith(null))
    })
  })
})
