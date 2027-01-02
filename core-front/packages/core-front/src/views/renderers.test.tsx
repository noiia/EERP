import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'

// The flat list navigates to a record's form on row click via the App Router.
// mockPathname backs FormRenderer's own handleDelete (its own doc comment) —
// a plain mutable var a test can reassign before rendering, mirroring how
// pushMock is a plain shared mock every test already reads/clears.
const pushMock = vi.fn()
const prefetchMock = vi.fn()
let mockPathname = '/app/crm/c1'
let mockSearchParams: URLSearchParams | null = null
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock, prefetch: prefetchMock }),
  usePathname: () => mockPathname,
  useSearchParams: () => mockSearchParams,
}))

// WBS mode's renderer is lazy (lazy-widgets.tsx); the stub shows what it was handed.
vi.mock('./diagram/wbs-renderer', () => ({
  WbsRenderer: (p: { parentField: string; groupField?: string; boxFields?: unknown[]; hoursField?: string }) => (
    <div data-testid="wbs-renderer">{JSON.stringify([p.parentField, p.groupField, p.boxFields, p.hoursField])}</div>
  ),
}))
vi.mock('./diagram/pert-renderer', () => ({
  PertRenderer: (p: { dependencies: unknown; startField?: string; endField?: string; hoursField?: string; boxFields?: unknown[] }) => (
    <div data-testid="pert-renderer">{JSON.stringify([p.dependencies, p.startField, p.endField, p.hoursField, p.boxFields])}</div>
  ),
}))
vi.mock('./diagram/obs-renderer', () => ({
  ObsRenderer: (p: { projectId: string }) => <div data-testid="obs-renderer">{p.projectId}</div>,
}))
vi.mock('./risk/risk-renderer', () => ({
  RiskRenderer: (p: { projectId: string }) => <div data-testid="risk-renderer">{p.projectId}</div>,
}))
vi.mock('./insights/insights-renderer', () => ({
  InsightsRenderer: (p: { config: unknown; projectId: string }) => (
    <div data-testid="insights-renderer">{JSON.stringify([p.projectId, p.config])}</div>
  ),
}))
vi.mock('./matrix/matrix-renderer', () => ({
  MatrixRenderer: (p: { config: unknown; projectId: string }) => (
    <div data-testid="matrix-renderer">{JSON.stringify([p.projectId, p.config])}</div>
  ),
}))
import { ChatterOpsProvider, type ChatterMessageRecord, type ChatterOps } from './chatter-ops'
import { useBreadcrumbStore } from './breadcrumb-store'
import type { ViewDescriptor } from './descriptor'
import { GraphOpsProvider } from './graph-ops'
import { useListNavStore } from './list-nav-store'
import { moduleRegistry } from '../registry'
import { menuActionRegistry, registerMenuAction } from './menu-actions'
import { useRecordLabelStore } from './record-label-store'
import { RelationOpsProvider, type RelationOps, type RelationRecord } from './relation-ops'
import { CreateBar, EntityView, isWideFormDescriptor, newFormSeed } from './renderers'
import { useSessionStore, type Identity } from './session-store'
import { useUiStore } from './ui-store'
import { useUndoToastStore } from './undo-toast'
import type { EntityActions } from './stores'
import { ApiError } from '../api/errors'
import { setViewportWidth } from '../test/viewport'

function identityWith(permissions: string[]): Identity {
  return { userId: 'u1', tenantId: 't1', roles: ['tester'], permissions }
}

beforeEach(() => {
  pushMock.mockClear()
  mockPathname = '/app/crm/c1'
  mockSearchParams = null
  useSessionStore.setState({ identity: null })
  useUiStore.setState({ viewMode: {} })
  useRecordLabelStore.setState({ id: null, label: null })
  useListNavStore.setState({ nav: {} })
  useBreadcrumbStore.setState({ trail: [] })
  useUndoToastStore.setState({ pending: null })
})

interface Contact {
  id: string
  name: string
  parent_id?: string | null
}

const noopActions: EntityActions<Contact> = {
  create: vi.fn(async (b) => ({ id: 'x', name: '', ...b }) as Contact),
  update: vi.fn(async (id, b) => ({ id, name: '', ...b }) as Contact),
}

const formDescriptor: ViewDescriptor<Contact> = {
  entity: 'crm',
  viewType: 'form',
  fields: [{ name: 'name', label: 'Name', type: 'text' }],
}

describe('FormRenderer status breadcrumb', () => {
  interface Lead {
    id: string
    name: string
    status: string
  }
  const leadForm: ViewDescriptor<Lead> = {
    entity: 'crm',
    viewType: 'form',
    fields: [
      { name: 'name', label: 'Name', type: 'text' },
      { name: 'status', label: 'Status', type: 'selection', selection: { options: ['incoming', 'won', 'lost'] } },
    ],
    statusBar: { field: 'status', editable: true },
  }
  const lead: Lead = { id: 'l1', name: 'Ada', status: 'incoming' }
  function leadActions() {
    return {
      create: vi.fn(async (b: Partial<Lead>) => ({ id: 'new', name: '', status: 'incoming', ...b }) as Lead),
      update: vi.fn(async (id: string, b: Partial<Lead>) => ({ ...lead, ...b, id }) as Lead),
    }
  }

  it('an editable breadcrumb replaces the field in the body, and a click sets it and saves', async () => {
    useSessionStore.setState({ identity: identityWith(['crm:crm:write']) })
    const actions = leadActions()
    render(<EntityView descriptor={leadForm} initialData={[lead]} actions={actions} />)
    expect(screen.queryByRole('combobox', { name: 'Status' })).not.toBeInTheDocument() // no body dropdown
    fireEvent.click(screen.getByRole('button', { name: 'won', hidden: true }))
    await waitFor(() => expect(actions.update).toHaveBeenCalled())
    expect(actions.update.mock.calls[0][1]).toMatchObject({ status: 'won' })
    await waitFor(() => expect(screen.getByText('won').closest('[aria-current="step"]')).not.toBeNull())
  })

  it('commits exactly once when a permitted CRM step is picked', async () => {
    useSessionStore.setState({ identity: identityWith(['crm:crm:write']) })
    const actions = leadActions()
    render(<EntityView descriptor={leadForm} initialData={[lead]} actions={actions} />)
    fireEvent.click(screen.getByRole('button', { name: 'won', hidden: true }))
    await waitFor(() => expect(actions.update).toHaveBeenCalledTimes(1))
    expect(actions.update.mock.calls[0][1]).toMatchObject({ status: 'won' })
  })

  it('lists the admin override\'s steps', () => {
    useSessionStore.setState({ identity: identityWith(['crm:crm:write']) })
    render(
      <EntityView
        descriptor={leadForm}
        initialData={[lead]}
        actions={leadActions()}
        statusBarConfig={{ field: null, steps: ['incoming', 'won'] }}
      />,
    )
    expect(screen.getByRole('button', { name: 'won', hidden: true })).toBeInTheDocument()
    expect(screen.queryByText('lost')).not.toBeInTheDocument()
  })

  it('without the write permission the steps are not clickable', () => {
    useSessionStore.setState({ identity: identityWith(['crm:crm:read']) })
    render(<EntityView descriptor={leadForm} initialData={[lead]} actions={leadActions()} />)
    expect(screen.getByText('won')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'won', hidden: true })).not.toBeInTheDocument()
  })

  it('on an unsaved record a click only sets the draft', async () => {
    useSessionStore.setState({ identity: identityWith(['crm:crm:write']) })
    const actions = leadActions()
    render(<EntityView descriptor={leadForm} initialData={[]} actions={actions} />)
    fireEvent.click(screen.getByRole('button', { name: 'won', hidden: true }))
    await waitFor(() => expect(screen.getByText('won').closest('[aria-current="step"]')).not.toBeNull())
    expect(actions.create).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
  })

  it('a display-only breadcrumb (sale) keeps the field in the body', () => {
    useSessionStore.setState({ identity: identityWith(['crm:crm:write']) })
    render(
      <EntityView
        descriptor={{ ...leadForm, statusBar: { field: 'status' } }}
        initialData={[lead]}
        actions={leadActions()}
      />,
    )
    expect(screen.getByRole('combobox', { name: 'Status' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'won', hidden: true })).not.toBeInTheDocument()
  })
})

describe('stock movement toolbar priority', () => {
  interface StockMove {
    id: string
    note: string
    status: string
  }
  const planned = { visible: { field: 'status', op: 'eq', value: 'planned' } } as const
  const moveForm: ViewDescriptor<StockMove> = {
    entity: 'stock_move',
    viewType: 'form',
    fields: [
      { name: 'note', label: 'Note', type: 'text' },
      { name: 'status', label: 'Status', type: 'text' },
    ],
    headerButtons: [
      { name: 'warehouse.validateMove', label: 'Validate', states: planned },
      { name: 'warehouse.cancelMove', label: 'Cancel', variant: 'secondary', states: planned },
    ],
  }
  const move: StockMove = { id: 'm1', note: 'First', status: 'planned' }
  const moveActions = () => ({
    create: vi.fn(async (b: Partial<StockMove>) => ({ id: 'new', note: '', status: 'planned', ...b }) as StockMove),
    update: vi.fn(async (id: string, b: Partial<StockMove>) => ({ ...move, ...b, id }) as StockMove),
  })

  it('keeps Validate enabled and emphasized on a clean persisted planned movement', () => {
    useSessionStore.setState({ identity: identityWith(['stock_move:stock_move:write']) })
    render(<EntityView descriptor={moveForm} initialData={[move]} actions={moveActions()} />)
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    const validate = screen.getByRole('button', { name: 'Validate' })
    expect(validate).toBeEnabled()
    expect(validate.className).toContain('contained')
    expect(screen.getByRole('button', { name: 'Cancel' }).className).toContain('outlined')
    expect(screen.getByRole('button', { name: 'Options' })).toBeDisabled()
  })

  it('keeps Validate enabled but demotes it to outlined after a draft edit, and restores emphasis on Reset', () => {
    useSessionStore.setState({ identity: identityWith(['stock_move:stock_move:write']) })
    render(<EntityView descriptor={moveForm} initialData={[move]} actions={moveActions()} />)
    fireEvent.change(screen.getByPlaceholderText('Note'), { target: { value: 'Edited' } })
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
    const validate = screen.getByRole('button', { name: 'Validate' })
    expect(validate).toBeEnabled()
    expect(validate.className).toContain('outlined')
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Validate' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Validate' }).className).toContain('contained')
  })

  it('saves exactly once and restores workflow emphasis once the save settles', async () => {
    useSessionStore.setState({ identity: identityWith(['stock_move:stock_move:write']) })
    const actions = moveActions()
    render(<EntityView descriptor={moveForm} initialData={[move]} actions={actions} />)
    fireEvent.change(screen.getByPlaceholderText('Note'), { target: { value: 'Edited' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(actions.update).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled())
    expect(screen.getByRole('button', { name: 'Validate' }).className).toContain('contained')
  })

  it('does not pass Save priority on a read-only descriptor', () => {
    useSessionStore.setState({ identity: identityWith(['stock_move:stock_move:write']) })
    render(<EntityView descriptor={{ ...moveForm, readOnly: true }} initialData={[move]} actions={moveActions()} />)
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Validate' }).className).toContain('contained')
  })
})

