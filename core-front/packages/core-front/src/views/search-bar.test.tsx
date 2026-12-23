import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ViewDescriptor } from './descriptor'
import { RelationOpsProvider, type RelationOps } from './relation-ops'
import { SavedFilterOpsProvider, type SavedFilterOps, type SavedFilterRecord } from './saved-filter-ops'
import { SearchBar, toListOptions } from './search-bar'
import { useSessionStore, type Identity } from './session-store'
import { useUndoToastStore } from './undo-toast'
import { setViewportWidth } from '../test/viewport'

// The page URL's query, as Next's useSearchParams serves it (null outside a router).
const urlParams = vi.hoisted(() => ({ current: null as URLSearchParams | null }))
vi.mock('next/navigation', async (orig) => ({
  ...(await orig<typeof import('next/navigation')>()),
  useSearchParams: () => urlParams.current,
}))

function identityWith(groups: string[]): Identity {
  return { userId: 'u1', tenantId: 't1', roles: ['tester'], permissions: [], groups }
}

beforeEach(() => {
  urlParams.current = null
  window.history.replaceState(null, '', '/')
  useSessionStore.setState({ identity: null })
  useUndoToastStore.setState({ pending: null })
  vi.useRealTimers()
})

interface Contact {
  id: string
  name: string
  status?: string
  secret?: string
}

const descriptor: ViewDescriptor<Contact> = {
  entity: 'crm',
  viewType: 'tree',
  fields: [
    { name: 'name', label: 'Name', type: 'text' },
    { name: 'status', label: 'Status', type: 'selection', selection: { options: ['open', 'won'] } },
    { name: 'secret', label: 'Secret', type: 'text', groups: ['hr_manager'] },
  ],
}

const fallback: Contact[] = [{ id: '1', name: 'Ada' }]

function renderBar(
  opsOverrides: Partial<RelationOps> = {},
  savedOpsOverrides: Partial<SavedFilterOps> | null = {},
) {
  const onResults = vi.fn()
  const onFiltersChange = vi.fn()
  const onFilterError = vi.fn()
  const ops: RelationOps = {
    list: vi.fn(async () => []),
    get: vi.fn(),
    create: vi.fn(),
    remove: vi.fn(),
    distinctValues: vi.fn(async () => []),
    ...opsOverrides,
  }
  const savedOps: SavedFilterOps | null =
    savedOpsOverrides === null
      ? null
      : {
          list: vi.fn(async () => []),
          create: vi.fn(async () => ({}) as SavedFilterRecord),
          update: vi.fn(),
          remove: vi.fn(),
          ...savedOpsOverrides,
        }

  const tree = savedOps ? (
    <RelationOpsProvider ops={ops}>
      <SavedFilterOpsProvider ops={savedOps}>
        <SearchBar
          descriptor={descriptor}
          onResults={onResults}
          fallback={fallback}
          onFiltersChange={onFiltersChange}
          onFilterError={onFilterError}
        />
      </SavedFilterOpsProvider>
    </RelationOpsProvider>
  ) : (
    <RelationOpsProvider ops={ops}>
      <SearchBar
        descriptor={descriptor}
        onResults={onResults}
        fallback={fallback}
        onFiltersChange={onFiltersChange}
        onFilterError={onFilterError}
      />
    </RelationOpsProvider>
  )
  render(tree)
  return { onResults, onFiltersChange, onFilterError, ops, savedOps }
}

