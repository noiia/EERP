import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { useSessionStore } from './session-store'
import { setViewportWidth } from '../test/viewport'

// A card click (no drag) navigates to the record's form via the App Router.
const pushMock = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
}))

// Quick create needs RelationOps + a wizard; the phone tests only check the hand-off.
const quickMock = vi.hoisted(() => ({ canCreate: false, open: vi.fn() }))
vi.mock('./quick-create', async (orig) => ({
  ...(await orig<typeof import('./quick-create')>()),
  useQuickCreate: () => ({ canCreate: quickMock.canCreate, open: quickMock.open, dialog: null }),
}))

import { CalendarRenderer } from './calendar-renderer'
import type { ViewDescriptor } from './descriptor'
import type { EntityActions } from './stores'
import { RelationOpsProvider as ColorOpsProvider, type RelationOps } from './relation-ops'
import { useUndoToastStore } from './undo-toast'
import { ApiError } from '../api/errors'

interface Task {
  id: string
  name: string
  due_date?: string | null
}

const descriptor: ViewDescriptor<Task> = {
  entity: 'tasks',
  viewType: 'tree',
  fields: [
    { name: 'name', label: 'Name', type: 'text' },
    { name: 'due_date', label: 'Due date', type: 'date' },
  ],
}

function iso(year: number, month: number, day: number): string {
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

const now = new Date()
const thisYear = now.getFullYear()
const thisMonth = now.getMonth()
const day15 = iso(thisYear, thisMonth, 15)
const day20 = iso(thisYear, thisMonth, 20)

const records: Task[] = [
  { id: '1', name: 'Alpha', due_date: day15 },
  { id: '2', name: 'Beta', due_date: null },
]

function drag(fromId: string, toLabel: string) {
  fireEvent.dragStart(screen.getByTestId(`calendar-card-${fromId}`))
  const target = screen.getByRole('group', { name: toLabel })
  fireEvent.dragOver(target)
  fireEvent.drop(target)
}

describe('CalendarRenderer', () => {
  let update: ReturnType<typeof vi.fn<(id: string, body: Partial<Task>) => Promise<Task>>>
  let actions: EntityActions<Task>

  beforeEach(() => {
    update = vi.fn(async (id: string, body: Partial<Task>) => ({ id, ...body }) as Task)
    actions = { create: vi.fn(async (b) => b as Task), update }
    pushMock.mockReset()
    useUndoToastStore.setState({ pending: null })
  })

  it('positions a scheduled record on its day and lists a dateless one as Unscheduled', () => {
    render(
      <CalendarRenderer descriptor={descriptor} initialData={records} actions={actions} dateField="due_date" />,
    )
    expect(screen.getByRole('group', { name: day15 })).toHaveTextContent('Alpha')
    expect(screen.getByRole('group', { name: 'Unscheduled' })).toHaveTextContent('Beta')
  })

  it('labels a record "<order> - <name>" when its first field is the order number', () => {
    const ordered = {
      ...descriptor,
      fields: [{ name: 'wbs_number', label: 'Order', type: 'text' as const }, ...descriptor.fields],
      viewModeDefaults: { wbsOrderField: 'wbs_number' },
    } as ViewDescriptor<Task>
    render(<CalendarRenderer descriptor={ordered} initialData={records.map((r) => ({ ...r, wbs_number: '2' }))} actions={actions} dateField="due_date" />)
    expect(screen.getByRole('group', { name: day15 })).toHaveTextContent('2 - Alpha')
  })

  it('labels a record with its first text field, never a geo field', () => {
    const geoDescriptor: ViewDescriptor<Task> = {
      ...descriptor,
      fields: [{ name: 'geo_location', label: 'Map position', type: 'geo' }, ...descriptor.fields],
    }
    const located = records.map((r) => ({ ...r, geo_location: { type: 'Point', coordinates: [2.35, 48.85] } }))
    render(<CalendarRenderer descriptor={geoDescriptor} initialData={located} actions={actions} dateField="due_date" />)
    expect(screen.getByRole('group', { name: day15 })).toHaveTextContent('Alpha')
    expect(screen.queryByText('[object Object]')).toBeNull()
  })

  it('positions a record whose date field is a full RFC3339 timestamp (a real Go time.Time column), not just a bare date string', () => {
    // A `time.Time` column round-trips as "2026-07-10T00:00:00Z", never a bare
    // 'YYYY-MM-DD' — bucketing by the raw value would never match an
    // isoDate() day key, silently dropping the record from BOTH the grid and
    // Unscheduled (the exact bug this guards against).
    const timestampRecords: Task[] = [{ id: '3', name: 'Gamma', due_date: `${day15}T00:00:00Z` }]
    render(
      <CalendarRenderer
        descriptor={descriptor}
        initialData={timestampRecords}
        actions={actions}
        dateField="due_date"
      />,
    )
    expect(screen.getByRole('group', { name: day15 })).toHaveTextContent('Gamma')
    // Not just absent from Unscheduled — with nothing left unscheduled, the whole
    // panel is gone (see the dedicated "hides the Unscheduled panel" test below).
    expect(screen.queryByRole('group', { name: 'Unscheduled' })).not.toBeInTheDocument()
  })

  it('reports its working record set to onRecordsChange, including after an optimistic move', async () => {
    const onRecordsChange = vi.fn()
    render(
      <CalendarRenderer
        descriptor={descriptor}
        initialData={records}
        actions={actions}
        dateField="due_date"
        onRecordsChange={onRecordsChange}
      />,
    )
    expect(onRecordsChange).toHaveBeenCalledWith(records)

    drag('1', day20)
    await waitFor(() =>
      expect(onRecordsChange).toHaveBeenLastCalledWith(
        expect.arrayContaining([expect.objectContaining({ id: '1', due_date: day20 })]),
      ),
    )
  })

  it('dragging a scheduled record to another day PATCHes the date field', async () => {
    render(
      <CalendarRenderer descriptor={descriptor} initialData={records} actions={actions} dateField="due_date" />,
    )
    drag('1', day20)
    // Optimistic: moves before the Server Action resolves.
    expect(screen.getByRole('group', { name: day20 })).toHaveTextContent('Alpha')
    await waitFor(() => expect(update).toHaveBeenCalledWith('1', { due_date: day20 }))
  })

  it('dragging an unscheduled record onto a day schedules it', async () => {
    render(
      <CalendarRenderer descriptor={descriptor} initialData={records} actions={actions} dateField="due_date" />,
    )
    drag('2', day20)
    await waitFor(() => expect(update).toHaveBeenCalledWith('2', { due_date: day20 }))
    expect(screen.getByRole('group', { name: day20 })).toHaveTextContent('Beta')
  })

  it('dragging a scheduled record into Unscheduled clears its date', async () => {
    render(
      <CalendarRenderer descriptor={descriptor} initialData={records} actions={actions} dateField="due_date" />,
    )
    drag('1', 'Unscheduled')
    await waitFor(() => expect(update).toHaveBeenCalledWith('1', { due_date: null }))
    expect(screen.getByRole('group', { name: 'Unscheduled' })).toHaveTextContent('Alpha')
  })

  it('dropping on the same day is a no-op', () => {
    render(
      <CalendarRenderer descriptor={descriptor} initialData={records} actions={actions} dateField="due_date" />,
    )
    drag('1', day15)
    expect(update).not.toHaveBeenCalled()
  })

  it('navigating months re-filters the SAME records instead of refetching', () => {
    render(
      <CalendarRenderer descriptor={descriptor} initialData={records} actions={actions} dateField="due_date" />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Next month' }))
    expect(screen.queryByText('Alpha')).not.toBeInTheDocument()
    // Unaffected by month navigation — it isn't month-scoped.
    expect(screen.getByRole('group', { name: 'Unscheduled' })).toHaveTextContent('Beta')

    fireEvent.click(screen.getByRole('button', { name: 'Previous month' }))
    expect(screen.getByRole('group', { name: day15 })).toHaveTextContent('Alpha')
  })

  it('rolls the month over a year boundary (12 Next returns to the same month, one year later)', () => {
    render(
      <CalendarRenderer descriptor={descriptor} initialData={records} actions={actions} dateField="due_date" />,
    )
    const expected = new Date(thisYear, thisMonth + 12, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
    for (let i = 0; i < 12; i++) fireEvent.click(screen.getByRole('button', { name: 'Next month' }))
    expect(screen.getByText(expected)).toBeInTheDocument()
    // Non-server mode re-filters the same records: this year's Alpha is gone,
    // the unscheduled record is not month-scoped and stays.
    expect(screen.queryByText('Alpha')).not.toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Unscheduled' })).toHaveTextContent('Beta')
    for (let i = 0; i < 12; i++) fireEvent.click(screen.getByRole('button', { name: 'Previous month' }))
    expect(screen.getByRole('group', { name: day15 })).toHaveTextContent('Alpha')
  })

  it('starts the grid on the 1st and shows one cell per day, whatever the weekday', () => {
    render(
      <CalendarRenderer descriptor={descriptor} initialData={records} actions={actions} dateField="due_date" />,
    )
    const groups = screen.getAllByRole('group').filter((g) => /^\d{4}-\d{2}-\d{2}$/.test(g.getAttribute('aria-label') ?? ''))
    expect(groups).toHaveLength(new Date(thisYear, thisMonth + 1, 0).getDate())
    expect(groups[0]).toHaveAttribute('aria-label', iso(thisYear, thisMonth, 1))
    expect(groups[groups.length - 1]).toHaveAttribute('aria-label', iso(thisYear, thisMonth, groups.length))
  })

  it('delimits desktop day cells with a divider border over a tinted background', () => {
    render(
      <CalendarRenderer descriptor={descriptor} initialData={records} actions={actions} dateField="due_date" />,
    )
    const cell = screen.getByRole('group', { name: day15 })
    // Borderless cells (bg only) blend into the canvas at desktop widths; the
    // divider border is what makes each day tile readable.
    expect(cell).toHaveStyle({ borderWidth: '1px', borderStyle: 'solid' })
    // Exact theme tokens as resolved by the theme in effect here: MUI's
    // default `divider` border and `action.hover` background.
    expect(getComputedStyle(cell).borderColor).toBe('rgba(0, 0, 0, 0.12)')
    expect(getComputedStyle(cell).backgroundColor).toBe('rgba(0, 0, 0, 0.04)')
  })

  it('clicking a card opens no quick-create dialog (no duplicate creation)', () => {
    quickMock.canCreate = true
    quickMock.open.mockReset()
    render(
      <CalendarRenderer descriptor={{ ...descriptor, formPath: '/tasks/:id' }} initialData={records} actions={actions} dateField="due_date" />,
    )
    fireEvent.click(screen.getByTestId('calendar-card-1'))
    expect(pushMock).toHaveBeenCalledTimes(1)
    expect(quickMock.open).not.toHaveBeenCalled()
    quickMock.canCreate = false
  })

  it('moves keyboard focus with arrows on desktop and creates on Enter', () => {
    quickMock.canCreate = true
    quickMock.open.mockReset()
    render(
      <CalendarRenderer descriptor={descriptor} initialData={records} actions={actions} dateField="due_date" />,
    )
    fireEvent.focus(screen.getByRole('group', { name: day15 }))
    fireEvent.keyDown(screen.getByRole('group', { name: day15 }), { key: 'ArrowRight' })
    const day16 = iso(thisYear, thisMonth, 16)
    expect(screen.getByRole('group', { name: day16 })).toHaveFocus()
    fireEvent.keyDown(screen.getByRole('group', { name: day16 }), { key: 'Enter' })
    expect(quickMock.open).toHaveBeenCalledWith({ due_date: day16 })
    quickMock.canCreate = false
  })

  it('clicking a card (no drag) navigates to its form when the descriptor has one', () => {
    render(
      <CalendarRenderer
        descriptor={{ ...descriptor, formPath: '/tasks/:id' }}
        initialData={records}
        actions={actions}
        dateField="due_date"
      />,
    )
    fireEvent.click(screen.getByTestId('calendar-card-1'))
    expect(pushMock).toHaveBeenCalledWith('/app/tasks/1')
  })

  it('does nothing on click when the descriptor has no formPath', () => {
    render(
      <CalendarRenderer descriptor={descriptor} initialData={records} actions={actions} dateField="due_date" />,
    )
    fireEvent.click(screen.getByTestId('calendar-card-1'))
    expect(pushMock).not.toHaveBeenCalled()
  })

  it('hides the Unscheduled panel entirely when every record is scheduled', () => {
    const allScheduled: Task[] = [{ id: '1', name: 'Alpha', due_date: day15 }]
    render(
      <CalendarRenderer
        descriptor={descriptor}
        initialData={allScheduled}
        actions={actions}
        dateField="due_date"
      />,
    )
    expect(screen.queryByRole('group', { name: 'Unscheduled' })).not.toBeInTheDocument()
  })

  it('dropping a scheduled card outside the calendar clears its date immediately and offers an undo toast', async () => {
    render(
      <CalendarRenderer descriptor={descriptor} initialData={records} actions={actions} dateField="due_date" />,
    )
    fireEvent.dragStart(screen.getByTestId('calendar-card-1'))
    // No dragOver/drop on any drop target in between — a real "released outside
    // the calendar" drag never fires our onDrop handlers at all.
    fireEvent.dragEnd(screen.getByTestId('calendar-card-1'))

    // Optimistic: cleared before the Server Action resolves, no confirmation needed.
    expect(screen.getByRole('group', { name: 'Unscheduled' })).toHaveTextContent('Alpha')
    await waitFor(() => expect(update).toHaveBeenCalledWith('1', { due_date: null }))
    expect(useUndoToastStore.getState().pending?.message).toContain('Alpha')
  })

  it('recovering from the undo toast restores the cleared date', async () => {
    render(
      <CalendarRenderer descriptor={descriptor} initialData={records} actions={actions} dateField="due_date" />,
    )
    fireEvent.dragStart(screen.getByTestId('calendar-card-1'))
    fireEvent.dragEnd(screen.getByTestId('calendar-card-1'))
    await waitFor(() => expect(update).toHaveBeenCalledWith('1', { due_date: null }))

    useUndoToastStore.getState().recover()

    await waitFor(() => expect(update).toHaveBeenCalledWith('1', { due_date: day15 }))
    await waitFor(() => expect(screen.getByRole('group', { name: day15 })).toHaveTextContent('Alpha'))
  })

  it('dropping an already-unscheduled card outside the calendar does nothing (nothing to remove)', () => {
    render(
      <CalendarRenderer descriptor={descriptor} initialData={records} actions={actions} dateField="due_date" />,
    )
    fireEvent.dragStart(screen.getByTestId('calendar-card-2'))
    fireEvent.dragEnd(screen.getByTestId('calendar-card-2'))

    expect(update).not.toHaveBeenCalled()
    expect(useUndoToastStore.getState().pending).toBeNull()
  })

  it('dropping on a real drop target (a day cell) never triggers the undo toast', async () => {
    render(
      <CalendarRenderer descriptor={descriptor} initialData={records} actions={actions} dateField="due_date" />,
    )
    drag('1', day20)
    fireEvent.dragEnd(screen.getByTestId('calendar-card-1'))

    await waitFor(() => expect(update).toHaveBeenCalledWith('1', { due_date: day20 }))
    expect(useUndoToastStore.getState().pending).toBeNull()
  })

  it('reverts the move and surfaces the error on a rejected write', async () => {
    update.mockRejectedValue(new ApiError({ code: 'FORBIDDEN', message: 'no', status: 403 }))
    render(
      <CalendarRenderer descriptor={descriptor} initialData={records} actions={actions} dateField="due_date" />,
    )
    drag('1', day20)

    await screen.findByText('FORBIDDEN')
    expect(screen.getByRole('group', { name: day15 })).toHaveTextContent('Alpha')
    expect(screen.getByRole('group', { name: day20 })).not.toHaveTextContent('Alpha')
  })

  it('colorField: a record whose named boolean field is true renders red; false/absent does not', () => {
    interface Run {
      id: string
      name: string
      due_date?: string | null
      failed?: boolean
    }
    const runDescriptor: ViewDescriptor<Run> = {
      entity: 'cron_history',
      viewType: 'tree',
      fields: [
        { name: 'name', label: 'Name', type: 'text' },
        { name: 'due_date', label: 'Ran at', type: 'date' },
        { name: 'failed', label: 'Failed', type: 'boolean' },
      ],
    }
    const runs: Run[] = [
      { id: '1', name: 'ok-run', due_date: day15, failed: false },
      { id: '2', name: 'bad-run', due_date: day15, failed: true },
    ]
    render(
      <CalendarRenderer
        descriptor={runDescriptor}
        initialData={runs}
        actions={actions as unknown as EntityActions<Run>}
        dateField="due_date"
        colorField="failed"
      />,
    )
    const okCard = screen.getByTestId('calendar-card-1')
    const badCard = screen.getByTestId('calendar-card-2')
    // sx only applies the error-colored branch's extra classes when flagged
    // — asserting via the generated class name (not a computed color, which
    // jsdom doesn't resolve theme tokens for) is what actually distinguishes
    // "colored" from "not colored" here.
    expect(badCard.className).not.toBe(okCard.className)
  })

  it('server-loaded: marks month and unscheduled totals Go estimated as approximate', async () => {
    const { RelationOpsProvider } = await import('./relation-ops')
    const listPage = vi.fn(async (_entity: string, options?: import('../api/list-options').EntityListOptions) => {
      if (options?.empty?.includes('due_date')) {
        return { records: [{ id: '2', name: 'Beta', due_date: null }], total: 15_000, totalEstimated: true as const }
      }
      return { records: [{ id: '1', name: 'Alpha', due_date: day15 }], total: 20_000, totalEstimated: true as const }
    })
    const ops = { list: vi.fn(), get: vi.fn(), create: vi.fn(), remove: vi.fn(), listPage }
    render(
      <RelationOpsProvider ops={ops}>
        <CalendarRenderer descriptor={descriptor} initialData={[]} actions={actions} dateField="due_date" serverOptions={{}} />
      </RelationOpsProvider>,
    )
    await waitFor(() => expect(screen.getByText(/1 \/ ≈ 20000/)).toBeInTheDocument())
    expect(screen.getByText('Unscheduled (≈ 15000)')).toBeInTheDocument()
  })
})

const colorsField = {
  name: 'color_groups',
  label: 'Color groups',
  type: 'relation' as const,
  widget: 'colortags',
  relation: { entity: 'color', kind: 'many2many' as const, via: 'rec_color', viaFields: { own: 'rec_id', related: 'color_id' }, labelField: 'name' },
}

/** Record 1 has red then green, record 3 red only, the rest none. */
const colorOps: RelationOps = {
  list: vi.fn(async (entity: string) =>
    entity === 'rec_color'
      ? [
          { id: 'j1', rec_id: '1', color_id: 'c1' },
          { id: 'j2', rec_id: '1', color_id: 'c2' },
          { id: 'j3', rec_id: '3', color_id: 'c1' },
        ]
      : [
          { id: 'c1', color: '#ff0000' },
          { id: 'c2', color: '#00ff00' },
        ],
  ),
  get: vi.fn(),
  create: vi.fn(),
  remove: vi.fn(),
}

const ribbonOf = (card: HTMLElement) => card.querySelector<HTMLElement>('[data-testid="color-ribbon"]')

describe('color ribbon', () => {
  it('draws a 4px ribbon in the card\'s color, equal segments for several, nothing without colors', async () => {
    const actions = { create: vi.fn(), update: vi.fn() }
    render(
      <ColorOpsProvider ops={colorOps}>
        <CalendarRenderer
          descriptor={{ ...descriptor, fields: [...descriptor.fields, colorsField] }}
          initialData={[...records, { id: '3', name: 'Gamma', due_date: day20 }]}
          actions={actions}
          dateField="due_date"
          colorTagsField="color_groups"
        />
      </ColorOpsProvider>,
    )
    await waitFor(() => expect(ribbonOf(screen.getByTestId('calendar-card-3'))?.style.background).toBe('rgb(255, 0, 0)'))
    const multi = ribbonOf(screen.getByTestId('calendar-card-1'))!
    expect(multi.style.background).toBe('linear-gradient(to right, rgb(255, 0, 0) 0%, rgb(255, 0, 0) 50%, rgb(0, 255, 0) 50%, rgb(0, 255, 0) 100%)')
    expect(multi.style.height).toBe('4px')
    expect(ribbonOf(screen.getByTestId('calendar-card-2'))).toBeNull()
    // The color field is not printed as a card field.
    expect(screen.queryByText('Color groups')).toBeNull()
  })
})

describe('CalendarRenderer phone', () => {
  let update: ReturnType<typeof vi.fn<(id: string, body: Partial<Task>) => Promise<Task>>>
  let actions: EntityActions<Task>
  beforeEach(() => {
    update = vi.fn(async (id: string, body: Partial<Task>) => ({ id, ...body }) as Task)
    actions = { create: vi.fn(async (b) => b as Task), update }
    pushMock.mockReset()
    quickMock.canCreate = false
    quickMock.open.mockReset()
  })

    const day10 = iso(thisYear, thisMonth, 10)
    const dayLabel = new Date(thisYear, thisMonth, 10).toLocaleDateString()
    const three: Task[] = [
      { id: '1', name: 'Alpha', due_date: day10 },
      { id: '2', name: 'Beta', due_date: day10 },
      { id: '3', name: 'Gamma', due_date: day10 },
      { id: '4', name: 'Loose', due_date: null },
    ]
    function grant(...permissions: string[]) {
      useSessionStore.setState({ identity: { userId: 'u1', tenantId: 't1', roles: [], permissions } })
    }
    const mount = () =>
      render(<CalendarRenderer descriptor={descriptor} initialData={three} actions={actions} dateField="due_date" />)
    afterEach(() => useSessionStore.setState({ identity: null }))

    it('shows a count badge per day instead of cards', () => {
      setViewportWidth(390)
      mount()
      const cell = screen.getByRole('button', { name: new RegExp(`^${dayLabel.replace(/[/.]/g, '\\$&')} — Records: 3`) })
      expect(cell).toHaveTextContent('3')
      expect(screen.queryByTestId('calendar-card-1')).toBeNull()
    })

    it("lists the tapped day's records below the grid and opens a form on tap", () => {
      setViewportWidth(390)
      const withForm = { ...descriptor, formPath: '/tasks/:id' }
      render(<CalendarRenderer descriptor={withForm} initialData={three} actions={actions} dateField="due_date" />)
      fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${dayLabel.replace(/[/.]/g, '\\$&')} — Records: 3`) }))
      const list = screen.getByRole('list', { name: dayLabel })
      expect(within(list).getAllByRole('listitem')).toHaveLength(3)
      fireEvent.click(within(list).getByText('Beta'))
      expect(pushMock).toHaveBeenCalledWith('/app/tasks/2')
    })

    it('stacks Unscheduled below the agenda, full width', () => {
      setViewportWidth(390)
      mount()
      fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${dayLabel.replace(/[/.]/g, '\\$&')} — Records: 3`) }))
      const list = screen.getByRole('list', { name: dayLabel })
      const group = screen.getByRole('group', { name: 'Unscheduled' })
      expect(list.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(group).not.toHaveStyle({ width: '220px' })
    })

    it('schedules an unscheduled record on the selected day', async () => {
      setViewportWidth(390)
      grant('tasks:tasks:write')
      mount()
      // No day picked yet beyond the default (today may be another day): pick one.
      fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${dayLabel.replace(/[/.]/g, '\\$&')} — Records: 3`) }))
      fireEvent.click(screen.getByRole('button', { name: `Schedule on ${dayLabel}` }))
      await waitFor(() => expect(update).toHaveBeenCalledWith('4', { due_date: day10 }))
    })

    it('hides Schedule without write permission or without a selected day', () => {
      setViewportWidth(390)
      mount()
      fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${dayLabel.replace(/[/.]/g, '\\$&')} — Records: 3`) }))
      expect(screen.queryByRole('button', { name: /^Schedule on/ })).toBeNull()
    })

    it('offers Add on the selected day only when quick create is available, opening it with that date', () => {
      setViewportWidth(390)
      mount()
      fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${dayLabel.replace(/[/.]/g, '\\$&')} — Records: 3`) }))
      expect(screen.queryByRole('button', { name: 'Add' })).toBeNull()
      cleanup()
      quickMock.canCreate = true
      mount()
      fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${dayLabel.replace(/[/.]/g, '\\$&')} — Records: 3`) }))
      fireEvent.click(screen.getByRole('button', { name: 'Add' }))
      expect(quickMock.open).toHaveBeenCalledWith({ due_date: day10 })
    })

    it('shows no Schedule button once the shown month has no selected day', () => {
      setViewportWidth(390)
      grant('tasks:tasks:write')
      mount()
      expect(screen.getByRole('button', { name: /^Schedule on/ })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Next month' }))
      expect(screen.queryByRole('button', { name: /^Schedule on/ })).toBeNull()
    })

    it('marks today distinctly from selection and keyboard focus, and moves focus with arrows', () => {
    setViewportWidth(390)
    mount()
    const today = new Date()
    const todayLabel = today.toLocaleDateString()
    const todayBtn = screen.getByRole('button', { name: new RegExp(`^${todayLabel.replace(/[/.]/g, '\\$&')} — Records:`) })
    expect(todayBtn).toHaveAttribute('aria-current', 'date')
    // Selecting another day does not clear the today marker.
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${dayLabel.replace(/[/.]/g, '\\$&')} — Records: 3`) }))
    expect(todayBtn).toHaveAttribute('aria-current', 'date')
    expect(todayBtn).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: new RegExp(`^${dayLabel.replace(/[/.]/g, '\\$&')} — Records: 3`) })).toHaveAttribute('aria-pressed', 'true')
    // ArrowRight moves keyboard focus one day, without changing the selection.
    const day11Label = new Date(thisYear, thisMonth, 11).toLocaleDateString()
    fireEvent.keyDown(screen.getByRole('button', { name: new RegExp(`^${dayLabel.replace(/[/.]/g, '\\$&')} — Records: 3`) }), { key: 'ArrowRight' })
    expect(screen.getByRole('button', { name: new RegExp(`^${day11Label.replace(/[/.]/g, '\\$&')} — Records:`) })).toHaveFocus()
    expect(screen.getByRole('button', { name: new RegExp(`^${dayLabel.replace(/[/.]/g, '\\$&')} — Records: 3`) })).toHaveAttribute('aria-pressed', 'true')
    // Enter on the focused day selects it.
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' })
    expect(screen.getByRole('button', { name: new RegExp(`^${day11Label.replace(/[/.]/g, '\\$&')} — Records:`) })).toHaveAttribute('aria-pressed', 'true')
  })

  it('uses a horizontally scrollable 7-column grid with 44px targets at 320px', () => {
    setViewportWidth(320)
    mount()
    expect(screen.getByTestId('calendar-grid-scroll')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: / — Records:/ })).toHaveLength(new Date(thisYear, thisMonth + 1, 0).getDate())
  })

  it('rolls back a failed non-drag Schedule and keeps the record unscheduled', async () => {
    setViewportWidth(390)
    grant('tasks:tasks:write')
    update.mockRejectedValue(new ApiError({ code: 'FORBIDDEN', message: 'no', status: 403 }))
    mount()
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${dayLabel.replace(/[/.]/g, '\\$&')} — Records: 3`) }))
    fireEvent.click(screen.getByRole('button', { name: `Schedule on ${dayLabel}` }))
    await screen.findByText('FORBIDDEN')
    await waitFor(() => expect(update).toHaveBeenCalledWith('4', { due_date: day10 }))
    expect(screen.getByRole('group', { name: 'Unscheduled' })).toHaveTextContent('Loose')
  })

  it('keeps the desktop month grid at 1280px', () => {
      setViewportWidth(1280)
      mount()
      expect(screen.getByRole('group', { name: day10 })).toHaveTextContent('Alpha')
      expect(screen.queryByRole('button', { name: /^Schedule on/ })).toBeNull()
    })

    it('keeps the picked day when the viewport crosses 600px', () => {
      setViewportWidth(390)
      mount()
      fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${dayLabel.replace(/[/.]/g, '\\$&')} — Records: 3`) }))
      act(() => setViewportWidth(1280))
      expect(screen.getByRole('group', { name: day10 })).toHaveTextContent('Alpha')
      act(() => setViewportWidth(390))
      expect(screen.getByRole('list', { name: dayLabel })).toBeInTheDocument()
    })
  })