describe('form context (ViewDescriptor.formContext)', () => {
  const descriptor: ViewDescriptor<Contact> = {
    entity: 'product',
    viewType: 'form',
    fields: [
      { name: 'name', label: 'Name', type: 'text' },
      {
        name: 'reference',
        label: 'Reference',
        type: 'text',
        states: { readOnly: { field: 'context.auto_reference', op: 'eq', value: true } },
      },
    ],
  }

  it.each([
    [{ auto_reference: true }, true],
    [{ auto_reference: false }, false],
    [undefined, false],
  ])('context %o makes the field read-only: %s', (formContext, disabled) => {
    render(<EntityView descriptor={descriptor} initialData={[{ id: 'p1', name: 'Desk' }]} actions={noopActions} formContext={formContext} />)
    expect((screen.getByLabelText('Reference') as HTMLInputElement).disabled).toBe(disabled)
  })

  it('never puts the context into the record it saves', async () => {
    const update = vi.fn(async (id: string, b: Partial<Contact>) => ({ id, name: '', ...b }) as Contact)
    render(
      <EntityView
        descriptor={descriptor}
        initialData={[{ id: 'p1', name: 'Desk' }]}
        actions={{ create: vi.fn(), update }}
        formContext={{ auto_reference: true }}
      />,
    )
    fireEvent.change(screen.getByPlaceholderText('Name'), { target: { value: 'Chair' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(update).toHaveBeenCalled())
    expect(Object.keys(update.mock.calls[0][1] as object).some((k) => k.startsWith('context.') || k === 'auto_reference')).toBe(false)
  })
})

describe('form ?link= after a create', () => {
  it('points the named record at the new one once created, and never on an edit', async () => {
    const update = vi.fn(async () => ({ id: 't1' }))
    const ops = { list: vi.fn(async () => []), get: vi.fn(), create: vi.fn(), remove: vi.fn(), update } as unknown as RelationOps
    mockSearchParams = new URLSearchParams('link=project_task:t1:milestone_id')
    const create = vi.fn(async (b: Partial<Contact>) => ({ id: 'm9', name: '', ...b }) as Contact)
    render(
      <RelationOpsProvider ops={ops}>
        <EntityView descriptor={formDescriptor} initialData={[]} actions={{ create, update: vi.fn() }} />
      </RelationOpsProvider>,
    )
    fireEvent.change(screen.getByPlaceholderText('Name'), { target: { value: 'Go live' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith('project_task', 't1', { milestone_id: 'm9' }))
    fireEvent.change(screen.getByPlaceholderText('Name'), { target: { value: 'Go live 2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeDefined())
    expect(update).toHaveBeenCalledTimes(1)
  })
})

describe('banners above the view', () => {
  it('a failed save shows its error banner between the toolbar and the form, not in it', async () => {
    const actions: EntityActions<Contact> = {
      create: vi.fn(),
      update: vi.fn(async () => {
        throw new ApiError({ code: 'CONFLICT', message: 'Name already taken', status: 409, requestId: 'r1' })
      }),
    }
    const { container } = render(
      <EntityView descriptor={formDescriptor} initialData={[{ id: 'c1', name: 'Ada' }]} actions={actions} />,
    )
    fireEvent.change(screen.getByPlaceholderText('Name'), { target: { value: 'Bob' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    const banner = await screen.findByRole('alert')
    expect(banner).toHaveTextContent('Name already taken')
    const slot = container.querySelector('[data-banner-slot]')!
    expect(slot).toContainElement(banner)
    // The slot comes before the form's card in the page.
    const card = screen.getByPlaceholderText('Name').closest('.MuiCard-root')!
    expect(slot.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('a dashboard warns above its tiles when some counts could not be loaded', () => {
    const { container } = render(
      <EntityView
        descriptor={{ ...formDescriptor, viewType: 'dashboard' }}
        initialData={[]}
        actions={noopActions}
        widgets={[
          { id: 'a', title: 'Contacts', count: 3 },
          { id: 'b', title: 'Leads', count: null },
        ]}
      />,
    )
    const banner = screen.getByRole('alert')
    expect(banner).toHaveTextContent('Some counts could not be loaded: Leads')
    expect(container.querySelector('[data-banner-slot]')).toContainElement(banner)
  })
})

describe('field error navigation on a failed save', () => {
  interface Tabbed {
    id: string
    name: string
    secret: string
  }
  const tabbedForm: ViewDescriptor<Tabbed> = {
    entity: 'crm',
    viewType: 'form',
    fields: [
      { name: 'name', label: 'Name', type: 'text' },
      // Not client-required: the failure comes from the server's
      // VALIDATION_ERROR, past native validation and requiredMissing.
      { name: 'secret', label: 'Secret', type: 'text' },
    ],
    layout: [
      {
        kind: 'notebook',
        children: [
          { kind: 'page', title: 'First', children: [{ kind: 'field', name: 'name' }] },
          { kind: 'page', title: 'Second', children: [{ kind: 'field', name: 'secret' }] },
        ],
      },
    ],
  }
  const record: Tabbed = { id: 't1', name: 'Ada', secret: '' }

  it('a failed save reveals the second tab once and focuses its first fixable field', async () => {
    const update = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiError({ code: 'VALIDATION_ERROR', message: 'missing required fields: secret', status: 422, fields: ['secret'] }),
      )
      .mockResolvedValueOnce({ ...record, name: 'Bob', secret: 'fixed' })
    render(
      <EntityView
        descriptor={tabbedForm}
        initialData={[record]}
        actions={{ create: vi.fn(), update }}
      />,
    )
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Bob' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    const input = await screen.findByLabelText('Secret')
    await waitFor(() => expect(input).toHaveFocus())
    expect(screen.getByRole('tab', { name: 'Second' })).toHaveAttribute('aria-selected', 'true')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAccessibleDescription()
    expect(update).toHaveBeenCalledTimes(1)
    // Correct the draft and retry: the feedback clears through the save lifecycle.
    fireEvent.change(input, { target: { value: 'fixed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(input).not.toHaveAttribute('aria-invalid', 'true')
  })

  it('a hidden-only validation error focuses the summary and never exposes the hidden field', async () => {
    const hiddenForm: ViewDescriptor<Tabbed> = {
      ...tabbedForm,
      fields: [
        { name: 'name', label: 'Name', type: 'text' },
        { name: 'secret', label: 'Secret', type: 'text', required: true, invisible: true },
      ],
    }
    const update = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiError({ code: 'VALIDATION_ERROR', message: 'missing required fields: secret', status: 422, fields: ['secret'] }),
      )
      .mockResolvedValueOnce({ ...record, name: 'Bob' })
    render(
      <EntityView
        descriptor={hiddenForm}
        initialData={[record]}
        actions={{ create: vi.fn(), update }}
      />,
    )
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Bob' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    const alert = await screen.findByRole('alert')
    await waitFor(() => expect(alert).toHaveFocus())
    expect(screen.queryByLabelText('Secret')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Name')).not.toHaveFocus()
    expect(update).toHaveBeenCalledTimes(1)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Bob again' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })
})

describe('EntityView', () => {
  it('renders an error alert with the code and request id, no renderer', () => {
    render(
      <EntityView
        descriptor={formDescriptor}
        initialData={[]}
        actions={noopActions}
        error={{ code: 'FORBIDDEN', message: 'nope', requestId: '01J-req' }}
      />,
    )
    expect(screen.getByText('FORBIDDEN')).toBeInTheDocument()
    expect(screen.getByText('nope')).toBeInTheDocument()
    expect(screen.getByText(/01J-req/)).toBeInTheDocument()
    // The form's Save button must not render when the view short-circuits to the error.
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument()
  })

  it('renders the form for viewType "form" with Save disabled until a field changes', () => {
    render(<EntityView descriptor={formDescriptor} initialData={[]} actions={noopActions} />)

    const save = screen.getByRole('button', { name: 'Save' })
    expect(save).toBeDisabled()

    // 'name' is the only text field, so the default form anatomy renders it
    // as the big TITLE field (placeholder label, not a boxed one) —
    // docs/roadmaps/responsive-displays.md, Phase 3.
    fireEvent.change(screen.getByPlaceholderText('Name'), { target: { value: 'Ada' } })
    expect(save).toBeEnabled()
  })

  it('centers a simple un-layouted form descriptor at 820px when chatter is absent', () => {
    render(<EntityView descriptor={formDescriptor} initialData={[]} actions={noopActions} />)
    const form = document.querySelector('form')
    expect(form).not.toBeNull()
    expect(form).toHaveStyle({
      maxWidth: '820px',
      width: '100%',
      marginLeft: 'auto',
      marginRight: 'auto',
    })
  })

  it('centers a read-only simple un-layouted form at 820px with no Save or Reset (denied edit)', () => {
    render(
      <EntityView descriptor={{ ...formDescriptor, readOnly: true }} initialData={[]} actions={noopActions} />,
    )
    const form = document.querySelector('form')
    expect(form).not.toBeNull()
    expect(form).toHaveStyle({
      maxWidth: '820px',
      width: '100%',
      marginLeft: 'auto',
      marginRight: 'auto',
    })
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reset' })).not.toBeInTheDocument()
  })

  describe('adaptive width centering', () => {
    const simpleForm: ViewDescriptor<Contact & { email: string }> = {
      entity: 'crm',
      viewType: 'form',
      fields: [
        { name: 'name', label: 'Name', type: 'text' },
        { name: 'email', label: 'Email', type: 'text' },
      ],
      layout: [
        {
          kind: 'group',
          columns: 1,
          children: [
            { kind: 'field', name: 'name' },
            { kind: 'field', name: 'email' },
          ],
        },
      ],
    }

    it('isWideFormDescriptor detects simple vs wide forms', () => {
      expect(isWideFormDescriptor(simpleForm, false)).toBe(false)
      expect(isWideFormDescriptor(simpleForm, true)).toBe(true)

      expect(
        isWideFormDescriptor(
          {
            ...simpleForm,
            layout: [
              {
                kind: 'notebook',
                children: [{ kind: 'page', title: 'Main', children: [{ kind: 'field', name: 'name' }] }],
              },
            ],
          },
          false,
        ),
      ).toBe(true)

      expect(
        isWideFormDescriptor(
          {
            ...simpleForm,
            layout: [
              {
                kind: 'group',
                columns: 2,
                children: [
                  { kind: 'field', name: 'name' },
                  { kind: 'field', name: 'email' },
                ],
              },
            ],
          },
          false,
        ),
      ).toBe(true)

      expect(
        isWideFormDescriptor(
          {
            ...simpleForm,
            fields: [
              ...simpleForm.fields,
              { name: 'lines', type: 'relation', relation: { entity: 'line', kind: 'one2many', inverseField: 'crm_id' } },
            ],
          },
          false,
        ),
      ).toBe(true)

      expect(
        isWideFormDescriptor(
          {
            ...simpleForm,
            fields: [
              ...simpleForm.fields,
              { name: 'tags', type: 'relation', relation: { entity: 'tag', kind: 'many2many', via: 'crm_tag' } },
            ],
          },
          false,
        ),
      ).toBe(true)

      expect(
        isWideFormDescriptor(
          {
            ...simpleForm,
            fields: [...simpleForm.fields, { name: 'loc', type: 'geo' }],
          },
          false,
        ),
      ).toBe(true)

      for (const widget of ['table', 'html', 'code', 'carousel', 'dependencies', 'mindmap', 'summary']) {
        expect(
          isWideFormDescriptor(
            {
              ...simpleForm,
              fields: [...simpleForm.fields, { name: 'extra', type: 'text', widget }],
            },
            false,
          ),
        ).toBe(true)
      }

      expect(
        isWideFormDescriptor(
          {
            ...simpleForm,
            fields: [...simpleForm.fields, { name: 'extra', type: 'text', widget: 'relation-summary' }],
          },
          false,
        ),
      ).toBe(false)

      const unlayouted = (fields: ViewDescriptor<Record<string, unknown>>['fields']): ViewDescriptor<Record<string, unknown>> => ({
        entity: 'crm',
        viewType: 'form',
        fields,
      })

      expect(
        isWideFormDescriptor(
          unlayouted(Array.from({ length: 6 }, (_, i) => ({ name: `f${i}`, type: 'text' as const }))),
          false,
        ),
      ).toBe(false)

      expect(
        isWideFormDescriptor(
          unlayouted(Array.from({ length: 7 }, (_, i) => ({ name: `f${i}`, type: 'text' as const }))),
          false,
        ),
      ).toBe(true)

      expect(
        isWideFormDescriptor(
          unlayouted([
            { name: 'name', type: 'text' },
            { name: 'notes', type: 'text', widget: 'long' },
          ]),
          false,
        ),
      ).toBe(true)
    })

    it('centers a simple single-column form at 820px when chatter is absent', () => {
      render(
        <EntityView
          descriptor={simpleForm}
          initialData={[]}
          actions={noopActions as unknown as EntityActions<Contact & { email: string }>}
          chatterVisible={false}
        />,
      )
      const form = document.querySelector('form')
      expect(form).not.toBeNull()
      expect(form).toHaveStyle({
        maxWidth: '820px',
        width: '100%',
        marginLeft: 'auto',
        marginRight: 'auto',
      })
    })

    it('keeps multi-column, notebook and chatter forms at maxWidth 100%', () => {
      const { rerender } = render(
        <EntityView
          descriptor={{
            ...simpleForm,
            layout: [
              {
                kind: 'group',
                columns: 2,
                children: [
                  { kind: 'field', name: 'name' },
                  { kind: 'field', name: 'email' },
                ],
              },
            ],
          }}
          initialData={[]}
          actions={noopActions as unknown as EntityActions<Contact & { email: string }>}
          chatterVisible={false}
        />,
      )
      expect(document.querySelector('form')).toHaveStyle({ maxWidth: '100%', width: '100%' })

      rerender(
        <EntityView
          descriptor={{
            ...simpleForm,
            layout: [
              {
                kind: 'notebook',
                children: [{ kind: 'page', title: 'Main', children: [{ kind: 'field', name: 'name' }] }],
              },
            ],
          }}
          initialData={[]}
          actions={noopActions as unknown as EntityActions<Contact & { email: string }>}
          chatterVisible={false}
        />,
      )
      expect(document.querySelector('form')).toHaveStyle({ maxWidth: '100%', width: '100%' })

      const ops: ChatterOps = {
        list: vi.fn(async () => []),
        create: vi.fn(async () => ({ id: 'm1', authorId: 'u1', author: 'Ada', kind: 'message' as const, body: '', createdAt: '' })),
      }
      rerender(
        <ChatterOpsProvider ops={ops}>
          <EntityView
            descriptor={simpleForm}
            initialData={[]}
            actions={noopActions as unknown as EntityActions<Contact & { email: string }>}
            chatterVisible
          />
        </ChatterOpsProvider>,
      )
      expect(document.querySelector('form')).toHaveStyle({ maxWidth: '100%', width: '100%' })
    })

    it('caps DashboardRenderer at 1080px centered', () => {
      const dashDescriptor: ViewDescriptor<Contact> = { ...formDescriptor, viewType: 'dashboard' }
      const { container } = render(
        <EntityView
          descriptor={dashDescriptor}
          initialData={[]}
          actions={noopActions}
          widgets={[{ id: 'w1', title: 'Contacts', href: '/crm/list', count: 12 }]}
        />,
      )
      expect(container.firstElementChild).toHaveStyle({
        maxWidth: '1080px',
        width: '100%',
        marginLeft: 'auto',
        marginRight: 'auto',
      })
    })
  })

  it('reports the record\'s title-field value to record-label-store, for the shell breadcrumb', async () => {
    render(
      <EntityView
        descriptor={formDescriptor}
        initialData={[{ id: 'c1', name: 'Ada Lovelace' }]}
        actions={noopActions}
      />,
    )
    await waitFor(() =>
      expect(useRecordLabelStore.getState()).toMatchObject({ id: 'c1', label: 'Ada Lovelace' }),
    )

    // Live: an edit to the title field itself updates the reported label too.
    fireEvent.change(screen.getByPlaceholderText('Name'), { target: { value: 'Ada' } })
    await waitFor(() => expect(useRecordLabelStore.getState().label).toBe('Ada'))
  })

  it('does not report a label for a brand-new record (no id yet)', () => {
    render(<EntityView descriptor={formDescriptor} initialData={[]} actions={noopActions} />)
    expect(useRecordLabelStore.getState()).toEqual({ id: null, label: null, setLabel: expect.any(Function) })
  })

  it('threads the pictureSize prop down to a boolean/picture field (Settings -> Apps override)', async () => {
    const pictureDescriptor: ViewDescriptor<Contact> = {
      entity: 'crm',
      viewType: 'form',
      fields: [
        { name: 'name', label: 'Name', type: 'text' },
        { name: 'photo', label: 'Photo', type: 'boolean', widget: 'picture' },
      ],
    }
    render(
      <EntityView
        descriptor={pictureDescriptor}
        initialData={[{ id: 'c1', name: 'Ada' }]}
        actions={noopActions}
        pictureSize={{ width: 300, height: 300 }}
      />,
    )
    const placeholder = await screen.findByTestId('picture-tile')
    expect(placeholder).toHaveStyle({ width: '300px', height: '300px' })
  })

  // docs/roadmaps/app-store.md, Phase 2: readOnly never blocks a commit — it
  // just means that ONE field can't be the thing that makes the form dirty.
  it('a readOnly field never blocks commit: editing another field alone enables Save and commits cleanly', async () => {
    interface ModuleRecord {
      id: string
      display_name: string
      version: string
    }
    const update = vi.fn(
      async (id: string, body: Partial<ModuleRecord>) => ({ id, ...body }) as ModuleRecord,
    )
    const actions: EntityActions<ModuleRecord> = {
      create: vi.fn(async (b) => b as ModuleRecord),
      update,
    }
    const descriptor: ViewDescriptor<ModuleRecord> = {
      entity: 'modules',
      viewType: 'form',
      fields: [
        { name: 'display_name', label: 'Display name', type: 'text' },
        { name: 'version', label: 'Version', type: 'text', readOnly: true },
      ],
    }
    render(
      <EntityView
        descriptor={descriptor}
        initialData={[{ id: 'crm', display_name: 'CRM', version: '0.0.1' }]}
        actions={actions}
      />,
    )

    const version = screen.getByLabelText('Version')
    expect(version).toBeDisabled()
    expect(version).toHaveValue('0.0.1')

    const save = screen.getByRole('button', { name: 'Save' })
    expect(save).toBeDisabled()

    // 'display_name' is the only non-readOnly text field, so it becomes the
    // synthesized title field (placeholder-labeled) — same anatomy rule as
    // the test above.
    fireEvent.change(screen.getByPlaceholderText('Display name'), { target: { value: 'CRM v2' } })
    expect(save).toBeEnabled()
    fireEvent.click(save)

    // The commit sends the WHOLE draft (readOnly doesn't strip a field from
    // the payload, only from editing) — version round-trips UNCHANGED,
    // because nothing ever touched it.
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith('crm', {
        id: 'crm',
        display_name: 'CRM v2',
        version: '0.0.1',
      }),
    )
  })

  it('an explicit layout groups/reorders the form — normalizeLayout drives it, not fields declaration order', () => {
    const laidOut: ViewDescriptor<Contact & { email: string }> = {
      entity: 'crm',
      viewType: 'form',
      // Declared name-then-email...
      fields: [
        { name: 'name', label: 'Name', type: 'text' },
        { name: 'email', label: 'Email', type: 'text' },
      ],
      // ...but the layout puts email first, inside a titled section.
      layout: [
        {
          kind: 'section',
          title: 'Contact',
          children: [{ kind: 'field', name: 'email' }, { kind: 'field', name: 'name' }],
        },
      ],
    }
    render(
      <EntityView
        descriptor={laidOut}
        initialData={[]}
        actions={noopActions as unknown as EntityActions<Contact & { email: string }>}
      />,
    )
    expect(screen.getByText('Contact')).toBeInTheDocument()
    const inputs = screen.getAllByRole('textbox')
    expect(inputs[0]).toBe(screen.getByLabelText('Email'))
    expect(inputs[1]).toBe(screen.getByLabelText('Name'))
  })

  it('offers Reset once dirty, and resetting re-disables Save', () => {
    render(<EntityView descriptor={formDescriptor} initialData={[]} actions={noopActions} />)

    const save = screen.getByRole('button', { name: 'Save' })
    const reset = screen.getByRole('button', { name: 'Reset' })
    expect(reset).toBeDisabled()

    fireEvent.change(screen.getByPlaceholderText('Name'), { target: { value: 'Ada' } })
    expect(reset).toBeEnabled()
    expect(save).toBeEnabled()

    fireEvent.click(reset)
    expect(save).toBeDisabled()
    expect(reset).toBeDisabled()
  })

  it('the Save button keeps an explicit accessible name regardless of the CSS-hidden label below mobileBreakpoint', () => {
    render(<EntityView descriptor={formDescriptor} initialData={[]} actions={noopActions} />)
    const save = screen.getByRole('button', { name: 'Save' })
    // The icon renders unconditionally (idle state); the text label is a
    // real DOM child too (CSS decides visibility per breakpoint, tested
    // manually — jsdom has no real viewport), and aria-label carries the
    // accessible name independent of either.
    expect(save).toHaveAttribute('aria-label', 'Save')
    expect(save).toHaveTextContent('Save')
    expect(save.querySelector('svg[data-icon="floppy-disk"]')).toBeInTheDocument()
  })

  it('renders a flat grid for a "tree" view with no hierarchy', () => {
    const treeDescriptor: ViewDescriptor<Contact> = { ...formDescriptor, viewType: 'tree' }
    render(
      <EntityView
        descriptor={treeDescriptor}
        initialData={[{ id: '1', name: 'Ada' }]}
        actions={noopActions}
      />,
    )
    expect(screen.getByRole('grid')).toBeInTheDocument()
    expect(screen.getByText('Ada')).toBeInTheDocument()
  })

  describe('inline edit (inlineEditFields)', () => {
    interface TaxRow { id: string; name: string; rank: number }
    const taxDescriptor = (): ViewDescriptor<TaxRow> => ({
      entity: 'sale_tax',
      viewType: 'tree',
      fields: [
        { name: 'name', label: 'Name', type: 'text' },
        { name: 'rank', label: 'Rank', type: 'number', widget: 'int' },
      ],
      inlineEditFields: ['rank'],
    })
    const taxActions = (update: ReturnType<typeof vi.fn>) =>
      ({ create: vi.fn(), update }) as unknown as EntityActions<TaxRow>
    const rankCell = () => document.querySelector('.MuiDataGrid-row [data-field="rank"]') as HTMLElement

    it('edits a number cell and calls update with the new value', async () => {
      useSessionStore.setState({ identity: identityWith(['sale_tax:sale_tax:write']) })
      const update = vi.fn(async (id: string, b: Partial<TaxRow>) => ({ id, name: 'VAT', ...b }) as TaxRow)
      render(<EntityView descriptor={taxDescriptor()} initialData={[{ id: 't1', name: 'VAT', rank: 0 }]} actions={taxActions(update)} />)
      fireEvent.doubleClick(rankCell())
      const input = await waitFor(() => { const el = rankCell().querySelector('input'); if (!el) throw new Error('no grid input'); return el as HTMLInputElement })
      fireEvent.change(input, { target: { value: '2' } })
      fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })
      await waitFor(() => expect(update).toHaveBeenCalledWith('t1', { rank: 2 }))
      expect(screen.getByText('2')).toBeInTheDocument()
    })

    it('is not editable without the write permission', async () => {
      useSessionStore.setState({ identity: identityWith(['sale_tax:sale_tax:read']) })
      const update = vi.fn()
      render(<EntityView descriptor={taxDescriptor()} initialData={[{ id: 't1', name: 'VAT', rank: 0 }]} actions={taxActions(update)} />)
      fireEvent.doubleClick(rankCell())
      expect(rankCell().querySelector('input')).toBeNull()
      expect(update).not.toHaveBeenCalled()
    })

    it('ignores an empty edit', async () => {
      useSessionStore.setState({ identity: identityWith(['sale_tax:sale_tax:write']) })
      const update = vi.fn(async (id: string, b: Partial<TaxRow>) => ({ id, name: 'VAT', ...b }) as TaxRow)
      render(<EntityView descriptor={taxDescriptor()} initialData={[{ id: 't1', name: 'VAT', rank: 1 }]} actions={taxActions(update)} />)
      fireEvent.doubleClick(rankCell())
      const input = await waitFor(() => { const el = rankCell().querySelector('input'); if (!el) throw new Error('no grid input'); return el as HTMLInputElement })
      fireEvent.change(input, { target: { value: '' } })
      fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })
      expect(update).not.toHaveBeenCalled()
    })

    it('a rejected update shows the error and restores the old value', async () => {
      useSessionStore.setState({ identity: identityWith(['sale_tax:sale_tax:write']) })
      const update = vi.fn(async () => { throw new Error('read only') })
      render(<EntityView descriptor={taxDescriptor()} initialData={[{ id: 't1', name: 'VAT', rank: 1 }]} actions={taxActions(update)} />)
      fireEvent.doubleClick(rankCell())
      const input = await waitFor(() => { const el = rankCell().querySelector('input'); if (!el) throw new Error('no grid input'); return el as HTMLInputElement })
      fireEvent.change(input, { target: { value: '3' } })
      fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })
      await waitFor(() => expect(update).toHaveBeenCalledWith('t1', { rank: 3 }))
      expect(await screen.findByText('read only')).toBeInTheDocument()
      fireEvent.keyDown(rankCell().querySelector('input')!, { key: 'Escape', code: 'Escape' })
      await waitFor(() => expect(rankCell().textContent).toBe('1'))
    })
  })

  it('the order column shows "<order> - <name>"', () => {
    type Row = { id: string; name: string; wbs_number: string }
    const tasks: ViewDescriptor<Row> = {
      entity: 'project_task',
      viewType: 'tree',
      fields: [
        { name: 'wbs_number', label: 'Order', type: 'text' },
        { name: 'name', label: 'Name', type: 'text' },
      ],
      viewModeDefaults: { wbsOrderField: 'wbs_number' },
    }
    render(<EntityView descriptor={tasks} initialData={[{ id: '1', name: 'Design', wbs_number: '1.2' }]} actions={noopActions as unknown as EntityActions<Row>} />)
    expect(screen.getByText('1.2 - Design')).toBeInTheDocument()
  })

  it('a text/color column shows a swatch beside the hex, and leaves a non-color value as plain text', () => {
    type Group = { id: string; name: string; color: string }
    const groups: ViewDescriptor<Group> = {
      entity: 'project_color',
      viewType: 'tree',
      fields: [
        { name: 'name', label: 'Name', type: 'text' },
        { name: 'color', label: 'Color', type: 'text', widget: 'color' },
      ],
    }
    render(
      <EntityView
        descriptor={groups}
        initialData={[
          { id: '1', name: 'Red', color: '#ff0000' },
          { id: '2', name: 'Odd', color: 'not-a-color' },
        ]}
        actions={noopActions as unknown as EntityActions<Group>}
      />,
    )
    const cell = screen.getByText('#ff0000')
    expect(cell.parentElement!.querySelector<HTMLElement>('[data-testid="color-dot"]')!.style.background).toBe('rgb(255, 0, 0)')
    expect(screen.getByText('not-a-color').parentElement!.querySelector('[data-testid="color-dot"]')).toBeNull()
  })

  it("rounds a money column to the currency's digits, the exact value on hover", () => {
    type Line = { id: string; name: string; total: number }
    const lines: ViewDescriptor<Line> = {
      entity: 'sale_line',
      viewType: 'tree',
      fields: [
        { name: 'name', label: 'Name', type: 'text' },
        { name: 'total', label: 'Total', type: 'number', widget: 'monetary' },
      ],
    }
    render(
      <EntityView
        descriptor={lines}
        initialData={[{ id: '1', name: 'A', total: 12.345 }, { id: '2', name: 'B', total: 3 }]}
        actions={noopActions as unknown as EntityActions<Line>}
      />,
    )
    expect(screen.getByText('12.35')).toHaveAttribute('title', '12.345')
    expect(screen.getByText('3.00')).not.toHaveAttribute('title')
  })

  it('server-pages a list: footer counts every row and a page change fetches that page', async () => {
    const treeDescriptor: ViewDescriptor<Contact> = { ...formDescriptor, viewType: 'tree' }
    const firstPage = Array.from({ length: 20 }, (_, i) => ({ id: String(i), name: `Row ${i}` }))
    const listPage = vi.fn(async () => ({ records: [{ id: 'p2', name: 'Second page row' }], total: 100_001 }))
    const ops: RelationOps = { list: vi.fn(), get: vi.fn(), create: vi.fn(), remove: vi.fn(), listPage }
    render(
      <RelationOpsProvider ops={ops}>
        <EntityView descriptor={treeDescriptor} initialData={firstPage} recordTotal={100_001} actions={noopActions} />
      </RelationOpsProvider>,
    )
    // The seeded first page is reused — no request until the user pages.
    expect(screen.getByText(/1–20 of 100,?001/)).toBeInTheDocument()
    expect(listPage).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: /next page/i }))
    await waitFor(() => expect(screen.getByText('Second page row')).toBeInTheDocument())
    expect(listPage).toHaveBeenCalledWith('crm', expect.objectContaining({ page: 2, pageSize: 20 }))
  })

  it('sorts a server-paged list over every row and keeps the sort in the URL', async () => {
    const treeDescriptor: ViewDescriptor<Contact> = { ...formDescriptor, viewType: 'tree' }
    const listPage = vi.fn(async () => ({ records: [{ id: 'z', name: 'Aardvark' }], total: 98_000 }))
    const ops: RelationOps = { list: vi.fn(), get: vi.fn(), create: vi.fn(), remove: vi.fn(), listPage }
    render(
      <RelationOpsProvider ops={ops}>
        <EntityView descriptor={treeDescriptor} initialData={[{ id: '1', name: 'Row 1' }]} recordTotal={98_000} actions={noopActions} />
      </RelationOpsProvider>,
    )
    fireEvent.click(screen.getByRole('columnheader', { name: /name/i }).querySelector('.MuiDataGrid-columnHeaderTitleContainer')!)
    await waitFor(() => expect(screen.getByText('Aardvark')).toBeInTheDocument())
    expect(listPage).toHaveBeenCalledWith('crm', expect.objectContaining({ order: 'name', page: 1 }))
    expect(window.location.search).toContain('order=name')
    window.history.replaceState(null, '', window.location.pathname)
  })

  it('navigates to the record form on row click when the descriptor sets formPath', () => {
    const treeDescriptor: ViewDescriptor<Contact> = {
      ...formDescriptor,
      viewType: 'tree',
      formPath: '/crm/:id',
    }
    render(
      <EntityView
        descriptor={treeDescriptor}
        initialData={[{ id: '42', name: 'Ada' }]}
        actions={noopActions}
      />,
    )
    fireEvent.click(screen.getByText('Ada'))
    expect(pushMock).toHaveBeenCalledWith('/app/crm/42')
  })

  it('keeps rows inert when the descriptor has no formPath', () => {
    const treeDescriptor: ViewDescriptor<Contact> = { ...formDescriptor, viewType: 'tree' }
    render(
      <EntityView
        descriptor={treeDescriptor}
        initialData={[{ id: '42', name: 'Ada' }]}
        actions={noopActions}
      />,
    )
    fireEvent.click(screen.getByText('Ada'))
    expect(pushMock).not.toHaveBeenCalled()
  })

  describe('keyboard activation, selection and numeric columns', () => {
    interface LeadRow {
      id: string
      name: string
      status: string
      total: number
    }
    // Custom order: status first, identifying name second (variant 'title'),
    // numeric total last. Identifying must be name, not the first column.
    const crmList: ViewDescriptor<LeadRow> = {
      entity: 'crm',
      viewType: 'tree',
      formPath: '/crm/:id',
      fields: [
        { name: 'status', label: 'Status', type: 'selection', selection: { options: ['incoming', 'won'] } },
        { name: 'name', label: 'Name', type: 'text' },
        { name: 'total', label: 'Total', type: 'number' },
      ],
      layout: [
        {
          kind: 'group',
          children: [
            { kind: 'field', name: 'status' },
            { kind: 'field', name: 'name', variant: 'title' },
            { kind: 'field', name: 'total' },
          ],
        },
      ],
    }
    const rows: LeadRow[] = [
      { id: 'c1', name: 'Ada', status: 'incoming', total: 9876543210.5 },
      { id: 'c2', name: 'Grace', status: 'won', total: 42 },
    ]
    const cell = (rowId: string, field: string) =>
      document.querySelector<HTMLElement>(`.MuiDataGrid-row[data-id="${rowId}"] .MuiDataGrid-cell[data-field="${field}"]`)!

    it('checkbox click selects only; Enter on the identifying cell opens one record', () => {
      render(<EntityView descriptor={crmList} initialData={rows} actions={noopActions as unknown as EntityActions<LeadRow>} />)
      const row = document.querySelector<HTMLElement>('.MuiDataGrid-row[data-id="c1"]')!
      fireEvent.click(within(row).getByRole('checkbox'))
      expect(pushMock).not.toHaveBeenCalled()
      expect(row.classList.contains('Mui-selected')).toBe(true)

      fireEvent.keyDown(cell('c1', 'name'), { key: 'Space' })
      expect(pushMock).not.toHaveBeenCalled()

      fireEvent.keyDown(cell('c1', 'name'), { key: 'Enter' })
      expect(pushMock).toHaveBeenCalledTimes(1)
      expect(pushMock).toHaveBeenCalledWith('/app/crm/c1')
    })

    it('row click: clicking a non-identifying cell opens the record', () => {
      render(<EntityView descriptor={crmList} initialData={rows} actions={noopActions as unknown as EntityActions<LeadRow>} />)
      fireEvent.click(cell('c1', 'total'))
      expect(pushMock).toHaveBeenCalledTimes(1)
      expect(pushMock).toHaveBeenCalledWith('/app/crm/c1')
    })

    it('row click: clicking the identifying link opens the record only once', () => {
      render(<EntityView descriptor={crmList} initialData={rows} actions={noopActions as unknown as EntityActions<LeadRow>} />)
      fireEvent.click(screen.getByRole('link', { name: 'Ada' }))
      expect(pushMock).toHaveBeenCalledTimes(1)
      expect(pushMock).toHaveBeenCalledWith('/app/crm/c1')
    })

    it('row click: clicking the selection checkbox cell does not navigate', () => {
      render(<EntityView descriptor={crmList} initialData={rows} actions={noopActions as unknown as EntityActions<LeadRow>} />)
      const row = document.querySelector<HTMLElement>('.MuiDataGrid-row[data-id="c1"]')!
      fireEvent.click(within(row).getByRole('checkbox'))
      expect(pushMock).not.toHaveBeenCalled()
      expect(row.classList.contains('Mui-selected')).toBe(true)
    })

    it('row click: clicking a nested a or button inside a cell does not navigate', () => {
      render(<EntityView descriptor={crmList} initialData={rows} actions={noopActions as unknown as EntityActions<LeadRow>} />)
      const totalCell = cell('c1', 'total')
      const button = document.createElement('button')
      button.textContent = 'Nested action'
      totalCell.appendChild(button)
      fireEvent.click(button)
      expect(pushMock).not.toHaveBeenCalled()

      const link = document.createElement('a')
      link.href = '/nested'
      link.textContent = 'Nested link'
      totalCell.appendChild(link)
      fireEvent.click(link)
      expect(pushMock).not.toHaveBeenCalled()
    })

    it('row keyboard: Enter on a non-identifying cell opens the record', () => {
      render(<EntityView descriptor={crmList} initialData={rows} actions={noopActions as unknown as EntityActions<LeadRow>} />)
      fireEvent.keyDown(cell('c1', 'status'), { key: 'Enter' })
      expect(pushMock).toHaveBeenCalledTimes(1)
      expect(pushMock).toHaveBeenCalledWith('/app/crm/c1')
      expect(screen.queryByRole('link', { name: 'incoming' })).not.toBeInTheDocument()
      expect(screen.getByRole('link', { name: 'Ada' })).toBeInTheDocument()
    })

    it('row keyboard: Enter on the focused identifying link does not navigate through onCellKeyDown', () => {
    render(<EntityView descriptor={crmList} initialData={rows} actions={noopActions as unknown as EntityActions<LeadRow>} />)
    // The link's own activation (native Enter -> click) is the sole path; the
    // cell key handler must not also open the record.
    fireEvent.keyDown(screen.getByRole('link', { name: 'Ada' }), { key: 'Enter' })
    expect(pushMock).not.toHaveBeenCalled()
  })

  it('row click: a list without formPath never navigates on row click', () => {
      render(
        <EntityView
          descriptor={{ ...crmList, formPath: undefined }}
          initialData={rows}
          actions={noopActions as unknown as EntityActions<LeadRow>}
        />,
      )
      fireEvent.click(cell('c1', 'total'))
      fireEvent.keyDown(cell('c1', 'total'), { key: 'Enter' })
      expect(pushMock).not.toHaveBeenCalled()
    })

    it('aligns numeric cells and headers to the end with tabular digits and keeps long totals whole', () => {
      render(<EntityView descriptor={crmList} initialData={rows} actions={noopActions as unknown as EntityActions<LeadRow>} />)
      const totalCell = cell('c1', 'total')
      expect(totalCell.textContent).toContain('9876543210.5')
      expect(totalCell.classList.contains('erp-numeric-cell')).toBe(true)
      const header = document.querySelector<HTMLElement>('.MuiDataGrid-columnHeader[data-field="total"]')!
      expect(header.classList.contains('erp-numeric-header')).toBe(true)
      expect(cell('c1', 'name').classList.contains('erp-numeric-cell')).toBe(false)
      expect(cell('c1', 'status').classList.contains('erp-numeric-cell')).toBe(false)
    })

    it('renders no identifying link and does not navigate on Enter without formPath', () => {
      render(
        <EntityView
          descriptor={{ ...crmList, formPath: undefined }}
          initialData={rows}
          actions={noopActions as unknown as EntityActions<LeadRow>}
        />,
      )
      fireEvent.keyDown(cell('c1', 'name'), { key: 'Enter' })
      fireEvent.click(cell('c1', 'name'))
      expect(pushMock).not.toHaveBeenCalled()
      expect(screen.queryByRole('link', { name: 'Ada' })).not.toBeInTheDocument()
    })

    it('badges only the status cell, with the entity tone, leaving other selections plain', () => {
      interface InvoiceRow {
        id: string
        name: string
        status: string
        kind: string
      }
      const invoiceList: ViewDescriptor<InvoiceRow> = {
        entity: 'invoice',
        viewType: 'tree',
        fields: [
          { name: 'status', label: 'Status', type: 'selection', selection: { options: ['draft', 'paid', 'overdue', 'cancelled'] } },
          { name: 'name', label: 'Name', type: 'text' },
          { name: 'kind', label: 'Kind', type: 'selection', selection: { options: ['fixed', 'discount'] } },
        ],
      }
      render(
        <EntityView
          descriptor={invoiceList}
          initialData={[
            { id: 'i1', name: 'Ada', status: 'overdue', kind: 'fixed' },
            { id: 'i2', name: 'Grace', status: 'cancelled', kind: 'discount' },
            { id: 'i3', name: 'Noa', status: '', kind: 'fixed' },
          ]}
          actions={noopActions as unknown as EntityActions<InvoiceRow>}
        />,
      )
      const statusCell = (id: string) =>
        document.querySelector<HTMLElement>(`.MuiDataGrid-row[data-id="${id}"] .MuiDataGrid-cell[data-field="status"]`)!
      expect(statusCell('i1').querySelector('[data-tone="warning"]')).not.toBeNull()
      expect(statusCell('i2').querySelector('[data-tone="neutral"]')).not.toBeNull()
      expect(statusCell('i3').querySelector('[data-tone]')).toBeNull()
      expect(statusCell('i3').textContent).toBe('')
      // A non-status selection stays plain text, never a badge.
      const kindCell = document.querySelector<HTMLElement>('.MuiDataGrid-row[data-id="i1"] .MuiDataGrid-cell[data-field="kind"]')!
      expect(kindCell.querySelector('[data-tone]')).toBeNull()
      expect(kindCell).toHaveTextContent('fixed')
    })

    it('badges a CRM status with its own mapping, not the invoice one', () => {
      render(<EntityView descriptor={crmList} initialData={rows} actions={noopActions as unknown as EntityActions<LeadRow>} />)
      const statusCell = (id: string) =>
        document.querySelector<HTMLElement>(`.MuiDataGrid-row[data-id="${id}"] .MuiDataGrid-cell[data-field="status"]`)!
      expect(statusCell('c1').querySelector('[data-tone="info"]')).not.toBeNull()
      expect(statusCell('c2').querySelector('[data-tone="success"]')).not.toBeNull()
    })
  })

  describe('list selection (checkboxes, Select all, bulk actions)', () => {
    afterEach(() => {
      menuActionRegistry.clear()
    })

    it('renders a checkbox per row plus a header checkbox to select the whole page', () => {
      const treeDescriptor: ViewDescriptor<Contact> = { ...formDescriptor, viewType: 'tree' }
      render(
        <EntityView
          descriptor={treeDescriptor}
          initialData={[
            { id: '1', name: 'Ada' },
            { id: '2', name: 'Grace' },
          ]}
          actions={noopActions}
        />,
      )
      // One header ("select the whole page") checkbox + one per row.
      expect(screen.getAllByRole('checkbox')).toHaveLength(3)
    })

    it('"Select all" selects every loaded row and badges the count; a bulk action then runs once per selected id', async () => {
      const handler = vi.fn()
      registerMenuAction({ entity: 'crm', name: 'crm.bulkArchive', handler })
      const treeDescriptor: ViewDescriptor<Contact> = {
        ...formDescriptor,
        viewType: 'tree',
        actions: [{ kind: 'action', label: 'Archive', action: 'crm.bulkArchive' }],
      }
      render(
        <EntityView
          descriptor={treeDescriptor}
          initialData={[
            { id: '1', name: 'Ada' },
            { id: '2', name: 'Grace' },
          ]}
          actions={noopActions}
        />,
      )

      fireEvent.click(screen.getByRole('button', { name: 'Select all' }))
      expect(screen.getByText('2')).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: 'Actions' }))
      fireEvent.click(screen.getByText('Archive'))

      await waitFor(() => expect(handler).toHaveBeenCalledTimes(2))
      expect(handler).toHaveBeenCalledWith({ entity: 'crm', recordId: '1' })
      expect(handler).toHaveBeenCalledWith({ entity: 'crm', recordId: '2' })
    })

    it('clicking "Select all" again clears the selection', () => {
      const treeDescriptor: ViewDescriptor<Contact> = { ...formDescriptor, viewType: 'tree' }
      render(
        <EntityView
          descriptor={treeDescriptor}
          initialData={[{ id: '1', name: 'Ada' }]}
          actions={noopActions}
        />,
      )
      const selectAll = screen.getByRole('button', { name: 'Select all' })
      fireEvent.click(selectAll)
      expect(screen.getByRole('button', { name: 'Actions' })).toBeInTheDocument()

      fireEvent.click(selectAll)
      expect(screen.queryByRole('button', { name: 'Actions' })).not.toBeInTheDocument()
    })

    describe('built-in bulk Delete (docs/adr/ADR-015-undo-toast.md)', () => {
      const treeDescriptor: ViewDescriptor<Contact> = { ...formDescriptor, viewType: 'tree' }
      const rows = [
        { id: '1', name: 'Ada' },
        { id: '2', name: 'Grace' },
      ]

      it('hidden with no crm:crm:delete permission, even with remove bound', () => {
        const remove = vi.fn(async () => {})
        render(
          <EntityView descriptor={treeDescriptor} initialData={rows} actions={{ ...noopActions, remove }} />,
        )
        fireEvent.click(screen.getByRole('button', { name: 'Select all' }))
        fireEvent.click(screen.getByRole('button', { name: 'Actions' }))
        expect(screen.queryByRole('menuitem', { name: /Delete/ })).not.toBeInTheDocument()
      })

      it('a readOnly descriptor offers no Save, Reset or Delete even with every grant', () => {
        useSessionStore.setState({ identity: identityWith(['crm:crm:delete', 'crm:crm:write']) })
        render(
          <EntityView
            descriptor={{ ...formDescriptor, readOnly: true }}
            initialData={[{ id: 'c1', name: 'Ada' }]}
            actions={{ ...noopActions, remove: vi.fn(async () => {}) }}
          />,
        )
        expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
        expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull()
        expect(screen.getByRole('button', { name: 'Options' })).toBeDisabled()
      })

      it('a readOnly list offers no bulk Delete even with the grant and a bound remove', () => {
        useSessionStore.setState({ identity: identityWith(['crm:crm:delete']) })
        render(
          <EntityView
            descriptor={{ ...treeDescriptor, readOnly: true }}
            initialData={rows}
            actions={{ ...noopActions, remove: vi.fn(async () => {}) }}
          />,
        )
        fireEvent.click(screen.getByRole('button', { name: 'Select all' }))
        fireEvent.click(screen.getByRole('button', { name: 'Actions' }))
        expect(screen.queryByRole('menuitem', { name: /Delete/ })).not.toBeInTheDocument()
      })

      it('hidden with permission but no bound remove Server Action', () => {
        useSessionStore.setState({ identity: identityWith(['crm:crm:delete']) })
        render(<EntityView descriptor={treeDescriptor} initialData={rows} actions={noopActions} />)
        fireEvent.click(screen.getByRole('button', { name: 'Select all' }))
        fireEvent.click(screen.getByRole('button', { name: 'Actions' }))
        expect(screen.queryByRole('menuitem', { name: /Delete/ })).not.toBeInTheDocument()
      })

      it('commits immediately, not deferred — rows hidden AND remove called right away, toast follows', async () => {
        useSessionStore.setState({ identity: identityWith(['crm:crm:delete']) })
        const remove = vi.fn(async () => {})
        render(
          <EntityView descriptor={treeDescriptor} initialData={rows} actions={{ ...noopActions, remove }} />,
        )
        fireEvent.click(screen.getByRole('button', { name: 'Select all' }))
        fireEvent.click(screen.getByRole('button', { name: 'Actions' }))
        fireEvent.click(screen.getByRole('menuitem', { name: /Delete/ }))

        expect(screen.queryByText('Ada')).not.toBeInTheDocument()
        expect(screen.queryByText('Grace')).not.toBeInTheDocument()
        expect(remove).toHaveBeenCalledWith('1')
        expect(remove).toHaveBeenCalledWith('2')
        await waitFor(() => expect(useUndoToastStore.getState().pending?.message).toContain('2'))
      })

      it('recovering calls restore for each id (a real reversal) and re-adds the rows', async () => {
        useSessionStore.setState({ identity: identityWith(['crm:crm:delete']) })
        const remove = vi.fn(async () => {})
        const restore = vi.fn(async (id: string) => ({ id, name: '' }))
        render(
          <EntityView
            descriptor={treeDescriptor}
            initialData={rows}
            actions={{ ...noopActions, remove, restore }}
          />,
        )
        fireEvent.click(screen.getByRole('button', { name: 'Select all' }))
        fireEvent.click(screen.getByRole('button', { name: 'Actions' }))
        fireEvent.click(screen.getByRole('menuitem', { name: /Delete/ }))
        await waitFor(() => expect(useUndoToastStore.getState().pending).not.toBeNull())

        useUndoToastStore.getState().recover()

        await waitFor(() => expect(screen.getByText('Ada')).toBeInTheDocument())
        expect(screen.getByText('Grace')).toBeInTheDocument()
        expect(restore).toHaveBeenCalledWith('1')
        expect(restore).toHaveBeenCalledWith('2')
      })

      it('a rejected delete restores just that row and shows an error, a succeeding sibling stays deleted', async () => {
        useSessionStore.setState({ identity: identityWith(['crm:crm:delete']) })
        const remove = vi.fn(async (id: string) => {
          if (id === '2') throw new Error('boom')
        })
        render(
          <EntityView descriptor={treeDescriptor} initialData={rows} actions={{ ...noopActions, remove }} />,
        )
        fireEvent.click(screen.getByRole('button', { name: 'Select all' }))
        fireEvent.click(screen.getByRole('button', { name: 'Actions' }))
        fireEvent.click(screen.getByRole('menuitem', { name: /Delete/ }))

        // '2' (Grace) failed and comes back; '1' (Ada) succeeded and stays gone.
        await waitFor(() => expect(screen.getByText('Grace')).toBeInTheDocument())
        expect(screen.queryByText('Ada')).not.toBeInTheDocument()
        expect(screen.getByText('Some records could not be deleted.')).toBeInTheDocument()
        expect(useUndoToastStore.getState().pending?.message).toContain('1')
      })
    })
  })

  describe('rows-per-page (DataGrid footer, no separate custom selector)', () => {
    it('shows a typeable number input in the DataGrid footer, not a Select', () => {
      const treeDescriptor: ViewDescriptor<Contact> = { ...formDescriptor, viewType: 'tree' }
      render(
        <EntityView
          descriptor={treeDescriptor}
          initialData={[{ id: '1', name: 'Ada' }]}
          actions={noopActions}
        />,
      )
      expect(screen.queryByRole('combobox', { name: /rows per page/i })).not.toBeInTheDocument()
      const input = screen.getByRole('spinbutton', { name: /rows per page/i }) as HTMLInputElement
      expect(input.value).toBe('20')
    })

    it('typing a custom value (committed on blur) re-pages the ALREADY-loaded rows — no fetch at all', async () => {
      const list = vi.fn(async () => [])
      const treeDescriptor: ViewDescriptor<Contact> = { ...formDescriptor, viewType: 'tree' }
      render(
        <RelationOpsProvider
          ops={{ list, get: vi.fn(), create: vi.fn(), remove: vi.fn() } as unknown as RelationOps}
        >
          <EntityView
            descriptor={treeDescriptor}
            initialData={[
              { id: '1', name: 'Ada' },
              { id: '2', name: 'Grace' },
              { id: '3', name: 'Katherine' },
            ]}
            actions={noopActions}
          />
        </RelationOpsProvider>,
      )
      expect(screen.getAllByText(/^(Ada|Grace|Katherine)$/)).toHaveLength(3)

      const input = screen.getByRole('spinbutton', { name: /rows per page/i })
      fireEvent.change(input, { target: { value: '2' } })
      fireEvent.blur(input)

      await waitFor(() => expect(screen.getAllByText(/^(Ada|Grace|Katherine)$/)).toHaveLength(2))
      expect(list).not.toHaveBeenCalled()
    })

    it('commits on Enter too, not just blur — same no-fetch re-page', async () => {
      const list = vi.fn(async () => [])
      const treeDescriptor: ViewDescriptor<Contact> = { ...formDescriptor, viewType: 'tree' }
      render(
        <RelationOpsProvider
          ops={{ list, get: vi.fn(), create: vi.fn(), remove: vi.fn() } as unknown as RelationOps}
        >
          <EntityView
            descriptor={treeDescriptor}
            initialData={[
              { id: '1', name: 'Ada' },
              { id: '2', name: 'Grace' },
              { id: '3', name: 'Katherine' },
            ]}
            actions={noopActions}
          />
        </RelationOpsProvider>,
      )
      const input = screen.getByRole('spinbutton', { name: /rows per page/i })
      fireEvent.change(input, { target: { value: '1' } })
      fireEvent.keyDown(input, { key: 'Enter' })

      await waitFor(() => expect(screen.getAllByText(/^(Ada|Grace|Katherine)$/)).toHaveLength(1))
      expect(list).not.toHaveBeenCalled()
    })

    it('clamps an out-of-range typed value to [1, 100] — the DataGrid Community edition\'s own hard ceiling', () => {
      const treeDescriptor: ViewDescriptor<Contact> = { ...formDescriptor, viewType: 'tree' }
      render(
        <EntityView
          descriptor={treeDescriptor}
          initialData={[{ id: '1', name: 'Ada' }]}
          actions={noopActions}
        />,
      )
      const input = screen.getByRole('spinbutton', { name: /rows per page/i }) as HTMLInputElement
      fireEvent.change(input, { target: { value: '999999' } })
      fireEvent.blur(input)
      expect(input.value).toBe('100')

      fireEvent.change(input, { target: { value: '0' } })
      fireEvent.blur(input)
      expect(input.value).toBe('1')
    })

    it('rejects non-numeric input by reverting to the last committed value', () => {
      const treeDescriptor: ViewDescriptor<Contact> = { ...formDescriptor, viewType: 'tree' }
      render(
        <EntityView
          descriptor={treeDescriptor}
          initialData={[{ id: '1', name: 'Ada' }]}
          actions={noopActions}
        />,
      )
      const input = screen.getByRole('spinbutton', { name: /rows per page/i }) as HTMLInputElement
      fireEvent.change(input, { target: { value: 'abc' } })
      fireEvent.blur(input)
      expect(input.value).toBe('20')
    })
  })

  describe('estimated totals (total_estimated, ADR-032) in the server-paged grid', () => {
    const treeDescriptor: ViewDescriptor<Contact> = { ...formDescriptor, viewType: 'tree' }
    const page = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ id: `r${from + i}`, name: `Row ${from + i}` }))

    it('labels the estimate with ≈', () => {
      const listPage = vi.fn(async () => ({ records: [], total: 0 }))
      render(
        <RelationOpsProvider ops={{ list: vi.fn(), listPage, get: vi.fn(), create: vi.fn(), remove: vi.fn() }}>
          <EntityView descriptor={treeDescriptor} initialData={page(1, 20)} recordTotal={10001} recordTotalEstimated actions={noopActions} />
        </RelationOpsProvider>,
      )
      expect(screen.getByText('1–20 of ≈ 10001')).toBeInTheDocument()
    })

    it('never stops paging at an estimate: a full page always offers the next one', async () => {
      // The planner undercounted: 20 estimated, but 25 rows really match.
      const listPage = vi.fn(async () => ({ records: page(21, 5), total: 25 }))
      render(
        <RelationOpsProvider ops={{ list: vi.fn(), listPage, get: vi.fn(), create: vi.fn(), remove: vi.fn() }}>
          <EntityView descriptor={treeDescriptor} initialData={page(1, 20)} recordTotal={20} recordTotalEstimated actions={noopActions} />
        </RelationOpsProvider>,
      )
      const next = screen.getByRole('button', { name: /next page/i })
      expect(next).toBeEnabled()
      fireEvent.click(next)
      await waitFor(() => expect(listPage).toHaveBeenCalledWith('crm', expect.objectContaining({ page: 2, pageSize: 20 })))
      await waitFor(() => expect(screen.getByText('Row 25')).toBeInTheDocument())
      expect(screen.getByText('21–25 of 25')).toBeInTheDocument()
    })
  })

  describe('grid outcomes and paging', () => {
    const treeDescriptor: ViewDescriptor<Contact> = { ...formDescriptor, viewType: 'tree' }
    const page = (from: number, n: number) =>
      Array.from({ length: n }, (_, i) => ({ id: `r${from + i}`, name: `Row ${from + i}` }))

    it('distinguishes an unfiltered empty collection from no matches, keeping headers', () => {
      render(<EntityView descriptor={treeDescriptor} initialData={[]} actions={noopActions} />)
      expect(screen.getByRole('grid')).toBeInTheDocument()
      expect(screen.getByText('Name')).toBeInTheDocument()
      expect(screen.getByText('No records')).toBeInTheDocument()
      expect(screen.queryByText('No matches')).not.toBeInTheDocument()
    })

    it('shows no matches (not no records) for a filtered read that returns nothing', async () => {
      const listPage = vi.fn(async () => ({ records: [], total: 0 }))
      mockSearchParams = new URLSearchParams('filter[name]=Ada')
      render(
        <RelationOpsProvider ops={{ list: vi.fn(), listPage, get: vi.fn(), create: vi.fn(), remove: vi.fn() }}>
          <EntityView descriptor={treeDescriptor} initialData={page(1, 20)} actions={noopActions} />
        </RelationOpsProvider>,
      )
      expect(await screen.findByText('No matches')).toBeInTheDocument()
      expect(screen.getByText(/Remove a filter/)).toBeInTheDocument()
      expect(screen.queryByText('No records')).not.toBeInTheDocument()
      expect(screen.getByText('Name = Ada')).toBeInTheDocument()
    })

    it('does not claim zero matches when a filtered read fails: alert, header and Create stay', async () => {
      const listPage = vi.fn(async () => {
        throw new Error('boom')
      })
      useSessionStore.setState({ identity: identityWith(['crm:contacts:write']) })
      mockSearchParams = new URLSearchParams('filter[name]=Ada')
      render(
        <RelationOpsProvider ops={{ list: vi.fn(), listPage, get: vi.fn(), create: vi.fn(), remove: vi.fn() }}>
          <EntityView
            descriptor={{ ...treeDescriptor, formPath: '/crm/:id', createPermission: 'crm:contacts:write' }}
            initialData={[]}
            actions={noopActions}
            title="Contacts"
          />
        </RelationOpsProvider>,
      )
      expect(await screen.findByRole('alert')).toBeVisible()
      expect(screen.queryByText('No matches')).not.toBeInTheDocument()
      expect(screen.queryByText('No records')).not.toBeInTheDocument()
      expect(screen.getByRole('grid')).toBeInTheDocument()
      expect(screen.getByText('Name')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Create' })).toBeInTheDocument()
    })

    it('does not claim zero matches when a non-paged filtered read fails: alert, header and Create stay', async () => {
      const list = vi.fn(async () => {
        throw new Error('boom')
      })
      useSessionStore.setState({ identity: identityWith(['crm:contacts:write']) })
      mockSearchParams = new URLSearchParams('filter[name]=Ada')
      render(
        <RelationOpsProvider ops={{ list, get: vi.fn(), create: vi.fn(), remove: vi.fn() }}>
          <EntityView
            descriptor={{ ...treeDescriptor, formPath: '/crm/:id', createPermission: 'crm:contacts:write' }}
            initialData={[]}
            actions={noopActions}
            title="Contacts"
          />
        </RelationOpsProvider>,
      )
      expect(await screen.findByRole('alert')).toBeVisible()
      expect(screen.queryByText('No matches')).not.toBeInTheDocument()
      expect(screen.queryByText('No records')).not.toBeInTheDocument()
      expect(screen.queryByText(/Remove a filter/)).not.toBeInTheDocument()
      expect(screen.getByRole('grid')).toBeInTheDocument()
      expect(screen.getByText('Name')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Create' })).toBeInTheDocument()
      expect(screen.getByText('Name = Ada')).toBeInTheDocument()
    })

    it('keeps existing rows visible while a page refresh is pending, then replaces them', async () => {
      let resolvePage!: (value: { records: RelationRecord[]; total: number }) => void
      const listPage = vi.fn(
        () =>
          new Promise<{ records: RelationRecord[]; total: number }>((resolve) => {
            resolvePage = resolve
          }),
      )
      render(
        <RelationOpsProvider ops={{ list: vi.fn(), listPage, get: vi.fn(), create: vi.fn(), remove: vi.fn() }}>
          <EntityView descriptor={treeDescriptor} initialData={page(1, 20)} recordTotal={100} actions={noopActions} />
        </RelationOpsProvider>,
      )
      fireEvent.click(screen.getByRole('button', { name: /next page/i }))
      await waitFor(() => expect(listPage).toHaveBeenCalled())
      expect(screen.getByText('Row 1')).toBeInTheDocument()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      resolvePage({ records: page(21, 1), total: 100 })
      expect(await screen.findByText('Row 21')).toBeInTheDocument()
      expect(screen.queryByText('Row 1')).not.toBeInTheDocument()
    })

    it('keeps the previous page on a failed refresh instead of claiming zero matches', async () => {
      const listPage = vi.fn(async () => {
        throw new Error('boom')
      })
      render(
        <RelationOpsProvider ops={{ list: vi.fn(), listPage, get: vi.fn(), create: vi.fn(), remove: vi.fn() }}>
          <EntityView descriptor={treeDescriptor} initialData={page(1, 20)} recordTotal={100} actions={noopActions} />
        </RelationOpsProvider>,
      )
      fireEvent.click(screen.getByRole('button', { name: /next page/i }))
      expect(await screen.findByRole('alert')).toBeVisible()
      expect(screen.getByText('Row 1')).toBeInTheDocument()
      expect(screen.queryByText('No matches')).not.toBeInTheDocument()
      expect(screen.queryByText('No records')).not.toBeInTheDocument()
    })

    it('guards the first and last pages with exact totals', async () => {
      const listPage = vi.fn(async () => ({ records: page(21, 1), total: 21 }))
      render(
        <RelationOpsProvider ops={{ list: vi.fn(), listPage, get: vi.fn(), create: vi.fn(), remove: vi.fn() }}>
          <EntityView descriptor={treeDescriptor} initialData={page(1, 20)} recordTotal={21} actions={noopActions} />
        </RelationOpsProvider>,
      )
      expect(screen.getByRole('button', { name: /previous page/i })).toBeDisabled()
      expect(screen.getByRole('button', { name: /next page/i })).toBeEnabled()
      fireEvent.click(screen.getByRole('button', { name: /next page/i }))
      await screen.findByText('Row 21')
      expect(screen.getByRole('button', { name: /previous page/i })).toBeEnabled()
      expect(screen.getByRole('button', { name: /next page/i })).toBeDisabled()
      expect(screen.getByText('21–21 of 21')).toBeInTheDocument()
    })
  })

  describe('built-in form Delete (docs/adr/ADR-015-undo-toast.md)', () => {
    it('hidden with no crm:crm:delete permission, even with remove bound', () => {
      const remove = vi.fn(async () => {})
      render(
        <EntityView
          descriptor={formDescriptor}
          initialData={[{ id: 'c1', name: 'Ada' }]}
          actions={{ ...noopActions, remove }}
        />,
      )
      expect(screen.getByRole('button', { name: 'Options' })).toBeDisabled()
    })

      it('hidden with permission but no bound remove Server Action', () => {
      useSessionStore.setState({ identity: identityWith(['crm:crm:delete']) })
      render(
        <EntityView descriptor={formDescriptor} initialData={[{ id: 'c1', name: 'Ada' }]} actions={noopActions} />,
      )
      expect(screen.getByRole('button', { name: 'Options' })).toBeDisabled()
    })

    it('commits immediately (not deferred): remove is called right away, navigation + toast follow its success', async () => {
      useSessionStore.setState({ identity: identityWith(['crm:crm:delete']) })
      const remove = vi.fn(async () => {})
      mockPathname = '/app/crm/c1'
      render(
        <EntityView
          descriptor={formDescriptor}
          initialData={[{ id: 'c1', name: 'Ada' }]}
          actions={{ ...noopActions, remove }}
        />,
      )

      fireEvent.click(screen.getByRole('button', { name: 'Options' }))
      fireEvent.click(screen.getByRole('menuitem', { name: /Delete/ }))

      expect(remove).toHaveBeenCalledWith('c1')
      await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/app/crm'))
      expect(useUndoToastStore.getState().pending?.message).toBeTruthy()
    })

    it('recovering calls restore (a real reversal) and navigates back to the form', async () => {
      useSessionStore.setState({ identity: identityWith(['crm:crm:delete']) })
      const remove = vi.fn(async () => {})
      const restore = vi.fn(async (id: string) => ({ id, name: 'Ada' }))
      mockPathname = '/app/crm/c1'
      render(
        <EntityView
          descriptor={formDescriptor}
          initialData={[{ id: 'c1', name: 'Ada' }]}
          actions={{ ...noopActions, remove, restore }}
        />,
      )

      fireEvent.click(screen.getByRole('button', { name: 'Options' }))
      fireEvent.click(screen.getByRole('menuitem', { name: /Delete/ }))
      await waitFor(() => expect(useUndoToastStore.getState().pending).not.toBeNull())

      useUndoToastStore.getState().recover()

      await waitFor(() => expect(restore).toHaveBeenCalledWith('c1'))
      await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/app/crm/c1'))
    })

    it('a rejected delete never navigates away and shows an inline error instead', async () => {
      useSessionStore.setState({ identity: identityWith(['crm:crm:delete']) })
      const remove = vi.fn(async () => {
        throw new Error('boom')
      })
      mockPathname = '/app/crm/c1'
      render(
        <EntityView
          descriptor={formDescriptor}
          initialData={[{ id: 'c1', name: 'Ada' }]}
          actions={{ ...noopActions, remove }}
        />,
      )

      fireEvent.click(screen.getByRole('button', { name: 'Options' }))
      fireEvent.click(screen.getByRole('menuitem', { name: /Delete/ }))

      expect(await screen.findByText('boom')).toBeInTheDocument()
      expect(pushMock).not.toHaveBeenCalled()
      expect(useUndoToastStore.getState().pending).toBeNull()
    })
  })

  describe('form record navigator (</>)', () => {
    // FormListNav resolves its formPath via moduleRegistry.formPathFor(entity)
    // rather than off the FORM descriptor's own `formPath` — that field is
    // only ever declared on an entity's LIST (tree) view (see crm_views.ts and
    // every other module), never on the form view itself. Registering a tree
    // route here is what a real module's `formView`/`listView` pair does.
    beforeEach(() => {
      moduleRegistry.register({
        name: 'crm-nav-test-fixture',
        routes: [
          {
            path: '/crm/list',
            descriptor: {
              entity: 'crm',
              viewType: 'tree',
              fields: formDescriptor.fields,
              formPath: '/crm/:id',
            },
          },
        ],
      })
    })

    it('marks an estimated total in the record navigator', () => {
      useListNavStore.getState().setNav(formDescriptor.entity, {
        ids: ['1', '2'], offset: 0, total: 100048, totalEstimated: true,
      })
      render(<EntityView descriptor={formDescriptor} initialData={[{ id: '1', name: 'Ada' }]} actions={noopActions} />)
      expect(screen.getByText('1 / ≈ 100048')).toBeInTheDocument()
    })

    it('shows position/total and steps to the next record after browsing a filtered list', () => {
      const treeDescriptor: ViewDescriptor<Contact> = {
        ...formDescriptor,
        viewType: 'tree',
        formPath: '/crm/:id',
      }
      // Browsing the (filtered) list is what populates the nav order.
      const { unmount } = render(
        <EntityView
          descriptor={treeDescriptor}
          initialData={[
            { id: '1', name: 'Ada' },
            { id: '2', name: 'Grace' },
          ]}
          actions={noopActions}
        />,
      )
      unmount()

      render(<EntityView descriptor={formDescriptor} initialData={[{ id: '1', name: 'Ada' }]} actions={noopActions} />)
      expect(screen.getByText('1 / 2')).toBeInTheDocument()
      const prev = screen.getByRole('button', { name: 'Previous record' })
      const next = screen.getByRole('button', { name: 'Next record' })
      expect(prev).toBeDisabled()
      expect(next).toBeEnabled()

      fireEvent.click(next)
      expect(pushMock).toHaveBeenCalledWith('/app/crm/2')
    })

    it('stepping to the next record REPLACES the current record\'s breadcrumb entry instead of appending', () => {
      const treeDescriptor: ViewDescriptor<Contact> = {
        ...formDescriptor,
        viewType: 'tree',
        formPath: '/crm/:id',
      }
      const { unmount } = render(
        <EntityView
          descriptor={treeDescriptor}
          initialData={[
            { id: '1', name: 'Ada' },
            { id: '2', name: 'Grace' },
          ]}
          actions={noopActions}
        />,
      )
      unmount()

      // Mirrors what PathBreadcrumbs (apps/shell) would already have in the
      // trail by the time this form is on screen: the list crumb, then this
      // record's own.
      useBreadcrumbStore.setState({
        trail: [
          { label: 'CRM - List', href: '/crm/list' },
          { label: 'Ada', href: '/crm/1' },
        ],
      })
      render(<EntityView descriptor={formDescriptor} initialData={[{ id: '1', name: 'Ada' }]} actions={noopActions} />)
      fireEvent.click(screen.getByRole('button', { name: 'Next record' }))

      // The record-2 crumb isn't pushed here (that's PathBreadcrumbs' own
      // pathname-watching effect, not rendered in this test) — what matters
      // is record 1's crumb is already gone, leaving nothing for the
      // upcoming visit() to append after but the list.
      expect(useBreadcrumbStore.getState().trail).toEqual([{ label: 'CRM - List', href: '/crm/list' }])
    })

    it('renders nothing for a record reached directly, with no RelationOps to fall back to', () => {
      render(<EntityView descriptor={formDescriptor} initialData={[{ id: '99', name: 'Ada' }]} actions={noopActions} />)
      expect(screen.queryByRole('button', { name: 'Next record' })).not.toBeInTheDocument()
    })

    it('falls back to the entity\'s own default list via RelationOps when no list was browsed yet', async () => {
      const list = vi.fn(async () => [
        { id: '1', name: 'Ada' },
        { id: '2', name: 'Grace' },
      ])
      render(
        <RelationOpsProvider ops={{ list, get: vi.fn(), create: vi.fn(), remove: vi.fn() }}>
          <EntityView descriptor={formDescriptor} initialData={[{ id: '2', name: 'Grace' }]} actions={noopActions} />
        </RelationOpsProvider>,
      )
      expect(list).toHaveBeenCalledWith('crm')
      await waitFor(() => expect(screen.getByText('2 / 2')).toBeInTheDocument())
    })

    it('counts over the whole filtered set and fetches the next page, with the list filter, past the loaded one', async () => {
      const options = { filter: { status: 'won' } }
      // Page 1 of a server-paged list: 20 rows of 45 matching the filter.
      useListNavStore.getState().setNav('crm', {
        ids: Array.from({ length: 20 }, (_, i) => `r${i + 1}`), offset: 0, total: 45, paging: { options, pageSize: 20 },
      })
      const listPage = vi.fn(async () => ({ records: [{ id: 'r21' }, { id: 'r22' }], total: 45 }))
      render(
        <RelationOpsProvider ops={{ list: vi.fn(), listPage, get: vi.fn(), create: vi.fn(), remove: vi.fn() }}>
          <EntityView descriptor={formDescriptor} initialData={[{ id: 'r20', name: 'Ada' }]} actions={noopActions} />
        </RelationOpsProvider>,
      )
      expect(screen.getByText('20 / 45')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Next record' }))
      await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/app/crm/r21'))
      expect(listPage).toHaveBeenCalledWith('crm', { ...options, page: 2, pageSize: 20 })
      expect(useListNavStore.getState().nav.crm).toMatchObject({ offset: 20, total: 45 })
    })

    it('an estimated total never disables Next: it steps past the estimated last record', async () => {
      // Planner estimate 20, but more rows really match (ADR-032).
      useListNavStore.getState().setNav('crm', {
        ids: Array.from({ length: 20 }, (_, i) => `r${i + 1}`), offset: 0, total: 20, totalEstimated: true, paging: { pageSize: 20 },
      })
      const listPage = vi.fn(async () => ({ records: [{ id: 'r21' }], total: 21 }))
      render(
        <RelationOpsProvider ops={{ list: vi.fn(), listPage, get: vi.fn(), create: vi.fn(), remove: vi.fn() }}>
          <EntityView descriptor={formDescriptor} initialData={[{ id: 'r20', name: 'Ada' }]} actions={noopActions} />
        </RelationOpsProvider>,
      )
      expect(screen.getByText('20 / ≈ 20')).toBeInTheDocument()
      const next = screen.getByRole('button', { name: 'Next record' })
      expect(next).toBeEnabled()
      fireEvent.click(next)
      await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/app/crm/r21'))
    })

    it('stays on the record, navigator intact, when the page past an estimate is empty', async () => {
      useListNavStore.getState().setNav('crm', {
        ids: Array.from({ length: 20 }, (_, i) => `r${i + 1}`), offset: 0, total: 20, totalEstimated: true, paging: { pageSize: 20 },
      })
      const listPage = vi.fn(async () => ({ records: [], total: 20 }))
      render(
        <RelationOpsProvider ops={{ list: vi.fn(), listPage, get: vi.fn(), create: vi.fn(), remove: vi.fn() }}>
          <EntityView descriptor={formDescriptor} initialData={[{ id: 'r20', name: 'Ada' }]} actions={noopActions} />
        </RelationOpsProvider>,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Next record' }))
      await waitFor(() => expect(listPage).toHaveBeenCalled())
      await waitFor(() => expect(screen.getByRole('button', { name: 'Next record' })).toBeEnabled())
      expect(pushMock).not.toHaveBeenCalled()
      expect(screen.getByText(/^20 \//)).toBeInTheDocument()
    })
  })

  describe('record layout', () => {
    // Emotion class names are unique per style definition, so rules for ONE
    // element's own class never collide with an earlier test's leftover
    // <style> tags. jsdom never matches media queries, so reading the
    // generated rule text is what proves the breakpoint values.
    function emotionRules(el: Element): { context: string; body: string }[] {
      const cls = [...el.classList].find((c) => c.startsWith('css-'))
      expect(cls).toBeDefined()
      const css = [...document.querySelectorAll('style')].map((s) => s.textContent ?? '').join('\n')
      const rules: { context: string; body: string }[] = []
      const re = new RegExp(`(?:((?:@media|@container)[^{]*?)\\{)?\\.${cls}\\{([^}]*)\\}`, 'g')
      let m: RegExpExecArray | null
      while ((m = re.exec(css))) rules.push({ context: m[1] ?? '', body: m[2] ?? '' })
      return rules
    }

    it('pads the form 12px on phones, 16px below 1200 and 24px on desktop', () => {
      const { container } = render(
        <EntityView descriptor={formDescriptor} initialData={[{ id: '1', name: 'Ada' }]} actions={noopActions} />,
      )
      const cardContent = container.querySelector('.MuiCardContent-root')!
      const rules = emotionRules(cardContent)
      // MUI emits the `xs` step as `@media (min-width:0px)`, not a bare rule.
      expect(
        rules.some(
          (r) => (r.context === '' || r.context === '@media (min-width:0px)') && r.body.includes('padding:12px'),
        ),
      ).toBe(true)
      expect(
        rules.some((r) => r.context.includes('@media (min-width:600px)') && r.body.includes('padding:16px')),
      ).toBe(true)
      expect(
        rules.some((r) => r.context.includes('@media (min-width:1200px)') && r.body.includes('padding:24px')),
      ).toBe(true)
    })

    it('keeps the chatter stacked below 1500px, beside the form at 1500px, with a single 16px gap', () => {
      const ops = {
        list: vi.fn(async () => [] as ChatterMessageRecord[]),
        create: vi.fn(async (_table: string, _record: string, kind: 'message' | 'log', body: string) => ({
          id: 'm1',
          author: 'me@x.com',
          authorId: 'u1',
          kind,
          body,
          createdAt: '2026-01-01T00:00:00Z',
        })),
      }
      const { container } = render(
        <ChatterOpsProvider ops={ops}>
          <EntityView
            descriptor={formDescriptor}
            initialData={[{ id: '1', name: 'Ada' }]}
            actions={noopActions}
          />
        </ChatterOpsProvider>,
      )
      const wrapper = container.querySelector('.MuiCard-root')!.parentElement!
      const rules = emotionRules(wrapper)
      expect(rules.some((r) => !r.context && r.body.includes('flex-direction:column'))).toBe(true)
      expect(rules.some((r) => !r.context && r.body.includes('gap:16px'))).toBe(true)
      expect(
        rules.some(
          (r) => r.context.includes('@media (min-width:1500px)') && r.body.includes('flex-direction:row'),
        ),
      ).toBe(true)
      // The chatter Card itself must not add a second margin on top of the
      // flex gap — one 16px gap between form and chatter, per DESIGN.md.
      const chatterBox = container.querySelector('.MuiCard-root')!.parentElement!.lastElementChild!
      const chatterRules = emotionRules(chatterBox.querySelector('.MuiCard-root')!)
      expect(chatterRules.some((r) => r.body.includes('margin-left:12px'))).toBe(false)
    })
  })

  describe('form chatter panel', () => {
    function chatterOps(): ChatterOps {
      return {
        list: vi.fn(async () => [] as ChatterMessageRecord[]),
        create: vi.fn(async (_table: string, _record: string, kind: 'message' | 'log', body: string) => ({
          id: 'm1',
          author: 'me@x.com',
          authorId: 'u1',
          kind,
          body,
          createdAt: '2026-01-01T00:00:00Z',
        })),
      }
    }

    it('renders the panel beside/below the form once a ChatterOpsProvider is mounted', () => {
      const ops = chatterOps()
      render(
        <ChatterOpsProvider ops={ops}>
          <EntityView
            descriptor={formDescriptor}
            initialData={[{ id: '1', name: 'Ada' }]}
            actions={noopActions}
          />
        </ChatterOpsProvider>,
      )
      expect(screen.getByText('Activity')).toBeInTheDocument()
    })

    it('honors chatterVisible={false} even with a ChatterOpsProvider mounted (e.g. App Store\'s own form)', () => {
      const ops = chatterOps()
      render(
        <ChatterOpsProvider ops={ops}>
          <EntityView
            descriptor={formDescriptor}
            initialData={[{ id: '1', name: 'Ada' }]}
            actions={noopActions}
            chatterVisible={false}
          />
        </ChatterOpsProvider>,
      )
      expect(screen.queryByText('Activity')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument()
    })

    it('defaults to visible (true by design) when chatterVisible is omitted', () => {
      const ops = chatterOps()
      render(
        <ChatterOpsProvider ops={ops}>
          <EntityView
            descriptor={formDescriptor}
            initialData={[{ id: '1', name: 'Ada' }]}
            actions={noopActions}
          />
        </ChatterOpsProvider>,
      )
      expect(screen.getByText('Activity')).toBeInTheDocument()
    })

    it('renders nothing extra with no ChatterOpsProvider — the form itself is unaffected', () => {
      render(
        <EntityView
          descriptor={formDescriptor}
          initialData={[{ id: '1', name: 'Ada' }]}
          actions={noopActions}
        />,
      )
      expect(screen.queryByText('Activity')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument()
    })

    it('posts a chatter log summarizing the change after saving an EDIT to an existing record', async () => {
      const ops = chatterOps()
      const update = vi.fn(async (id: string, b: Partial<Contact>) => ({ id, name: 'Ada', ...b }) as Contact)
      render(
        <ChatterOpsProvider ops={ops}>
          <EntityView
            descriptor={formDescriptor}
            initialData={[{ id: '1', name: 'Ada' }]}
            actions={{ create: noopActions.create, update }}
          />
        </ChatterOpsProvider>,
      )
      fireEvent.change(screen.getByPlaceholderText('Name'), { target: { value: 'Ada Lovelace' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))

      await waitFor(() => expect(update).toHaveBeenCalled())
      await waitFor(() =>
        expect(ops.create).toHaveBeenCalledWith('crm', '1', 'log', 'Name : Ada → Ada Lovelace'),
      )
    })

    it('does not post a log entry when the save is a first-time CREATE, not an edit', async () => {
      const ops = chatterOps()
      render(
        <ChatterOpsProvider ops={ops}>
          <EntityView descriptor={formDescriptor} initialData={[]} actions={noopActions} />
        </ChatterOpsProvider>,
      )
      fireEvent.change(screen.getByPlaceholderText('Name'), { target: { value: 'Ada' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))

      await waitFor(() => expect(noopActions.create).toHaveBeenCalled())
      expect(ops.create).not.toHaveBeenCalled()
    })

    it('a save with no actual field change posts no log entry', async () => {
      const ops = chatterOps()
      const update = vi.fn(async (id: string, b: Partial<Contact>) => ({ id, name: 'Ada', ...b }) as Contact)
      render(
        <ChatterOpsProvider ops={ops}>
          <EntityView
            descriptor={formDescriptor}
            initialData={[{ id: '1', name: 'Ada' }]}
            actions={{ create: noopActions.create, update }}
          />
        </ChatterOpsProvider>,
      )
      // Round-trip back to the original value: dirty (any setField marks it
      // so) but no real diff once committed. Two real DOM value changes —
      // jsdom never fires a change event for a no-op "same value" set.
      const input = screen.getByPlaceholderText('Name')
      fireEvent.change(input, { target: { value: 'Ada Lovelace' } })
      fireEvent.change(input, { target: { value: 'Ada' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))

      await waitFor(() => expect(update).toHaveBeenCalled())
      expect(ops.create).not.toHaveBeenCalled()
    })
  })

  describe('deferred many2many (widgetOptions.deferred) — flush on save', () => {
    const tagOptions: RelationRecord[] = [{ id: 't1', name: 'VIP' }]

    function relationOps(overrides: Partial<RelationOps> = {}): RelationOps {
      return {
        list: vi.fn(async (entity: string) => (entity === 'crm_tag' ? [] : tagOptions)),
        get: vi.fn(async (_entity: string, id: string) => ({ id })),
        create: vi.fn(async (_entity: string, body: Record<string, unknown>) => ({ id: 'j-new', ...body })),
        remove: vi.fn(async () => undefined),
        ...overrides,
      }
    }

    const deferredFormDescriptor: ViewDescriptor<Contact> = {
      entity: 'crm',
      viewType: 'form',
      fields: [
        { name: 'name', label: 'Name', type: 'text' },
        {
          name: 'tags',
          label: 'Tags',
          type: 'relation',
          relation: { entity: 'tag', kind: 'many2many', via: 'crm_tag', labelField: 'name' },
          widgetOptions: { deferred: true },
        },
      ],
    }

    it('stages the tag on add (no junction write yet), then writes it only once Save succeeds, using the confirmed record id', async () => {
      const ops = relationOps()
      const update = vi.fn(async (id: string, b: Partial<Contact>) => ({ id, name: 'Ada', ...b }) as Contact)
      render(
        <RelationOpsProvider ops={ops}>
          <EntityView
            descriptor={deferredFormDescriptor}
            initialData={[{ id: '1', name: 'Ada' }]}
            actions={{ create: noopActions.create, update }}
          />
        </RelationOpsProvider>,
      )

      const input = screen.getByRole('combobox')
      fireEvent.click(input)
      fireEvent.change(input, { target: { value: 'vip' } })
      fireEvent.click(await screen.findByText('VIP'))
      expect(await screen.findByText('VIP')).toBeInTheDocument()
      expect(ops.create).not.toHaveBeenCalled()

      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      await waitFor(() => expect(update).toHaveBeenCalled())
      await waitFor(() => expect(ops.create).toHaveBeenCalledWith('crm_tag', { crm_id: '1', tag_id: 't1' }))
    })

    it('never writes anything when nothing was staged', async () => {
      const ops = relationOps()
      const update = vi.fn(async (id: string, b: Partial<Contact>) => ({ id, name: 'Ada', ...b }) as Contact)
      render(
        <RelationOpsProvider ops={ops}>
          <EntityView
            descriptor={deferredFormDescriptor}
            initialData={[{ id: '1', name: 'Ada' }]}
            actions={{ create: noopActions.create, update }}
          />
        </RelationOpsProvider>,
      )

      fireEvent.change(screen.getByPlaceholderText('Name'), { target: { value: 'Ada Lovelace' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))

      await waitFor(() => expect(update).toHaveBeenCalled())
      expect(ops.create).not.toHaveBeenCalled()
      expect(ops.remove).not.toHaveBeenCalled()
    })
  })

  describe('display-mode switcher (Kanban/Calendar/Graph)', () => {
    const treeDescriptor: ViewDescriptor<Contact> = { ...formDescriptor, viewType: 'tree' }

    it('defaults to List only — Kanban/Calendar/Graph stay unrendered, not merely disabled, until configured', () => {
      render(
        <EntityView
          descriptor={treeDescriptor}
          initialData={[{ id: '1', name: 'Ada' }]}
          actions={noopActions}
        />,
      )
      expect(screen.getByRole('button', { name: 'List', pressed: true })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Kanban' })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Calendar' })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Graph' })).not.toBeInTheDocument()
      // The List mode itself is unaffected — still the same grid as before.
      expect(screen.getByRole('grid')).toBeInTheDocument()
    })

    it('shows Kanban/Calendar/Graph once their field/flag is configured via Settings -> Views', () => {
      render(
        <EntityView
          descriptor={treeDescriptor}
          initialData={[{ id: '1', name: 'Ada' }]}
          actions={noopActions}
          viewFields={{ kanbanStatusField: 'status', calendarDateField: 'due_date', enableGraphs: true }}
        />,
      )
      expect(screen.getByRole('button', { name: 'Kanban' })).toBeEnabled()
      expect(screen.getByRole('button', { name: 'Calendar' })).toBeEnabled()
      expect(screen.getByRole('button', { name: 'Graph' })).toBeEnabled()
    })

    it("shows Kanban/Calendar/Graph from the module's own viewModeDefaults, with no Settings override at all", () => {
      const defaultedDescriptor: ViewDescriptor<Contact> = {
        ...treeDescriptor,
        viewModeDefaults: { kanbanStatusField: 'status', calendarDateField: 'due_date', enableGraphs: true },
      }
      render(
        <EntityView
          descriptor={defaultedDescriptor}
          initialData={[{ id: '1', name: 'Ada' }]}
          actions={noopActions}
        />,
      )
      expect(screen.getByRole('button', { name: 'Kanban' })).toBeEnabled()
      expect(screen.getByRole('button', { name: 'Calendar' })).toBeEnabled()
      expect(screen.getByRole('button', { name: 'Graph' })).toBeEnabled()
    })

    it('a non-null Settings override wins over the module default (including turning a mode back off)', () => {
      const defaultedDescriptor: ViewDescriptor<Contact> = {
        ...treeDescriptor,
        viewModeDefaults: { kanbanStatusField: 'status', enableGraphs: true },
      }
      render(
        <EntityView
          descriptor={defaultedDescriptor}
          initialData={[{ id: '1', name: 'Ada' }]}
          actions={noopActions}
          viewFields={{ kanbanStatusField: 'priority', calendarDateField: null, enableGraphs: false }}
        />,
      )
      expect(screen.getByRole('button', { name: 'Kanban' })).toBeEnabled()
      expect(screen.queryByRole('button', { name: 'Graph' })).not.toBeInTheDocument()
    })

    it('switching to Kanban with a configured status field renders real columns, not a placeholder', () => {
      const dealDescriptor: ViewDescriptor<Contact & { status?: string | null }> = {
        entity: 'crm',
        viewType: 'tree',
        fields: [
          { name: 'name', label: 'Name', type: 'text' },
          { name: 'status', label: 'Status', type: 'selection', selection: { options: ['open', 'won'] } },
        ],
      }
      render(
        <EntityView
          descriptor={dealDescriptor}
          initialData={[{ id: '1', name: 'Ada', status: 'open' }]}
          actions={noopActions as unknown as EntityActions<Contact & { status?: string | null }>}
          viewFields={{ kanbanStatusField: 'status', calendarDateField: null }}
        />,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Kanban' }))
      expect(screen.queryByText(/Kanban view is coming soon/)).not.toBeInTheDocument()
      expect(screen.getByRole('group', { name: 'open' })).toHaveTextContent('Ada')
    })

    it('shows Gantt only once BOTH its start and end fields resolve, and renders the timeline', () => {
      const taskDescriptor: ViewDescriptor<Contact & { start?: string | null; end?: string | null }> = {
        entity: 'crm',
        viewType: 'tree',
        fields: [
          { name: 'name', label: 'Name', type: 'text' },
          { name: 'start', label: 'Start', type: 'date' },
          { name: 'end', label: 'End', type: 'date' },
        ],
        viewModeDefaults: { ganttStartField: 'start' },
      }
      const acts = noopActions as unknown as EntityActions<Contact & { start?: string | null; end?: string | null }>
      const data = [{ id: '1', name: 'Ada', start: null, end: null }]
      const { unmount } = render(<EntityView descriptor={taskDescriptor} initialData={data} actions={acts} />)
      expect(screen.queryByRole('button', { name: 'Gantt' })).not.toBeInTheDocument()
      unmount()
      render(
        <EntityView
          descriptor={taskDescriptor}
          initialData={data}
          actions={acts}
          viewFields={{ kanbanStatusField: null, calendarDateField: null, ganttEndField: 'end' }}
        />,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Gantt' }))
      expect(screen.getByRole('button', { name: 'Day' })).toBeInTheDocument()
      expect(screen.getByRole('group', { name: 'Unscheduled' })).toHaveTextContent('Ada')
    })

    it('switching to Calendar with a configured date field renders a real month grid, not a placeholder', () => {
      const taskDescriptor: ViewDescriptor<Contact & { due_date?: string | null }> = {
        entity: 'crm',
        viewType: 'tree',
        fields: [
          { name: 'name', label: 'Name', type: 'text' },
          { name: 'due_date', label: 'Due date', type: 'date' },
        ],
      }
      render(
        <EntityView
          descriptor={taskDescriptor}
          initialData={[{ id: '1', name: 'Ada', due_date: null }]}
          actions={noopActions as unknown as EntityActions<Contact & { due_date?: string | null }>}
          viewFields={{ kanbanStatusField: null, calendarDateField: 'due_date' }}
        />,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Calendar' }))
      expect(screen.queryByText(/Calendar view is coming soon/)).not.toBeInTheDocument()
      expect(screen.getByRole('group', { name: 'Unscheduled' })).toHaveTextContent('Ada')
    })

    it('switching to Graph (enabled via Settings) swaps the content, not the grid — inert with no GraphOpsProvider', () => {
      render(
        <EntityView
          descriptor={treeDescriptor}
          initialData={[{ id: '1', name: 'Ada' }]}
          actions={noopActions}
          viewFields={{ kanbanStatusField: null, calendarDateField: null, enableGraphs: true }}
        />,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Graph' }))
      expect(screen.queryByRole('grid')).not.toBeInTheDocument()
      // No GraphOpsProvider mounted in this test tree — same inert-not-crashing
      // posture RelationOps takes for a host with no relation wiring.
      expect(screen.getByText(/Graph layouts are not available/)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Graph', pressed: true })).toBeInTheDocument()
    })

    it('switching to WBS hands the lazy WbsRenderer the module defaults', async () => {
      render(
        <EntityView
          descriptor={{ ...treeDescriptor, viewModeDefaults: { wbsParentField: 'parent_id', wbsGroupField: 'project_id', wbsOrderField: 'wbs_number', pertHoursField: 'planned_hours', kanbanStatusField: 'status' } }}
          initialData={[{ id: '1', name: 'Ada' }]}
          actions={noopActions}
        />,
      )
      fireEvent.click(screen.getByRole('button', { name: 'WBS' }))
      expect(screen.queryByRole('grid')).not.toBeInTheDocument()
      expect(await screen.findByTestId('wbs-renderer')).toHaveTextContent(
        JSON.stringify(['parent_id', 'project_id', ['wbs_number', 'name', 'status', null, null, 'planned_hours'], 'planned_hours']),
      )
    })

    it('switching to PERT hands the lazy PertRenderer the module defaults', async () => {
      const dep = { entity: 'project_task_dependency', fromField: 'depends_on_id', toField: 'task_id' }
      render(
        <EntityView
          descriptor={{ ...treeDescriptor, viewModeDefaults: { pertDependencies: dep, pertHoursField: 'planned_hours', ganttStartField: 'date_start', ganttEndField: 'deadline' } }}
          initialData={[{ id: '1', name: 'Ada' }]}
          actions={noopActions}
        />,
      )
      fireEvent.click(screen.getByRole('button', { name: 'PERT' }))
      expect(screen.queryByRole('grid')).not.toBeInTheDocument()
      expect(await screen.findByTestId('pert-renderer')).toHaveTextContent(
        JSON.stringify([dep, 'date_start', 'deadline', 'planned_hours', [null, 'name', null, 'date_start', 'deadline', 'planned_hours']]),
      )
    })

    it('OBS shows only when the list is pinned to one project, and renders for that id', async () => {
      const obs = { entity: 'project_obs_box', projectField: 'project_id', projectEntity: 'project', companyField: 'company_id' }
      const { unmount } = render(
        <EntityView descriptor={{ ...treeDescriptor, viewModeDefaults: { obs } }} initialData={[{ id: '1', name: 'Ada' }]} actions={noopActions} />,
      )
      expect(screen.queryByRole('button', { name: 'OBS' })).not.toBeInTheDocument()
      unmount()
      render(
        <EntityView
          descriptor={{ ...treeDescriptor, listFilter: { filter: { project_id: 'p1' } }, viewModeDefaults: { obs } }}
          initialData={[{ id: '1', name: 'Ada' }]}
          actions={noopActions}
        />,
      )
      fireEvent.click(screen.getByRole('button', { name: 'OBS' }))
      expect(screen.queryByRole('grid')).not.toBeInTheDocument()
      expect(await screen.findByTestId('obs-renderer')).toHaveTextContent('p1')
    })

    it('OBS follows the URL-seeded project filter: remounts on another project, falls back to a refiltered List when cleared', async () => {
      const obs = { entity: 'project_obs_box', projectField: 'project_id', projectEntity: 'project', companyField: 'company_id' }
      const listPage = vi.fn(async () => ({ records: [{ id: 'x', name: 'Fresh row' }], total: 1 }))
      const ops: RelationOps = { list: vi.fn(async () => []), get: vi.fn(), create: vi.fn(), remove: vi.fn(), listPage }
      const descriptor = {
        ...treeDescriptor,
        fields: [...treeDescriptor.fields, { name: 'project_id', label: 'Project id', type: 'text' as const }],
        viewModeDefaults: { obs },
      }
      const ui = () => (
        <RelationOpsProvider ops={ops}>
          <EntityView descriptor={descriptor} initialData={[{ id: '1', name: 'Old row' }]} actions={noopActions} />
        </RelationOpsProvider>
      )
      mockSearchParams = new URLSearchParams('filter[project_id]=p1')
      const { rerender } = render(ui())
      fireEvent.click(await screen.findByRole('button', { name: 'OBS' }))
      expect(await screen.findByTestId('obs-renderer')).toHaveTextContent('p1')
      mockSearchParams = new URLSearchParams('filter[project_id]=p2')
      rerender(ui())
      await waitFor(() => expect(screen.getByTestId('obs-renderer')).toHaveTextContent('p2'))
      fireEvent.click(screen.getByRole('button', { name: 'Remove filter: Project id = p2' }))
      await waitFor(() => expect(screen.queryByTestId('obs-renderer')).not.toBeInTheDocument())
      expect(screen.queryByRole('button', { name: 'OBS' })).not.toBeInTheDocument()
      // Unfiltered first page is the seeded one; the grid is back and was not left blank/stale.
      expect(await screen.findByText('Old row')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'List' })).toHaveAttribute('aria-pressed', 'true')
    })

    it('Risk shows only when pinned to one project; a persisted risk mode with no pin renders List', async () => {
      const risk = { entity: 'project_risk', linkEntity: 'project_risk_link', categoryEntity: 'project_risk_category', projectField: 'project_id', formPath: '/project/risks/:id' }
      useUiStore.setState({ viewMode: { [treeDescriptor.entity]: 'risk' } })
      const { unmount } = render(
        <EntityView descriptor={{ ...treeDescriptor, viewModeDefaults: { risk } }} initialData={[{ id: '1', name: 'Ada' }]} actions={noopActions} />,
      )
      expect(screen.queryByRole('button', { name: 'Risk' })).not.toBeInTheDocument()
      expect(screen.queryByTestId('risk-renderer')).not.toBeInTheDocument()
      expect(await screen.findByRole('grid')).toBeInTheDocument()
      unmount()
      useUiStore.setState({ viewMode: {} })
      render(
        <EntityView
          descriptor={{ ...treeDescriptor, listFilter: { filter: { project_id: 'p1' } }, viewModeDefaults: { risk } }}
          initialData={[{ id: '1', name: 'Ada' }]}
          actions={noopActions}
        />,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Risk' }))
      expect(await screen.findByTestId('risk-renderer')).toHaveTextContent('p1')
    })

    it('Insights and Matrices show only when pinned to one project, and render their lazy placeholders', async () => {
      const insights = { projectField: 'project_id', projectEntity: 'project', metricsPath: 'metrics', milestoneEntity: 'project_milestone' }
      const matrix = {
        projectField: 'project_id',
        raciEntity: 'project_task_raci',
        userLabelField: 'email',
        dependencies: { entity: 'project_task_dependency', fromField: 'depends_on_id', toField: 'task_id' },
        priorityField: 'priority',
        deadlineField: 'deadline',
        closedField: 'closed',
        urgentDays: 7,
        taskEntity: 'project_task',
        taskFormPath: '/project/tasks/:id',
      }
      const { unmount } = render(
        <EntityView descriptor={{ ...treeDescriptor, viewModeDefaults: { insights, matrix } }} initialData={[{ id: '1', name: 'Ada' }]} actions={noopActions} />,
      )
      expect(screen.queryByRole('button', { name: 'Insights' })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Matrices' })).not.toBeInTheDocument()
      unmount()
      render(
        <EntityView
          descriptor={{ ...treeDescriptor, listFilter: { filter: { project_id: 'p1' } }, viewModeDefaults: { insights, matrix } }}
          initialData={[{ id: '1', name: 'Ada' }]}
          actions={noopActions}
        />,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Insights' }))
      expect(screen.queryByRole('grid')).not.toBeInTheDocument()
      expect(await screen.findByTestId('insights-renderer')).toHaveTextContent(
        JSON.stringify(['p1', insights]),
      )
      fireEvent.click(screen.getByRole('button', { name: 'Matrices' }))
      expect(await screen.findByTestId('matrix-renderer')).toHaveTextContent(
        JSON.stringify(['p1', matrix]),
      )
    })

    it('a persisted insights or matrix mode with no pin falls back to the list', async () => {
      const insights = { projectField: 'project_id', projectEntity: 'project', metricsPath: 'metrics', milestoneEntity: 'project_milestone' }
      for (const mode of ['insights', 'matrix'] as const) {
        useUiStore.setState({ viewMode: { [treeDescriptor.entity]: mode } })
        const { unmount } = render(
          <EntityView descriptor={{ ...treeDescriptor, viewModeDefaults: { insights } }} initialData={[{ id: '1', name: 'Ada' }]} actions={noopActions} />,
        )
        expect(await screen.findByRole('grid')).toBeInTheDocument()
        unmount()
        useUiStore.setState({ viewMode: {} })
      }
    })

    it('switching to Graph with a GraphOpsProvider renders the real canvas, not the placeholder', async () => {
      const get = vi.fn(async () => ({ tiles: [] }))
      render(
        <GraphOpsProvider ops={{ get, save: vi.fn(async () => ({ ok: true }) as const) }}>
          <EntityView
            descriptor={treeDescriptor}
            initialData={[{ id: '1', name: 'Ada' }]}
            actions={noopActions}
            viewFields={{ kanbanStatusField: null, calendarDateField: null, enableGraphs: true }}
          />
        </GraphOpsProvider>,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Graph' }))
      await waitFor(() => expect(get).toHaveBeenCalledWith('crm'))
      expect(screen.queryByText(/Graph layouts are not available/)).not.toBeInTheDocument()
    })

    it('a Kanban drag is reflected in Graph mode without a page reload', async () => {
      // Regression guard: Graph used to read the page's ORIGINAL initialData
      // snapshot, unaffected by a Kanban/Calendar drag done in the same
      // client session (no navigation) — switching to Graph afterward showed
      // stale data until the next real page load. TreeRenderer now lifts a
      // single `liveRecords` state every mode reads from and Kanban/Calendar
      // report their optimistic updates back into it.
      const dealDescriptor: ViewDescriptor<Contact & { status?: string | null }> = {
        entity: 'crm',
        viewType: 'tree',
        fields: [
          { name: 'name', label: 'Name', type: 'text' },
          { name: 'status', label: 'Status', type: 'selection', selection: { options: ['open', 'won'] } },
        ],
      }
      const update = vi.fn(
        async (id: string, b: Partial<Contact & { status?: string | null }>) =>
          ({ id, name: 'Ada', ...b }) as Contact & { status?: string | null },
      )
      const actions: EntityActions<Contact & { status?: string | null }> = {
        create: vi.fn(async (b) => ({ id: 'x', name: '', ...b }) as Contact & { status?: string | null }),
        update,
      }
      const get = vi.fn(async () => ({
        tiles: [{ id: 't1', x: 0, y: 0, w: 6, h: 6, type: 'pie' as const, config: { groupByField: 'status' } }],
      }))
      render(
        <GraphOpsProvider ops={{ get, save: vi.fn(async () => ({ ok: true }) as const) }}>
          <EntityView
            descriptor={dealDescriptor}
            initialData={[{ id: '1', name: 'Ada', status: 'open' }]}
            actions={actions}
            viewFields={{ kanbanStatusField: 'status', calendarDateField: null, enableGraphs: true }}
          />
        </GraphOpsProvider>,
      )

      fireEvent.click(screen.getByRole('button', { name: 'Kanban' }))
      fireEvent.dragStart(screen.getByTestId('kanban-card-1'))
      fireEvent.dragOver(screen.getByRole('group', { name: 'won' }))
      fireEvent.drop(screen.getByRole('group', { name: 'won' }))
      await waitFor(() => expect(update).toHaveBeenCalledWith('1', { status: 'won' }))

      fireEvent.click(screen.getByRole('button', { name: 'Graph' }))
      await waitFor(() => expect(get).toHaveBeenCalledWith('crm'))
      expect(screen.getByText('won')).toBeInTheDocument()
      expect(screen.queryByText('open')).not.toBeInTheDocument()
    })

    it('persists the chosen mode per entity across remounts (useUiStore)', () => {
      const graphEnabled = { kanbanStatusField: null, calendarDateField: null, enableGraphs: true }
      const { unmount } = render(
        <EntityView
          descriptor={treeDescriptor}
          initialData={[{ id: '1', name: 'Ada' }]}
          actions={noopActions}
          viewFields={graphEnabled}
        />,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Graph' }))
      unmount()

      render(
        <EntityView
          descriptor={treeDescriptor}
          initialData={[{ id: '1', name: 'Ada' }]}
          actions={noopActions}
          viewFields={graphEnabled}
        />,
      )
      expect(screen.getByRole('button', { name: 'Graph', pressed: true })).toBeInTheDocument()
    })
  })

  describe('Create button', () => {
    const creatableList: ViewDescriptor<Contact> = {
      ...formDescriptor,
      viewType: 'tree',
      formPath: '/crm/:id',
      createPermission: 'crm:contacts:write',
    }

    it('is exported for the host title row and opens the empty form when granted', () => {
      useSessionStore.setState({ identity: identityWith(['crm:contacts:write']) })
      render(<CreateBar descriptor={creatableList} />)
      fireEvent.click(screen.getByRole('button', { name: 'Create' }))
      expect(pushMock).toHaveBeenCalledWith('/app/crm/new')
    })

    it('carries the list\'s filter[] params to the new form', () => {
      useSessionStore.setState({ identity: identityWith(['crm:contacts:write']) })
      mockSearchParams = new URLSearchParams('filter[project_id]=p1&page=2')
      render(<CreateBar descriptor={creatableList} />)
      fireEvent.click(screen.getByRole('button', { name: 'Create' }))
      expect(pushMock).toHaveBeenCalledWith('/app/crm/new?filter%5Bproject_id%5D=p1')
    })

    it('honors role wildcards from the session mirror', () => {
      useSessionStore.setState({ identity: identityWith(['*:*:*']) })
      render(<CreateBar descriptor={creatableList} />)
      expect(screen.getByRole('button', { name: 'Create' })).toBeInTheDocument()
    })

    it('stays hidden when the session lacks the permission', () => {
      useSessionStore.setState({ identity: identityWith(['crm:contacts:read']) })
      render(<CreateBar descriptor={creatableList} />)
      expect(screen.queryByRole('button', { name: 'Create' })).not.toBeInTheDocument()
    })

    it('stays hidden when the descriptor declares no createPermission (default-closed)', () => {
      useSessionStore.setState({ identity: identityWith(['*:*:*']) })
      const readOnly: ViewDescriptor<Contact> = { ...creatableList, createPermission: undefined }
      render(<CreateBar descriptor={readOnly} />)
      expect(screen.queryByRole('button', { name: 'Create' })).not.toBeInTheDocument()
    })

    it('is NOT rendered by the tree view itself when no title is passed — the host owns its own title-row placement', () => {
      useSessionStore.setState({ identity: identityWith(['*:*:*']) })
      render(
        <EntityView
          descriptor={creatableList}
          initialData={[{ id: '1', name: 'Ada' }]}
          actions={noopActions}
        />,
      )
      expect(screen.queryByRole('button', { name: 'Create' })).not.toBeInTheDocument()
    })

    it('renders alongside the title, on the SAME row as the search bar, when the catch-all route passes title', () => {
      useSessionStore.setState({ identity: identityWith(['*:*:*']) })
      render(
        <EntityView
          descriptor={creatableList}
          initialData={[{ id: '1', name: 'Ada' }]}
          actions={noopActions}
          title="Contacts"
        />,
      )
      expect(screen.getByRole('heading', { name: 'Contacts' })).toBeInTheDocument()
      expect(screen.getByPlaceholderText('Search…')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Create' })).toBeInTheDocument()
    })

    it('is NOT rendered on dashboards — tree views only', () => {
      useSessionStore.setState({ identity: identityWith(['*:*:*']) })
      const dash: ViewDescriptor<Contact> = { ...creatableList, viewType: 'dashboard' }
      render(
        <EntityView
          descriptor={dash}
          initialData={[]}
          actions={noopActions}
          widgets={[{ id: 'w1', title: 'Contacts', href: '/crm/list', count: 1 }]}
        />,
      )
      expect(screen.queryByRole('button', { name: 'Create' })).not.toBeInTheDocument()
    })
  })

  it('renders a hierarchical tree when records carry parent links', () => {
    const treeDescriptor: ViewDescriptor<Contact> = { ...formDescriptor, viewType: 'tree' }
    render(
      <EntityView
        descriptor={treeDescriptor}
        initialData={[
          { id: 'root', name: 'Root', parent_id: null },
          { id: 'child', name: 'Child', parent_id: 'root' },
        ]}
        actions={noopActions}
      />,
    )
    expect(screen.getByRole('tree')).toBeInTheDocument()
    expect(screen.getByText('Root')).toBeInTheDocument()
  })

  describe('hierarchy tree', () => {
    const treeDescriptor: ViewDescriptor<Contact> = { ...formDescriptor, viewType: 'tree' }
    const hierarchy: Contact[] = [
      { id: 'root', name: 'Root', parent_id: null },
      { id: 'beta', name: 'Beta', parent_id: 'root' },
      { id: 'alpha', name: 'Alpha', parent_id: 'root' },
    ]

    it('indents hierarchy levels by 16px, matching the list density contract', () => {
      render(<EntityView descriptor={treeDescriptor} initialData={hierarchy} actions={noopActions} />)
      expect(screen.getByRole('tree')).toHaveStyle({ '--TreeView-itemChildrenIndentation': '16px' })
    })

    it('keeps children in their loaded order when expanded', () => {
      render(<EntityView descriptor={treeDescriptor} initialData={hierarchy} actions={noopActions} />)
      const root = screen.getByRole('treeitem', { name: 'Root' })
      fireEvent.keyDown(root, { key: 'ArrowRight' })
      expect(root).toHaveAttribute('aria-expanded', 'true')
      const beta = screen.getByRole('treeitem', { name: 'Beta' })
      const alpha = screen.getByRole('treeitem', { name: 'Alpha' })
      // Beta precedes Alpha in the document, as loaded (not alphabetical).
      expect(beta.compareDocumentPosition(alpha) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })

    it('expands with ArrowRight, selects a child with the keyboard and collapses with ArrowLeft', () => {
      render(<EntityView descriptor={treeDescriptor} initialData={hierarchy} actions={noopActions} />)
      const root = screen.getByRole('treeitem', { name: 'Root' })
      expect(root).toHaveAttribute('aria-expanded', 'false')
      fireEvent.keyDown(root, { key: 'ArrowRight' })
      expect(root).toHaveAttribute('aria-expanded', 'true')
      const beta = screen.getByRole('treeitem', { name: 'Beta' })
      fireEvent.keyDown(root, { key: 'ArrowDown' })
      expect(document.activeElement).toBe(beta)
      fireEvent.keyDown(beta, { key: 'Enter' })
      expect(beta).toHaveAttribute('aria-selected', 'true')
      expect(root).toHaveAttribute('aria-selected', 'false')
      fireEvent.keyDown(beta, { key: 'ArrowLeft' })
      expect(document.activeElement).toBe(root)
      fireEvent.keyDown(root, { key: 'ArrowLeft' })
      expect(root).toHaveAttribute('aria-expanded', 'false')
    })

    it('draws the focused row with the list 2px inset focus outline', () => {
      render(<EntityView descriptor={treeDescriptor} initialData={hierarchy} actions={noopActions} />)
      const root = screen.getByRole('treeitem', { name: 'Root' })
      expect(root.querySelector('.MuiTreeItem-content')).not.toHaveAttribute('data-focused')
      fireEvent.keyDown(root, { key: 'ArrowRight' })
      fireEvent.keyDown(root, { key: 'ArrowDown' })
      const beta = screen.getByRole('treeitem', { name: 'Beta' })
      expect(document.activeElement).toBe(beta)
      // The focus outline rule only bites when MUI X marks the focused
      // row's content: assert the attribute, not just the generated rule.
      expect(beta.querySelector('.MuiTreeItem-content')).toHaveAttribute('data-focused')
      expect(root.querySelector('.MuiTreeItem-content')).not.toHaveAttribute('data-focused')
      const css = [...document.querySelectorAll('style')].map((s) => s.textContent ?? '').join('\n')
      expect(css).toContain('MuiTreeItem-content[data-focused]')
      expect(css).toContain('inset 0 0 0 2px')
    })
  })

  it('labels hierarchical tree items "<order> - <name>" by the order field', () => {
    type Row = { id: string; name: string; wbs_number: string; parent_id: string | null }
    const tasks: ViewDescriptor<Row> = {
      entity: 'project_task',
      viewType: 'tree',
      fields: [
        { name: 'wbs_number', label: 'Order', type: 'text' },
        { name: 'name', label: 'Name', type: 'text' },
      ],
      viewModeDefaults: { wbsOrderField: 'wbs_number' },
    }
    render(
      <EntityView
        descriptor={tasks}
        initialData={[
          { id: 'a', name: 'Design', wbs_number: '1', parent_id: null },
          { id: 'b', name: 'Mockups', wbs_number: '1.1', parent_id: 'a' },
        ]}
        actions={noopActions as unknown as EntityActions<Row>}
      />,
    )
    expect(screen.getByRole('tree')).toBeInTheDocument()
    expect(screen.getByText('1 - Design')).toBeInTheDocument()
  })

  it('renders a dashboard block per list view with its name and entry count', () => {
    const dashDescriptor: ViewDescriptor<Contact> = { ...formDescriptor, viewType: 'dashboard' }
    render(
      <EntityView
        descriptor={dashDescriptor}
        initialData={[]}
        actions={noopActions}
        widgets={[{ id: 'w1', title: 'Contacts', href: '/crm/list', count: 12 }]}
      />,
    )
    expect(screen.getByText('Contacts')).toBeInTheDocument()
    expect(screen.getByText('12')).toBeInTheDocument()
    // The block links to its list view through a client-side Next link (no full
    // page load): it prefetches on hover, never just for being on screen.
    const link = screen.getByRole('link')
    expect(link).toHaveAttribute('href', '/app/crm/list')
    expect(prefetchMock).not.toHaveBeenCalled()
    fireEvent.mouseEnter(link)
    expect(prefetchMock).toHaveBeenCalledWith('/app/crm/list')
  })

  it('lays dashboard tiles in one filling grid, not fixed 4-column cells', () => {
    // Settings -> Users has exactly three blocks; the old fixed lg:3 Grid
    // left the fourth cell empty on desktop. Tiles must share a single
    // auto-fit grid container (the settings-hub pattern) so empty tracks
    // collapse and the tiles stretch across the row.
    const dashDescriptor: ViewDescriptor<Contact> = { ...formDescriptor, viewType: 'dashboard' }
    render(
      <EntityView
        descriptor={dashDescriptor}
        initialData={[]}
        actions={noopActions}
        widgets={[
          { id: 'w1', title: 'Users', href: '/settings/users/accounts', count: 1 },
          { id: 'w2', title: 'Roles', href: '/settings/users/roles', count: 8 },
          { id: 'w3', title: 'Rights', href: '/settings/users/rights', count: 4 },
        ]}
      />,
    )
    const links = screen.getAllByRole('link')
    expect(links).toHaveLength(3)
    const container = links[0].parentElement?.parentElement
    expect(container).not.toBeNull()
    for (const link of links) {
      // Each tile sits in its own wrapper cell of the same grid container...
      expect(link.parentElement?.parentElement).toBe(container)
      // ...and no tile sits in a fixed-size MUI Grid cell any more.
      expect(link.parentElement?.className).not.toContain('MuiGrid')
    }
    expect(container?.className).toContain('MuiBox-root')
  })

  it('spaces dashboard tiles 16px apart with a 300px minimum tile width', () => {
    const dashDescriptor: ViewDescriptor<Contact> = { ...formDescriptor, viewType: 'dashboard' }
    render(
      <EntityView
        descriptor={dashDescriptor}
        initialData={[]}
        actions={noopActions}
        widgets={[{ id: 'w1', title: 'Contacts', href: '/crm/list', count: 12 }]}
      />,
    )
    const link = screen.getByRole('link')
    const container = link.parentElement?.parentElement
    expect(container).not.toBeNull()
    expect(getComputedStyle(container!).gap).toBe('16px')
    const cssText = Array.from(document.querySelectorAll('style'))
      .map((s) => s.textContent ?? '')
      .join('\n')
    expect(cssText).toContain('repeat(auto-fit, minmax(300px, 1fr))')
  })

  it('renders the descriptor dashboardLinks as tiles after the counts', () => {
    const dashDescriptor: ViewDescriptor<Contact> = {
      ...formDescriptor,
      viewType: 'dashboard',
      dashboardLinks: [
        { title: 'Workflows', description: 'Pages and the buttons between them', icon: 'diagram-project', path: '/website/workflows' },
      ],
    }
    render(
      <EntityView
        descriptor={dashDescriptor}
        initialData={[]}
        actions={noopActions}
        widgets={[{ id: 'w1', title: 'Pages', href: '/website/pages', count: 3 }]}
      />,
    )
    const links = screen.getAllByRole('link')
    expect(links.map((l) => l.getAttribute('href'))).toEqual(['/app/website/pages', '/app/website/workflows'])
    expect(links[1]).toHaveTextContent('Workflows')
    expect(links[1]).toHaveTextContent('Pages and the buttons between them')
    expect(links[1].querySelector('svg')).not.toBeNull()
    fireEvent.mouseEnter(links[1])
    expect(prefetchMock).toHaveBeenCalledWith('/app/website/workflows')
  })

  it('shows a dash for a dashboard block whose count failed to load', () => {
    const dashDescriptor: ViewDescriptor<Contact> = { ...formDescriptor, viewType: 'dashboard' }
    render(
      <EntityView
        descriptor={dashDescriptor}
        initialData={[]}
        actions={noopActions}
        widgets={[{ id: 'w1', title: 'Contacts', href: '/crm/list', count: null }]}
      />,
    )
    expect(screen.getByText('—')).toBeInTheDocument()
  })

  it('renders flat 56px links with the label first and the count as a separate element at the end', () => {
    const dashDescriptor: ViewDescriptor<Contact> = { ...formDescriptor, viewType: 'dashboard' }
    render(
      <EntityView
        descriptor={dashDescriptor}
        initialData={[]}
        actions={noopActions}
        widgets={[{ id: 'w1', title: 'Contacts', href: '/crm/list', count: 12 }]}
      />,
    )
    const link = screen.getByRole('link')
    expect(getComputedStyle(link).minHeight).toBe('56px')
    expect(getComputedStyle(link).display).toBe('flex')
    const label = screen.getByText('Contacts')
    const count = screen.getByText('12')
    expect(label).not.toBe(count)
    expect(link.contains(label)).toBe(true)
    expect(link.contains(count)).toBe(true)
    // Count sits at the end, in its own element, never fused into the label.
    expect(count).toBe(link.lastElementChild)
    expect(label.textContent).toBe('Contacts')
    expect(count.textContent).toBe('12')
  })

  it('warns instead of showing zero when a count fails to load', () => {
    const dashDescriptor: ViewDescriptor<Contact> = { ...formDescriptor, viewType: 'dashboard' }
    render(
      <EntityView
        descriptor={dashDescriptor}
        initialData={[]}
        actions={noopActions}
        widgets={[
          { id: 'w1', title: 'Contacts', href: '/crm/list', count: null },
          { id: 'w2', title: 'Pages', href: '/website/pages', count: 0 },
        ]}
      />,
    )
    expect(screen.getByText(/Some counts could not be loaded/)).toBeInTheDocument()
    expect(screen.getAllByText(/Contacts/).length).toBeGreaterThan(0)
    expect(screen.getByText('—')).toBeInTheDocument()
    // The failed count is unavailable, not zero: only the genuinely-zero
    // widget renders a 0, and the failed one renders no count number.
    const links = screen.getAllByRole('link')
    const failedLink = links.find((l) => l.textContent?.includes('Contacts'))!
    expect(failedLink).not.toHaveTextContent('0')
    const zeroLink = links.find((l) => l.textContent?.includes('Pages'))!
    expect(zeroLink).toHaveTextContent('0')
  })
})

describe('tree Distance column', () => {
  const treeDescriptor: ViewDescriptor<Contact> = { ...formDescriptor, viewType: 'tree' }
  it('shows a formatted Distance column when rows carry _distance_m', () => {
    render(
      <EntityView
        descriptor={treeDescriptor}
        initialData={[{ id: '1', name: 'A', _distance_m: 1500 } as Contact]}
        actions={noopActions}
      />,
    )
    expect(screen.getByText('Distance')).toBeInTheDocument()
    expect(screen.getByText(/^1[.,]5 km$/)).toBeInTheDocument()
  })
  it('has no Distance column otherwise', () => {
    render(<EntityView descriptor={treeDescriptor} initialData={[{ id: '1', name: 'A' }]} actions={noopActions} />)
    expect(screen.queryByText('Distance')).not.toBeInTheDocument()
  })
  it('never renders a geo field as a grid column (it stays a search-bar filter)', () => {
    const withGeo: ViewDescriptor<Contact> = {
      ...treeDescriptor,
      fields: [...treeDescriptor.fields, { name: 'geo_location', label: 'Map spot', type: 'geo', widget: 'point' }],
    }
    render(<EntityView descriptor={withGeo} initialData={[{ id: '1', name: 'A' }]} actions={noopActions} />)
    expect(screen.queryByText('Map spot')).not.toBeInTheDocument()
  })
})

describe('newFormSeed', () => {
  const tasks: ViewDescriptor<{ id: string }> = {
    entity: 'project_task',
    viewType: 'form',
    fields: [
      { name: 'name', label: 'Name', type: 'text' },
      { name: 'active', label: 'Active', type: 'boolean' },
      { name: 'project_id', label: 'Project', type: 'relation', relation: { entity: 'project', kind: 'many2one' } },
    ],
  }

  it('seeds many2one fields only from filter[] params', () => {
    const params = new URLSearchParams('filter[project_id]=p1&filter[active]=true&filter[name]=x')
    expect(newFormSeed(tasks, params)).toEqual({ project_id: 'p1' })
  })

  it('seeds nothing without params', () => {
    expect(newFormSeed(tasks, null)).toEqual({})
  })
})

describe('DisplayModeSwitcher on phone', () => {
  const taskDescriptor: ViewDescriptor<Contact & { start?: string | null; end?: string | null }> = {
    entity: 'crm',
    viewType: 'tree',
    fields: [
      { name: 'name', label: 'Name', type: 'text' },
      { name: 'start', label: 'Start', type: 'date' },
      { name: 'end', label: 'End', type: 'date' },
    ],
    viewModeDefaults: { kanbanStatusField: 'name', calendarDateField: 'start', ganttStartField: 'start', ganttEndField: 'end' },
  }
  const renderTasks = () =>
    render(
      <EntityView
        descriptor={taskDescriptor}
        initialData={[{ id: '1', name: 'Ada', start: null, end: null }]}
        actions={noopActions as unknown as EntityActions<Contact & { start?: string | null; end?: string | null }>}
      />,
    )

  it('shows one "Display mode: <mode>" button instead of the toggle group on phone', () => {
    setViewportWidth(390)
    renderTasks()
    expect(screen.queryByRole('group', { name: 'Display mode' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Display mode: List' })).toBeInTheDocument()
  })

  it('switches mode from the menu', () => {
    setViewportWidth(390)
    renderTasks()
    fireEvent.click(screen.getByRole('button', { name: 'Display mode: List' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Gantt' }))
    expect(screen.getByTestId('gantt-track')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Display mode: Gantt' })).toBeInTheDocument()
  })

  it('keeps the toggle group at desktop width', () => {
    renderTasks()
    expect(screen.getByRole('group', { name: 'Display mode' })).toBeInTheDocument()
  })

  it('marks the phone mode button as a menu and places the banner slot before it', () => {
    setViewportWidth(390)
    renderTasks()
    expect(screen.getByRole('button', { name: /Display mode/ })).toHaveAttribute('aria-haspopup', 'menu')
    const bannerSlot = document.querySelector('[data-banner-slot]')!
    const modeButton = screen.getByRole('button', { name: /Display mode/ })
    expect(bannerSlot.compareDocumentPosition(modeButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('marks the selected desktop mode with bold weight and a 2px primary underline', () => {
    renderTasks()
    const selected = screen.getByRole('button', { name: 'List', pressed: true })
    expect(selected).toHaveStyle({ fontWeight: '700' })
    expect(selected).toHaveStyle({ boxShadow: 'inset 0 -2px 0 currentColor' })
    expect(screen.getByRole('button', { name: 'Kanban' })).not.toHaveStyle({ fontWeight: '700' })
  })

  it('falls back to List when the persisted mode is no longer enabled', () => {
    useUiStore.setState({ viewMode: { crm: 'kanban' } })
    const listOnly: ViewDescriptor<Contact> = {
      entity: 'crm',
      viewType: 'tree',
      fields: [{ name: 'name', label: 'Name', type: 'text' }],
    }
    render(<EntityView descriptor={listOnly} initialData={[{ id: '1', name: 'Ada' }]} actions={noopActions} />)
    expect(screen.getByRole('grid')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Kanban' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'List', pressed: true })).toBeInTheDocument()
  })
})

describe('List on phone (390px)', () => {
  const list: ViewDescriptor<Contact> = {
    entity: 'crm',
    viewType: 'tree',
    formPath: '/crm/:id',
    createPermission: 'crm:crm:write',
    fields: [
      { name: 'name', label: 'Name', type: 'text' },
      { name: 'email', label: 'Email', type: 'text' },
    ],
  }
  const renderList = () => {
    useSessionStore.setState({ identity: identityWith(['*:*:*']) })
    return render(<EntityView descriptor={list} initialData={[{ id: '1', name: 'Ada' }]} actions={noopActions} title="Contacts" />)
  }

  // Defect: title, search bar and Create shared one row, squeezing the search
  // field to ~85px and pushing Create past the page inset.
  it('wraps the title row so the search bar takes its own full-width line', () => {
    setViewportWidth(390)
    renderList()
    expect(screen.getByTestId('list-title-row')).toHaveStyle({ flexWrap: 'wrap' })
    expect(screen.getByTestId('list-search-slot')).toHaveStyle({ flexBasis: '100%', order: '1' })
  })

  // Defect: the grid squeezed every column into the screen width ("N", "We…").
  it('scrolls grid columns sideways inside the grid wrapper only', () => {
    setViewportWidth(390)
    renderList()
    expect(screen.getByTestId('list-grid')).toHaveStyle({ overflowX: 'auto' })
    // The 140px column minWidth itself is checked in a real browser (jsdom gives the grid 0px).
  })

  // Defect: the full-width search field pushed Select all past the page inset.
  it('lets the search bar share its line with Select all', () => {
    setViewportWidth(390)
    renderList()
    const bar = screen.getByPlaceholderText('Search…').closest('.MuiTextField-root')!.parentElement!.parentElement!
    expect(bar).toHaveStyle({ flex: '1', minWidth: '0' })
    // Defect: Select all was a 26px-high target.
    expect(screen.getByRole('button', { name: /Select all/ })).toHaveStyle({ minHeight: '40px' })
  })

  // Defect: Create was a 33px-high target.
  it('gives Create a 40px touch target', () => {
    setViewportWidth(390)
    renderList()
    expect(screen.getByRole('button', { name: 'Create' })).toHaveStyle({ minHeight: '40px' })
  })

  it('keeps the one-row header at desktop width', () => {
    renderList()
    expect(screen.getByTestId('list-title-row')).not.toHaveStyle({ flexWrap: 'wrap' })
    expect(screen.getByTestId('list-grid')).not.toHaveStyle({ overflowX: 'auto' })
  })

  it('wraps phone actions onto their own row instead of exceeding the grid', () => {
    setViewportWidth(390)
    renderList()
    expect(screen.getByTestId('list-search-row')).toHaveStyle({ flexWrap: 'wrap' })
    expect(screen.getByRole('heading', { name: 'Contacts' })).toHaveStyle({ minWidth: '0px' })
  })

  // Regression: `px: 12` in the grid sx is MUI's 8px spacing scale (96px per
  // side), so each column's min-content exceeded its computed width, the
  // 48px selection header rendered at 192px and every list overflowed by
  // ~149px. The inset must stay a literal 12px (DESIGN.md cell inset).
  it('gives grid cells and headers a literal 12px inset, not the spacing scale', async () => {
    renderList()
    await screen.findByText('Ada')
    const header = document.querySelector<HTMLElement>('.MuiDataGrid-columnHeader')!
    const cell = document.querySelector<HTMLElement>('.MuiDataGrid-cell')!
    expect(window.getComputedStyle(header).paddingLeft).toBe('12px')
    expect(window.getComputedStyle(header).paddingRight).toBe('12px')
    expect(window.getComputedStyle(cell).paddingLeft).toBe('12px')
    expect(window.getComputedStyle(header).overflowX).toBe('hidden')
  })

  it('hides Create from a reader while keeping search and selection on phone', () => {
    setViewportWidth(390)
    useSessionStore.setState({ identity: identityWith(['crm:crm:read']) })
    render(<EntityView descriptor={list} initialData={[{ id: '1', name: 'Ada' }]} actions={noopActions} title="Contacts" />)
    expect(screen.queryByRole('button', { name: 'Create' })).not.toBeInTheDocument()
    expect(screen.getByPlaceholderText('Search…')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Select all/ })).toBeInTheDocument()
  })

  it('badges two individually checked rows and offers their bulk actions', () => {
    useSessionStore.setState({ identity: identityWith(['*:*:*']) })
    render(
      <EntityView
        descriptor={list}
        initialData={[
          { id: '1', name: 'Ada' },
          { id: '2', name: 'Grace' },
        ]}
        actions={noopActions}
        title="Contacts"
      />,
    )
    const checkboxes = screen.getAllByRole('checkbox')
    fireEvent.click(checkboxes[1])
    fireEvent.click(checkboxes[2])
    expect(screen.getByText('2')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Actions' })).toBeInTheDocument()
  })

  it('shows no selection bar when no rows are loaded', () => {
    useSessionStore.setState({ identity: identityWith(['*:*:*']) })
    render(<EntityView descriptor={list} initialData={[]} actions={noopActions} title="Contacts" />)
    expect(screen.queryByRole('button', { name: /Select all/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Actions' })).not.toBeInTheDocument()
  })
})

describe('grid density (useGridMetrics)', () => {
  const list: ViewDescriptor<Contact> = {
    entity: 'crm',
    viewType: 'tree',
    formPath: '/crm/:id',
    createPermission: 'crm:crm:write',
    fields: [{ name: 'name', label: 'Name', type: 'text' }],
  }
  // The viewport stub only evaluates width queries, so `(pointer: coarse)`
  // would always read as matching. Override that one query only, restore after.
  function setPointerCoarse(coarse: boolean): () => void {
    const previous = window.matchMedia
    window.matchMedia = ((query: string) => {
      if (query.includes('(pointer: coarse)')) {
        return {
          get matches() { return coarse },
          media: query,
          onchange: null,
          addListener: () => {},
          removeListener: () => {},
          addEventListener: () => {},
          removeEventListener: () => {},
          dispatchEvent: () => false,
        } as MediaQueryList
      }
      return previous(query)
    }) as typeof window.matchMedia
    return () => { window.matchMedia = previous }
  }

  it('renders 40px rows and a 36px header on a fine pointer at 1280px', async () => {
    setViewportWidth(1280)
    const restore = setPointerCoarse(false)
    try {
      useSessionStore.setState({ identity: identityWith(['*:*:*']) })
      render(<EntityView descriptor={list} initialData={[{ id: '1', name: 'Ada' }]} actions={noopActions} title="Contacts" />)
      await screen.findByText('Ada')
      const row = document.querySelector<HTMLElement>('.MuiDataGrid-row')!
      expect(row.style.minHeight).toBe('40px')
      const gridRoot = document.querySelector<HTMLElement>('.MuiDataGrid-root')!
      expect(gridRoot.style.getPropertyValue('--DataGrid-headerHeight').trim()).toBe('36px')
    } finally { restore() }
  })

  it('renders 48px rows and a 44px header on a coarse pointer at 1280px', async () => {
    setViewportWidth(1280)
    const restore = setPointerCoarse(true)
    try {
      useSessionStore.setState({ identity: identityWith(['*:*:*']) })
      render(<EntityView descriptor={list} initialData={[{ id: '1', name: 'Ada' }]} actions={noopActions} title="Contacts" />)
      await screen.findByText('Ada')
      const row = document.querySelector<HTMLElement>('.MuiDataGrid-row')!
      expect(row.style.minHeight).toBe('48px')
      const gridRoot = document.querySelector<HTMLElement>('.MuiDataGrid-root')!
      expect(gridRoot.style.getPropertyValue('--DataGrid-headerHeight').trim()).toBe('44px')
    } finally { restore() }
  })
})