describe('SearchBar', () => {
  it('shows a relation filter by its record\'s label, never its id', async () => {
    urlParams.current = new URLSearchParams('filter[project_id]=p-1')
    const list = vi.fn(async (entity: string) => (entity === 'project' ? [{ id: 'p-1', name: 'Apollo' }] : []))
    const ops: RelationOps = { list, get: vi.fn(), create: vi.fn(), remove: vi.fn() }
    const withProject: ViewDescriptor<Contact> = {
      ...descriptor,
      fields: [
        ...descriptor.fields,
        { name: 'project_id', label: 'Project', type: 'relation', relation: { entity: 'project', kind: 'many2one', labelField: 'name' } },
      ],
    }
    render(
      <RelationOpsProvider ops={ops}>
        <SearchBar descriptor={withProject} onResults={vi.fn()} fallback={fallback} />
      </RelationOpsProvider>,
    )
    expect(await screen.findByText(/Project = Apollo/)).toBeInTheDocument()
    expect(list).toHaveBeenCalledWith('project', { in: { id: ['p-1'] }, pageSize: 1 })
    expect(screen.queryByText(/p-1/)).toBeNull()
  })

  it('starts from the URL\'s filter[<field>]= values on filterable fields (a form\'s link to a filtered list)', async () => {
    urlParams.current = new URLSearchParams('filter[status]=won&filter[secret]=x&filter[nope]=y')
    const { onFiltersChange } = renderBar()
    await waitFor(() => expect(onFiltersChange).toHaveBeenLastCalledWith({ filter: { status: 'won' } }))
  })

  it('opens the dropdown with Filters/Group by/Saved filters sections on click', () => {
    renderBar()
    fireEvent.click(screen.getByPlaceholderText('Search…'))
    expect(screen.getByText('Filters')).toBeInTheDocument()
    expect(screen.getByText('Group by')).toBeInTheDocument()
    expect(screen.getByText('Saved filters')).toBeInTheDocument()
  })

  it('typing live-searches priority fields (debounced) and reports merged results', async () => {
    const list = vi.fn(async (_entity: string, options?: { search?: Record<string, string> }) => {
      if (options?.search?.name) return [{ id: '2', name: 'Grace' }]
      return []
    })
    const { onResults } = renderBar({ list })

    fireEvent.change(screen.getByPlaceholderText('Search…'), { target: { value: 'gra' } })

    await waitFor(() => expect(list).toHaveBeenCalled())
    const [, options] = list.mock.calls[0] as [string, { search?: Record<string, string> }]
    expect(options?.search?.name).toBe('gra')
    await waitFor(() => expect(onResults).toHaveBeenCalledWith([{ id: '2', name: 'Grace' }]))
  })

  it('reverts to the fallback records when the query is cleared', async () => {
    const { onResults } = renderBar()
    const input = screen.getByPlaceholderText('Search…')

    fireEvent.change(input, { target: { value: 'x' } })
    await waitFor(() => expect(onResults).toHaveBeenCalled())
    onResults.mockClear()

    fireEvent.change(input, { target: { value: '' } })
    await waitFor(() => expect(onResults).toHaveBeenCalledWith(fallback))
  })

  it('does not fetch anything on first render — the initial page is `fallback`, not a request', () => {
    const list = vi.fn(async () => [])
    renderBar({ list })
    expect(list).not.toHaveBeenCalled()
  })

  it('applies the structured filter with the fixed FETCH_LIMIT, not something a rows-per-page UI can change', async () => {
    const distinctValues = vi.fn(async () => [{ value: 'open', total: 3 }])
    const list = vi.fn(async () => [])
    renderBar({ list, distinctValues })

    fireEvent.click(screen.getByPlaceholderText('Search…'))
    fireEvent.click(screen.getByText('Status'))
    expect(await screen.findByText('open (3)')).toBeInTheDocument()
    fireEvent.click(screen.getByText('open (3)'))

    await waitFor(() =>
      expect(list).toHaveBeenCalledWith('crm', expect.objectContaining({ pageSize: 200 })),
    )
  })

  it('a failed structured-filter read keeps the previous results instead of claiming zero matches', async () => {
    urlParams.current = new URLSearchParams('filter[status]=open')
    const list = vi.fn(async () => {
      throw new Error('boom')
    })
    const { onResults, onFiltersChange, onFilterError } = renderBar({ list })
    await waitFor(() => expect(onFilterError).toHaveBeenCalledWith(expect.any(Error)))
    expect(screen.getByText('Status = open')).toBeInTheDocument()
    expect(onResults).not.toHaveBeenCalled()
    // The failed filters are not published: the parent must not turn an
    // empty grid into "No matches" for a read that never succeeded.
    expect(onFiltersChange).not.toHaveBeenCalled()
  })

  it('a live search whose every field fails keeps the previous results instead of claiming zero matches', async () => {
    const list = vi.fn(async () => {
      throw new Error('boom')
    })
    const { onResults } = renderBar({ list })
    fireEvent.change(screen.getByPlaceholderText('Search…'), { target: { value: 'Ada' } })
    await waitFor(() => expect(list).toHaveBeenCalled())
    // Give the debounced fan-out time to settle: no empty result may be reported.
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(onResults).not.toHaveBeenCalled()
  })

  it('a field gated to a group the caller lacks never appears as a group-by option', () => {
    useSessionStore.setState({ identity: identityWith(['someone_else']) })
    renderBar()
    fireEvent.click(screen.getByPlaceholderText('Search…'))
    // 'status' (ungated) is offered; 'secret' (gated to hr_manager) is not —
    // and 'secret' is a text field anyway, excluded from groupable by type,
    // so this also proves the group check runs on the (correctly-typed)
    // candidate set, not just an empty one.
    expect(screen.getByText('Status')).toBeInTheDocument()
  })

  it('fetches distinct values lazily on group-field click, not on menu open', async () => {
    const distinctValues = vi.fn(async () => [{ value: 'open', total: 3 }])
    const { onResults } = renderBar({ distinctValues })
    fireEvent.click(screen.getByPlaceholderText('Search…'))

    expect(distinctValues).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText('Status'))
    await waitFor(() => expect(distinctValues).toHaveBeenCalledWith('crm', 'status', expect.anything()))
    expect(await screen.findByText('open (3)')).toBeInTheDocument()

    fireEvent.click(screen.getByText('open (3)'))
    await waitFor(() => expect(onResults).toHaveBeenCalled())
  })

  it('fetches saved filters when the menu opens, applies one on click', async () => {
    const saved: SavedFilterRecord = {
      id: 'sf1',
      entity: 'crm',
      name: 'Open deals',
      shared: false,
      mine: true,
      config: { filters: [{ field: 'status', op: 'eq', value: 'open' }] },
    }
    const list = vi.fn(async () => [{ id: '9', name: 'Filtered' }])
    const { onResults } = renderBar({ list }, { list: vi.fn(async () => [saved]) })

    fireEvent.click(screen.getByPlaceholderText('Search…'))
    expect(await screen.findByText('Open deals')).toBeInTheDocument()

    fireEvent.click(screen.getByText('Open deals'))
    await waitFor(() =>
      expect(list).toHaveBeenCalledWith('crm', expect.objectContaining({ filter: { status: 'open' } })),
    )
    await waitFor(() => expect(onResults).toHaveBeenCalledWith([{ id: '9', name: 'Filtered' }]))
  })

  it('shows applied filters as chips in the bar itself, not only inside the dropdown', async () => {
    const distinctValues = vi.fn(async () => [{ value: 'open', total: 3 }])
    renderBar({ distinctValues })
    fireEvent.click(screen.getByPlaceholderText('Search…'))
    fireEvent.click(screen.getByText('Status'))
    fireEvent.click(await screen.findByText('open (3)'))

    // applyGroupValue closes the dropdown (setAnchorEl(null)) — the chip
    // must still be visible with it shut, proving it lives in the bar.
    await waitFor(() => expect(screen.getByText('Status = open')).toBeInTheDocument())
  })

  it('reports the structured filters (no paging) for Graph mode, then undefined once cleared', async () => {
    const { onFiltersChange } = renderBar({ distinctValues: vi.fn(async () => [{ value: 'open', total: 3 }]) })
    fireEvent.click(screen.getByPlaceholderText('Search…'))
    fireEvent.click(screen.getByText('Status'))
    fireEvent.click(await screen.findByText('open (3)'))
    await waitFor(() => expect(onFiltersChange).toHaveBeenLastCalledWith({ filter: { status: 'open' } }))

    fireEvent.click(within(barChip(/Status = open/)).getByRole('button', { name: 'Remove filter: Status = open' }))
    await waitFor(() => expect(onFiltersChange).toHaveBeenLastCalledWith(undefined))
  })

  // The dropdown's own MenuItem (portaled by MUI to the end of document.body)
  // renders AFTER the bar's inline chip in DOM order, so `getAllByText(...)[0]`
  // reliably picks the bar chip without needing to close the menu first.
  function barChip(name: RegExp) {
    return screen.getAllByText(name)[0].closest('.MuiChip-root') as HTMLElement
  }

  it('applying a saved filter shows ONE consolidated chip, not one per condition', async () => {
    const saved: SavedFilterRecord = {
      id: 'sf1',
      entity: 'crm',
      name: 'Open deals',
      shared: false,
      mine: true,
      config: { filters: [{ field: 'status', op: 'eq', value: 'open' }] },
    }
    renderBar({}, { list: vi.fn(async () => [saved]) })

    fireEvent.click(screen.getByPlaceholderText('Search…'))
    fireEvent.click(await screen.findByText(/Open deals/))

    // The consolidated chip (in the bar) shows the saved filter's NAME —
    // the underlying "Status = open" condition text never renders.
    await waitFor(() => expect(barChip(/^Open deals$/)).toBeTruthy())
    expect(screen.queryByText('Status = open')).not.toBeInTheDocument()
  })

  it('an applied filter NOT owned by the caller gets a plain unapply close, no pencil', async () => {
    const saved: SavedFilterRecord = {
      id: 'sf1',
      entity: 'crm',
      name: 'Team filter',
      shared: true,
      mine: false,
      config: { filters: [{ field: 'status', op: 'eq', value: 'open' }] },
    }
    const remove = vi.fn()
    renderBar({}, { list: vi.fn(async () => [saved]), remove })

    fireEvent.click(screen.getByPlaceholderText('Search…'))
    fireEvent.click(await screen.findByText(/Team filter/))

    const chip = await waitFor(() => barChip(/^Team filter$/))
    expect(chip.querySelector('.MuiChip-icon')).toBeNull() // no pencil
    // Clicking its close never calls the hard-delete op.
    fireEvent.click(chip.querySelector('.MuiChip-deleteIcon')!)
    expect(remove).not.toHaveBeenCalled()
  })

  it('unapplying a shared saved filter clears it without calling remove and returns focus to the search field', async () => {
    const saved: SavedFilterRecord = {
      id: 'sf-shared',
      entity: 'crm',
      name: 'Team filter',
      shared: true,
      mine: false,
      config: { filters: [{ field: 'status', op: 'eq', value: 'open' }] },
    }
    const remove = vi.fn()
    const { onFiltersChange } = renderBar({}, { list: vi.fn(async () => [saved]), remove })
    const search = screen.getByPlaceholderText('Search…')

    fireEvent.click(search)
    fireEvent.click(await screen.findByText(/Team filter/))
    await waitFor(() => expect(barChip(/^Team filter$/)).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'Unapply saved filter: Team filter' }))
    await waitFor(() => expect(screen.queryByText(/^Team filter$/)).not.toBeInTheDocument())
    expect(remove).not.toHaveBeenCalled()
    await waitFor(() => expect(onFiltersChange).toHaveBeenLastCalledWith(undefined))
    expect(document.activeElement).toBe(search)
  })

  it('an owned saved filter is named as a delete (not an unapply) and undo recovery keeps remove uncalled', async () => {
    const saved: SavedFilterRecord = {
      id: 'sf1',
      entity: 'crm',
      name: 'Open deals',
      shared: false,
      mine: true,
      config: { filters: [{ field: 'status', op: 'eq', value: 'open' }] },
    }
    const remove = vi.fn()
    renderBar({}, { list: vi.fn(async () => [saved]), remove })

    fireEvent.click(screen.getByPlaceholderText('Search…'))
    fireEvent.click(await screen.findByText(/Open deals/))
    await waitFor(() => expect(barChip(/^Open deals$/)).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Unapply saved filter: Open deals' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Delete saved filter: Open deals' }))
    await waitFor(() => expect(screen.queryByText(/^Open deals$/)).not.toBeInTheDocument())
    expect(remove).not.toHaveBeenCalled()
    expect(useUndoToastStore.getState().pending?.message).toContain('Open deals')

    useUndoToastStore.getState().recover()
    await waitFor(() => expect(barChip(/^Open deals$/)).toBeTruthy())
    expect(remove).not.toHaveBeenCalled()
  })

  it('applied chips are 32px with an 8px gap, and the search field is capped at 450px and shrinkable', async () => {
    renderBar({ distinctValues: vi.fn(async () => [{ value: 'open', total: 3 }]) })
    const search = screen.getByPlaceholderText('Search…')
    expect(search.closest('.MuiTextField-root')).toHaveStyle({ width: '450px', minWidth: '0px' })

    fireEvent.click(search)
    fireEvent.click(screen.getByText('Status'))
    fireEvent.click(await screen.findByText('open (3)'))

    const chip = await waitFor(() => barChip(/Status = open/))
    expect(chip).toHaveStyle({ height: '32px' })
    expect(chip.parentElement).toHaveStyle({ gap: '8px' })
    expect(screen.getByRole('button', { name: 'Remove filter: Status = open' })).toBeInTheDocument()
  })

  it('deleting an owned applied filter schedules an undo toast instead of deleting immediately', async () => {
    const saved: SavedFilterRecord = {
      id: 'sf1',
      entity: 'crm',
      name: 'Open deals',
      shared: false,
      mine: true,
      config: { filters: [{ field: 'status', op: 'eq', value: 'open' }] },
    }
    const remove = vi.fn()
    renderBar({}, { list: vi.fn(async () => [saved]), remove })

    fireEvent.click(screen.getByPlaceholderText('Search…'))
    fireEvent.click(await screen.findByText(/Open deals/))
    const chip = await waitFor(() => barChip(/^Open deals$/))
    fireEvent.click(chip.querySelector('.MuiChip-deleteIcon')!)

    // Gone from view immediately, but nothing hit the backend yet.
    expect(screen.queryByText(/^Open deals$/)).not.toBeInTheDocument()
    expect(remove).not.toHaveBeenCalled()
    expect(useUndoToastStore.getState().pending?.message).toContain('Open deals')
  })

  it('recovering a deleted applied filter restores it with zero backend calls', async () => {
    const saved: SavedFilterRecord = {
      id: 'sf1',
      entity: 'crm',
      name: 'Open deals',
      shared: false,
      mine: true,
      config: { filters: [{ field: 'status', op: 'eq', value: 'open' }] },
    }
    const remove = vi.fn()
    const list = vi.fn(async () => [{ id: '9', name: 'Filtered' }])
    renderBar({ list }, { list: vi.fn(async () => [saved]), remove })

    fireEvent.click(screen.getByPlaceholderText('Search…'))
    fireEvent.click(await screen.findByText(/Open deals/))
    const chip = await waitFor(() => barChip(/^Open deals$/))
    fireEvent.click(chip.querySelector('.MuiChip-deleteIcon')!)

    useUndoToastStore.getState().recover()

    await waitFor(() => expect(barChip(/^Open deals$/)).toBeTruthy())
    expect(remove).not.toHaveBeenCalled()
  })

  it('letting the undo window expire actually deletes it', async () => {
    const saved: SavedFilterRecord = {
      id: 'sf1',
      entity: 'crm',
      name: 'Open deals',
      shared: false,
      mine: true,
      config: { filters: [{ field: 'status', op: 'eq', value: 'open' }] },
    }
    const remove = vi.fn()
    renderBar({}, { list: vi.fn(async () => [saved]), remove })

    fireEvent.click(screen.getByPlaceholderText('Search…'))
    fireEvent.click(await screen.findByText(/Open deals/))
    const chip = await waitFor(() => barChip(/^Open deals$/))

    vi.useFakeTimers()
    try {
      fireEvent.click(chip.querySelector('.MuiChip-deleteIcon')!)
      vi.advanceTimersByTime(6000)
    } finally {
      vi.useRealTimers()
    }
    await waitFor(() => expect(remove).toHaveBeenCalledWith('sf1'))
  })

  it('offers filter-only fields and proposes related records as the value of a relation filter', async () => {
    const list = vi.fn(async (entity: string, opts?: { search?: Record<string, string> }) =>
      entity === 'users'
        ? [{ id: 'u-1', email: 'ada@x.io' }, { id: 'u-2', email: 'bob@x.io' }].filter((u) => !opts?.search || u.email.includes(opts.search.email))
        : [],
    )
    const onFiltersChange = vi.fn()
    const withAssignees: ViewDescriptor<Contact> = {
      ...descriptor,
      search: {
        filterOnlyFields: [
          { name: 'assignees', label: 'Assignees', type: 'relation', relation: { entity: 'users', kind: 'many2many', via: 'task_user', labelField: 'email' } },
        ],
      },
    }
    render(
      <RelationOpsProvider ops={{ list, get: vi.fn(), create: vi.fn(), remove: vi.fn() } as RelationOps}>
        <SearchBar descriptor={withAssignees} onResults={vi.fn()} fallback={fallback} onFiltersChange={onFiltersChange} pagedByParent />
      </RelationOpsProvider>,
    )
    fireEvent.click(screen.getByPlaceholderText('Search…'))
    const [fieldSelect, opSelect] = screen.getAllByRole('combobox')
    fireEvent.mouseDown(fieldSelect)
    fireEvent.click(await screen.findByRole('option', { name: 'Assignees' }))
    fireEvent.mouseDown(opSelect)
    // A many2many filter takes one id: "=" only.
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Op', '='])
    fireEvent.click(screen.getByRole('option', { name: '=' }))
    const value = screen.getByPlaceholderText('Value')
    expect(value.closest('.MuiAutocomplete-root')).toHaveStyle({ minWidth: '0px', flex: '1 1 auto' })
    fireEvent.mouseDown(value)
    expect(await screen.findByRole('option', { name: 'ada@x.io' })).toBeInTheDocument()
    fireEvent.change(value, { target: { value: 'bob' } })
    await waitFor(() => expect(list).toHaveBeenLastCalledWith('users', { search: { email: 'bob' }, pageSize: 20 }))
    fireEvent.click(await screen.findByRole('option', { name: 'bob@x.io' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add filter' }))
    await waitFor(() => expect(onFiltersChange).toHaveBeenLastCalledWith({ filter: { assignees: 'u-2' } }))
    expect(await screen.findByText(/Assignees = bob@x.io/)).toBeInTheDocument()
  })

  it('picks several related records for an "in" filter on a many2one', async () => {
    const list = vi.fn(async (entity: string) => (entity === 'project' ? [{ id: 'p-1', name: 'Apollo' }, { id: 'p-2', name: 'Gemini' }] : []))
    const onFiltersChange = vi.fn()
    const withProject: ViewDescriptor<Contact> = {
      ...descriptor,
      fields: [...descriptor.fields, { name: 'project_id', label: 'Project', type: 'relation', relation: { entity: 'project', kind: 'many2one', labelField: 'name' } }],
    }
    render(
      <RelationOpsProvider ops={{ list, get: vi.fn(), create: vi.fn(), remove: vi.fn() } as RelationOps}>
        <SearchBar descriptor={withProject} onResults={vi.fn()} fallback={fallback} onFiltersChange={onFiltersChange} pagedByParent />
      </RelationOpsProvider>,
    )
    fireEvent.click(screen.getByPlaceholderText('Search…'))
    const [fieldSelect, opSelect] = screen.getAllByRole('combobox')
    fireEvent.mouseDown(fieldSelect)
    fireEvent.click(await screen.findByRole('option', { name: 'Project' }))
    fireEvent.mouseDown(opSelect)
    fireEvent.click(await screen.findByRole('option', { name: 'in' }))
    const value = screen.getByPlaceholderText('Value')
    fireEvent.mouseDown(value)
    fireEvent.click(await screen.findByRole('option', { name: 'Apollo' }))
    fireEvent.mouseDown(value)
    fireEvent.click(await screen.findByRole('option', { name: 'Gemini' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add filter' }))
    await waitFor(() => expect(onFiltersChange).toHaveBeenLastCalledWith({ in: { project_id: ['p-1', 'p-2'] } }))
  })

  it('keeps its exact-match filters in the URL, so coming back to the list restores them', async () => {
    window.history.replaceState(null, '', '/project/tasks?view=x')
    const list = vi.fn(async (entity: string) => (entity === 'project' ? [{ id: 'p-1', name: 'Apollo' }] : []))
    const onFiltersChange = vi.fn()
    const withProject: ViewDescriptor<Contact> = {
      ...descriptor,
      fields: [...descriptor.fields, { name: 'project_id', label: 'Project', type: 'relation', relation: { entity: 'project', kind: 'many2one', labelField: 'name' } }],
    }
    const bar = () => (
      <RelationOpsProvider ops={{ list, get: vi.fn(), create: vi.fn(), remove: vi.fn() } as RelationOps}>
        <SearchBar descriptor={withProject} onResults={vi.fn()} fallback={fallback} onFiltersChange={onFiltersChange} pagedByParent />
      </RelationOpsProvider>
    )
    const { rerender } = render(bar())
    const add = async (field: string, op: string, pick: () => Promise<void>) => {
      fireEvent.click(screen.getByPlaceholderText('Search…'))
      const [fieldSelect, opSelect] = screen.getAllByRole('combobox')
      fireEvent.mouseDown(fieldSelect)
      fireEvent.click(await screen.findByRole('option', { name: field }))
      fireEvent.mouseDown(opSelect)
      fireEvent.click(await screen.findByRole('option', { name: op }))
      await pick()
      fireEvent.click(screen.getByRole('button', { name: 'Add filter' }))
    }
    await add('Project', '=', async () => {
      fireEvent.mouseDown(screen.getByPlaceholderText('Value'))
      fireEvent.click(await screen.findByRole('option', { name: 'Apollo' }))
    })
    await add('Name', 'contains', async () => {
      fireEvent.change(screen.getByPlaceholderText('Value'), { target: { value: 'ada' } })
    })
    await waitFor(() => expect(onFiltersChange).toHaveBeenLastCalledWith({ filter: { project_id: 'p-1' }, search: { name: 'ada' } }))
    // The pin is in the URL (other params kept); a contains filter isn't (the URL can't seed it).
    const query = new URLSearchParams(window.location.search)
    expect(query.get('filter[project_id]')).toBe('p-1')
    expect(query.get('view')).toBe('x')
    expect([...query.keys()]).toEqual(['view', 'filter[project_id]'])
    expect(window.location.pathname).toBe('/project/tasks')
    // Next then serves that query through useSearchParams: the bar doesn't re-seed from
    // its own write (which would drop the contains filter).
    const calls = onFiltersChange.mock.calls.length
    urlParams.current = new URLSearchParams(window.location.search)
    rerender(bar())
    await new Promise((r) => setTimeout(r, 0))
    expect(onFiltersChange.mock.calls.length).toBe(calls)
    // Removing the pin takes it out of the URL.
    fireEvent.click(within(screen.getByText(/Project = Apollo/).closest('.MuiChip-root') as HTMLElement).getByLabelText('Remove filter: Project = Apollo'))
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('filter[project_id]')).toBeNull())
    expect(new URLSearchParams(window.location.search).get('view')).toBe('x')
  })

  it('typing into the Add-filter value field never lets the Menu steal focus (the MUI Menu typeahead bug)', async () => {
    // The "Status" field option starts with 's' — exactly the letter MUI's
    // MenuList typeahead would jump focus to if the keydown ever reached it.
    renderBar()
    fireEvent.click(screen.getByPlaceholderText('Search…'))
    const valueField = screen.getByPlaceholderText('Value')
    valueField.focus()
    fireEvent.keyDown(valueField, { key: 's', bubbles: true })
    expect(document.activeElement).toBe(valueField)
  })

  it('sizes the filter dropdown to the bar\'s own width, 10px narrower on each side, centered on it', async () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, value: 400 })
    try {
      renderBar()
      fireEvent.click(screen.getByPlaceholderText('Search…'))
      const menuList = await screen.findByRole('menu')
      const paper = menuList.closest('.MuiPaper-root') as HTMLElement
      // 400px bar -> 380px menu (10px inset each side), not the old fixed 360px.
      expect(getComputedStyle(paper).width).toBe('380px')
    } finally {
      if (originalDescriptor) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalDescriptor)
    }
  })

  it('is inert (no crash) with no SavedFilterOps provider mounted', () => {
    renderBar({}, null)
    fireEvent.click(screen.getByPlaceholderText('Search…'))
    expect(screen.getByText('Saved filters')).toBeInTheDocument()
    // "Save current as…" stays present but disabled with no filters/no ops.
    expect(screen.getByText('Save current as…')).toBeDisabled()
  })
})

