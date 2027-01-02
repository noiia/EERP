import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ViewFieldsConfig } from '@eerp/core-front'

// The save is a Server Action; the component only sees its result object.
const saveMock = vi.fn()
vi.mock('@/lib/view-fields', () => ({
  setEntityViewFields: (entity: string, config: ViewFieldsConfig) => saveMock(entity, config),
}))

import ViewsSettings, { type ViewEntityRow } from './ViewsSettings'

async function pickOption(selectLabel: string, optionName: string) {
  fireEvent.mouseDown(screen.getByLabelText(selectLabel))
  fireEvent.click(await screen.findByRole('option', { name: optionName }))
}

const rows: ViewEntityRow[] = [
  {
    entity: 'crm',
    kanbanFields: [
      {
        name: 'status',
        label: 'Status',
        type: 'selection',
        selection: { options: ['open', 'won'] },
      },
    ],
    dateFields: [{ name: 'due_date', label: 'Due date', type: 'date' }],
    config: { kanbanStatusField: null, calendarDateField: null },
    defaults: {},
  },
]

describe('ViewsSettings', () => {
  beforeEach(() => {
    saveMock.mockReset()
    saveMock.mockResolvedValue({ ok: true })
  })

  it('lists each tree-view entity with its selection/date fields as choices, plus an Enable Graphs switch', () => {
    render(<ViewsSettings rows={rows} canEdit />)
    expect(screen.getByText('crm')).toBeInTheDocument()
    expect(screen.getByLabelText('Status field')).toBeInTheDocument()
    expect(screen.getByLabelText('Date field')).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Enable Graphs' })).not.toBeChecked()
  })

  it('no revert button when the module declared no defaults for this entity', () => {
    render(<ViewsSettings rows={rows} canEdit />)
    expect(
      screen.queryByRole('button', { name: 'Revert to module settings' }),
    ).not.toBeInTheDocument()
  })

  it('saves a choice optimistically', async () => {
    render(<ViewsSettings rows={rows} canEdit />)
    await pickOption('Status field', 'Status')

    await waitFor(() =>
      expect(saveMock).toHaveBeenCalledWith('crm', {
        kanbanStatusField: 'status',
        calendarDateField: null,
      }),
    )
  })

  it('reverts the choice and surfaces the message when the save fails', async () => {
    saveMock.mockResolvedValue({ ok: false, message: 'Forbidden: settings:views:write' })
    render(<ViewsSettings rows={rows} canEdit />)
    await pickOption('Status field', 'Status')

    expect(await screen.findByText('Forbidden: settings:views:write')).toBeInTheDocument()
    // Reverted: the select goes back to "None".
    expect(screen.getByRole('combobox', { name: 'Status field' })).toHaveTextContent('None')
  })

  it('offers the date fields as Gantt start and end, saving each choice', async () => {
    render(<ViewsSettings rows={rows} canEdit />)
    await pickOption('Gantt start', 'Due date')
    await waitFor(() =>
      expect(saveMock).toHaveBeenCalledWith(
        'crm',
        expect.objectContaining({ ganttStartField: 'due_date' }),
      ),
    )
    await pickOption('Gantt end', 'Due date')
    await waitFor(() =>
      expect(saveMock).toHaveBeenLastCalledWith(
        'crm',
        expect.objectContaining({ ganttStartField: 'due_date', ganttEndField: 'due_date' }),
      ),
    )
  })

  it('renders read-only without the write permission', () => {
    render(<ViewsSettings rows={rows} canEdit={false} />)
    expect(screen.getByLabelText('Status field')).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByText(/settings:views:write permission/)).toBeInTheDocument()
  })

  it('renders an empty state when no tree views are registered', () => {
    render(<ViewsSettings rows={[]} canEdit />)
    expect(screen.getByText(/No list views are registered yet/)).toBeInTheDocument()
  })

  it('keeps the field matrix in a locally scrollable container', () => {
    render(<ViewsSettings rows={rows} canEdit />)
    expect(screen.getByRole('table').parentElement).toHaveClass('MuiTableContainer-root')
  })

  it('declares a 720 px table minWidth so the matrix fits a 768 px container', () => {
    render(<ViewsSettings rows={rows} canEdit />)
    expect(window.getComputedStyle(screen.getByRole('table')).minWidth).toBe('720px')
  })

  it('renders bare content (the route owns the wide width for its table)', () => {
    render(<ViewsSettings rows={rows} canEdit />)
    expect(screen.getByRole('table').closest('.MuiContainer-root')).toBeNull()
  })
})