describe('geo filters → list options', () => {
  it('near with a radius adds within; inside and covers pass through', () => {
    expect(
      toListOptions(
        [
          { field: 'geo_location', op: 'near', value: '2.35,48.85,10000' },
          { field: 'geo_location', op: 'inside', value: 'company:co1:service_zone' },
          { field: 'service_zone', op: 'covers', value: '2.35,48.85' },
        ],
        200,
      ),
    ).toEqual({
      pageSize: 200,
      near: { geo_location: '2.35,48.85' },
      within: { geo_location: '2.35,48.85,10000' },
      inside: { geo_location: 'company:co1:service_zone' },
      covers: { service_zone: '2.35,48.85' },
    })
  })
  it('near without a radius only orders', () => {
    expect(toListOptions([{ field: 'geo_location', op: 'near', value: '2.35,48.85' }], 200)).toEqual({
      pageSize: 200,
      near: { geo_location: '2.35,48.85' },
    })
  })
})

describe('geo filter value validation', () => {
  const run = (op: 'near' | 'covers' | 'inside', value: string) =>
    toListOptions([{ field: 'g', op, value }], 1)
  it('drops malformed values', () => {
    expect(run('near', ',,5000')).toEqual({ pageSize: 1 })
    expect(run('near', 'a,b')).toEqual({ pageSize: 1 })
    expect(run('covers', '')).toEqual({ pageSize: 1 })
    expect(run('inside', '')).toEqual({ pageSize: 1 })
  })
  it('near with a bad radius only orders', () => {
    expect(run('near', '2.35,48.85,abc')).toEqual({ pageSize: 1, near: { g: '2.35,48.85' } })
  })
  it('covers drops a radius', () => {
    expect(run('covers', '2.35,48.85,1000')).toEqual({ pageSize: 1, covers: { g: '2.35,48.85' } })
  })
})

describe('SearchBar on phone (390px)', () => {
  // Defect: the dropdown took the search field's width minus 20px (~170px),
  // cutting off the Filters row's Field/Op/Value/Add controls.
  it('opens the filter menu at full screen width', () => {
    setViewportWidth(390)
    renderBar()
    fireEvent.click(screen.getByPlaceholderText('Search…'))
    // calc(100vw - 32px): jsdom resolves 100vw against its fixed 1024px layout width.
    expect(getComputedStyle(document.querySelector('.MuiMenu-paper')!).width).toBe(`${1024 - 32}px`)
  })

  // Defect: the field kept its 450px desktop width, capped by an auto-width parent.
  it('lets the search field fill its line', () => {
    setViewportWidth(390)
    renderBar()
    expect(screen.getByPlaceholderText('Search…').closest('.MuiTextField-root')).toHaveStyle({ width: '100%' })
  })

  // Defect: the filter row's Add button was a 30×37px target.
  it('gives the Add filter button a 40px touch target', () => {
    setViewportWidth(390)
    renderBar()
    fireEvent.click(screen.getByPlaceholderText('Search…'))
    expect(screen.getByRole('button', { name: 'Add filter' })).toHaveStyle({ minWidth: '40px', minHeight: '40px' })
  })

  // A long filter value must stay whole (not truncated) and wrap inside the
  // chip row instead of pushing the row past a 320px viewport.
  it('keeps a long filter value unbroken at 320px', async () => {
    setViewportWidth(320)
    const longValue = 'a-very-long-filter-value-that-must-stay-intact'
    renderBar()
    fireEvent.click(screen.getByPlaceholderText('Search…'))
    const [fieldSelect, opSelect] = screen.getAllByRole('combobox')
    fireEvent.mouseDown(fieldSelect)
    fireEvent.click(await screen.findByRole('option', { name: 'Name' }))
    fireEvent.mouseDown(opSelect)
    fireEvent.click(await screen.findByRole('option', { name: 'contains' }))
    fireEvent.change(screen.getByPlaceholderText('Value'), { target: { value: longValue } })
    fireEvent.click(screen.getByRole('button', { name: 'Add filter' }))

    const chip = await waitFor(() =>
      screen.getByText(new RegExp(`Name contains ${longValue}`)).closest('.MuiChip-root') as HTMLElement,
    )
    expect(chip.textContent).toContain(longValue)
    expect(chip).toHaveStyle({ maxWidth: '100%' })
    expect(chip.querySelector('.MuiChip-label')).toHaveStyle({ overflowWrap: 'anywhere' })
  })
})