const realMatchMedia = window.matchMedia

describe('ViewsSettings — below the 768 px breakpoint', () => {
  beforeEach(() => {
    saveMock.mockReset()
    saveMock.mockResolvedValue({ ok: true })
    window.matchMedia = ((q: string) => ({
      ...realMatchMedia(q),
      matches: q.includes('767.95'),
    })) as typeof window.matchMedia
  })

  afterEach(() => {
    window.matchMedia = realMatchMedia
  })

  it('stacks each entity instead of rendering a table, keeping every picker and the toggle', async () => {
    render(<ViewsSettings rows={rows} canEdit />)
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(screen.getByText('crm')).toBeInTheDocument()
    expect(screen.getByLabelText('Status field')).toBeInTheDocument()
    expect(screen.getByLabelText('Date field')).toBeInTheDocument()
    expect(screen.getByLabelText('Gantt start')).toBeInTheDocument()
    expect(screen.getByLabelText('Gantt end')).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Enable Graphs' })).toBeInTheDocument()

    await pickOption('Gantt end', 'Due date')
    await waitFor(() =>
      expect(saveMock).toHaveBeenCalledWith(
        'crm',
        expect.objectContaining({ ganttEndField: 'due_date' }),
      ),
    )
  })

  it('saves a Graphs toggle in the stacked layout the same way', async () => {
    render(<ViewsSettings rows={rows} canEdit />)
    fireEvent.click(screen.getByRole('switch', { name: 'Enable Graphs' }))
    await waitFor(() =>
      expect(saveMock).toHaveBeenCalledWith(
        'crm',
        expect.objectContaining({ enableGraphs: true }),
      ),
    )
  })
})

describe('ViewsSettings — module-declared defaults', () => {
  const defaultedRows: ViewEntityRow[] = [
    {
      entity: 'crm',
      kanbanFields: [
        {
          name: 'status',
          label: 'Status',
          type: 'selection',
          selection: { options: ['open', 'won'] },
        },
        {
          name: 'priority',
          label: 'Priority',
          type: 'selection',
          selection: { options: ['low', 'high'] },
        },
      ],
      dateFields: [{ name: 'due_date', label: 'Due date', type: 'date' }],
      config: { kanbanStatusField: null, calendarDateField: null, enableGraphs: null },
      defaults: { kanbanStatusField: 'status', enableGraphs: true },
    },
  ]

  beforeEach(() => {
    saveMock.mockReset()
    saveMock.mockResolvedValue({ ok: true })
  })

  it('shows a visible inheritance indicator, switching to an override indicator after a confirmed change', async () => {
    render(<ViewsSettings rows={defaultedRows} canEdit />)
    expect(screen.getByText('Using module settings')).toBeInTheDocument()
    await pickOption('Status field', 'Priority')
    fireEvent.click(screen.getByRole('button', { name: 'Override anyway' }))
    expect(await screen.findByText('Overrides module settings')).toBeInTheDocument()
    expect(screen.queryByText('Using module settings')).not.toBeInTheDocument()
  })

  it("pre-selects the module's default with no override yet, and no revert button", () => {
    render(<ViewsSettings rows={defaultedRows} canEdit />)
    expect(screen.getByRole('combobox', { name: 'Status field' })).toHaveTextContent('Status')
    expect(screen.getByRole('switch', { name: 'Enable Graphs' })).toBeChecked()
    expect(
      screen.queryByRole('button', { name: 'Revert to module settings' }),
    ).not.toBeInTheDocument()
  })

  it('changing a field with a module default asks for confirmation before saving', async () => {
    render(<ViewsSettings rows={defaultedRows} canEdit />)
    await pickOption('Status field', 'Priority')

    expect(screen.getByText('Override the module default?')).toBeInTheDocument()
    expect(saveMock).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() =>
      expect(screen.queryByText('Override the module default?')).not.toBeInTheDocument(),
    )
    expect(saveMock).not.toHaveBeenCalled()
    // Cancelled: the select is still showing the module's own default.
    expect(screen.getByRole('combobox', { name: 'Status field' })).toHaveTextContent('Status')
  })

  it('confirming the override saves the new value and reveals the revert button', async () => {
    render(<ViewsSettings rows={defaultedRows} canEdit />)
    await pickOption('Status field', 'Priority')
    fireEvent.click(screen.getByRole('button', { name: 'Override anyway' }))

    await waitFor(() =>
      // Only the touched field becomes an override; enableGraphs (untouched)
      // stays null — still inheriting the module's default, not frozen to it.
      expect(saveMock).toHaveBeenCalledWith('crm', {
        kanbanStatusField: 'priority',
        calendarDateField: null,
        enableGraphs: null,
      }),
    )
    expect(
      await screen.findByRole('button', { name: 'Revert to module settings' }),
    ).toBeInTheDocument()
  })

  it('toggling Enable Graphs (also module-defaulted) warns the same way', async () => {
    render(<ViewsSettings rows={defaultedRows} canEdit />)
    fireEvent.click(screen.getByRole('switch', { name: 'Enable Graphs' }))
    expect(screen.getByText('Override the module default?')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Override anyway' }))
    await waitFor(() =>
      expect(saveMock).toHaveBeenCalledWith('crm', {
        kanbanStatusField: null,
        calendarDateField: null,
        enableGraphs: false,
      }),
    )
  })

  it('a field with NO module default applies immediately, no warning', async () => {
    render(<ViewsSettings rows={defaultedRows} canEdit />)
    await pickOption('Date field', 'Due date')
    expect(screen.queryByText('Override the module default?')).not.toBeInTheDocument()
    await waitFor(() => expect(saveMock).toHaveBeenCalled())
  })

  it('a Gantt module default asks before overriding and is reverted with the rest', async () => {
    const ganttRows: ViewEntityRow[] = [
      {
        ...defaultedRows[0],
        defaults: { ganttStartField: 'due_date', ganttEndField: 'due_date' },
        config: {
          kanbanStatusField: null,
          calendarDateField: null,
          ganttStartField: null,
          ganttEndField: 'due_date',
        },
      },
    ]
    render(<ViewsSettings rows={ganttRows} canEdit />)
    expect(screen.getByRole('combobox', { name: 'Gantt start' })).toHaveTextContent('Due date')
    await pickOption('Gantt start', 'None')
    expect(screen.getByText('Override the module default?')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() =>
      expect(screen.queryByText('Override the module default?')).not.toBeInTheDocument(),
    )

    fireEvent.click(screen.getByRole('button', { name: 'Revert to module settings' }))
    await waitFor(() =>
      expect(saveMock).toHaveBeenCalledWith(
        'crm',
        expect.objectContaining({ ganttStartField: null, ganttEndField: null }),
      ),
    )
  })

  it('revert clears only the overridden fields the module actually defaults, restoring their value', async () => {
    const overriddenRows: ViewEntityRow[] = [
      {
        ...defaultedRows[0],
        config: {
          kanbanStatusField: 'priority',
          calendarDateField: 'due_date',
          enableGraphs: false,
        },
      },
    ]
    render(<ViewsSettings rows={overriddenRows} canEdit />)

    fireEvent.click(screen.getByRole('button', { name: 'Revert to module settings' }))
    await waitFor(() =>
      expect(saveMock).toHaveBeenCalledWith('crm', {
        // calendar_date_field has no module default, so revert leaves it as
        // the admin set it — only kanban/graphs (both module-defaulted) clear.
        kanbanStatusField: null,
        calendarDateField: 'due_date',
        enableGraphs: null,
      }),
    )
    // Optimistically applied: the revert button disappears once no field is
    // overridden anymore relative to a module default.
    expect(
      screen.queryByRole('button', { name: 'Revert to module settings' }),
    ).not.toBeInTheDocument()
  })
})
