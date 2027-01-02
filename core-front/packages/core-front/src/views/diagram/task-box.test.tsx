import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { setViewportWidth } from '../../test/viewport'
import type { ComponentProps } from 'react'
import type { FieldDescriptor } from '../descriptor'
import { useFormatStore } from '../format-store'
import { DELIVERABLE_BOX_SIZE, DeliverableBox } from './deliverable-box'
import { ForceDetail, LabelBox, SimpleExport, TaskBox, type TaskBoxData } from './task-box'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))
vi.mock('@xyflow/react', () => ({
  Handle: () => null,
  Position: { Top: 'top', Bottom: 'bottom', Left: 'left', Right: 'right' },
  useStore: (sel: (s: unknown) => unknown) => sel({ transform: [0, 0, 1], width: 0, height: 0 }),
}))

const fields: FieldDescriptor[] = [
  { name: 'name', label: 'Name', type: 'text' },
  { name: 'stage_id', label: 'Stage', type: 'relation', relation: { entity: 'project_stage', kind: 'many2one' } },
  { name: 'deadline', label: 'Deadline', type: 'date' },
  { name: 'planned_hours', label: 'Planned', type: 'number' },
  { name: 'notes', label: 'Notes', type: 'text' },
]
const long = 'A very long task name that an input would clip, wrapped on several lines in the export'

function box(exporting: boolean, data: Partial<TaskBoxData> = {}, simple = false) {
  const props = {
    id: 'A',
    data: {
      record: { id: 'A', name: long, stage_id: 's1', deadline: '2026-06-15', planned_hours: 1234.5, notes: '' },
      editable: true,
      fields,
      onCommit: vi.fn(),
      onOpen: vi.fn(),
      onRemove: vi.fn(),
      relationLabel: (_f: string, v: unknown) => (v === 's1' ? 'In progress' : ''),
      ...data,
    },
  } as unknown as ComponentProps<typeof TaskBox>
  render(
    <ForceDetail.Provider value={exporting}>
      <SimpleExport.Provider value={simple}>
        <TaskBox {...props} />
      </SimpleExport.Provider>
    </ForceDetail.Provider>,
  )
}

afterEach(cleanup)

describe('TaskBox export', () => {
  it('prints every field as wrapping text, many2one by its label, with no input and no trash', () => {
    useFormatStore.setState({ dateFormat: 'dd/MM/yyyy' })
    box(true)
    expect(screen.queryAllByRole('textbox')).toHaveLength(0)
    expect(screen.queryByLabelText('Remove from diagram')).toBeNull()
    const name = within(screen.getByTestId('export-field-name'))
    expect(name.getByText('Name')).toBeInTheDocument()
    expect(name.getByText(long)).toHaveStyle({ whiteSpace: 'pre-wrap' })
    expect(within(screen.getByTestId('export-field-stage_id')).getByText('In progress')).toBeInTheDocument()
    expect(within(screen.getByTestId('export-field-deadline')).getByText('15/06/2026')).toBeInTheDocument()
    expect(within(screen.getByTestId('export-field-planned_hours')).getByText(/1.?234/)).toBeInTheDocument()
    expect(within(screen.getByTestId('export-field-notes')).getByText('—')).toBeInTheDocument()
  })

  it('falls back to the raw id when no label resolves, and keeps the widgets on screen', () => {
    box(true, { relationLabel: undefined })
    expect(within(screen.getByTestId('export-field-stage_id')).getByText('s1')).toBeInTheDocument()
    cleanup()
    box(false)
    expect(screen.queryByTestId('export-field-name')).toBeNull()
    expect(screen.getByLabelText('Remove from diagram')).toBeInTheDocument()
  })

  it('a simple export prints only the title box, with no field and no trash', () => {
    box(true, { title: '1.2 - Build' }, true)
    expect(screen.getByTestId('task-box-far')).toBeInTheDocument()
    expect(screen.getByText('1.2 - Build')).toBeInTheDocument()
    expect(screen.queryByTestId('export-field-name')).toBeNull()
    expect(screen.queryByLabelText('Remove from diagram')).toBeNull()
  })
})

describe('milestone and label text size', () => {
  const deliverable = (simple: boolean) =>
    render(
      <ForceDetail.Provider value>
        <SimpleExport.Provider value={simple}>
          <DeliverableBox {...({ id: 'D', data: { label: 'Go live', taskName: 'T', counts: '1 / 2', onOpen: vi.fn() } } as unknown as ComponentProps<typeof DeliverableBox>)} />
        </SimpleExport.Provider>
      </ForceDetail.Provider>,
    )

  it('a milestone reads like a group label: subtitle in detail, the 28px title in the simple export', () => {
    deliverable(false)
    expect(screen.getByText('Go live')).not.toHaveStyle({ fontSize: '28px' })
    expect(screen.getByText('1 / 2')).toBeInTheDocument()
    cleanup()
    deliverable(true)
    expect(screen.getByText('Go live')).toHaveStyle({ fontSize: '28px' })
    expect(screen.queryByText('1 / 2')).toBeNull()
  })

  it('keeps a long far face inside the 72px box: one 28px line, not two', () => {
    render(
      <ForceDetail.Provider value>
        <SimpleExport.Provider value>
          <DeliverableBox {...({ id: 'D', data: { label: 'A very long milestone label that must stay inside', taskName: 'T', counts: '1 / 2', onOpen: vi.fn() } } as unknown as ComponentProps<typeof DeliverableBox>)} />
        </SimpleExport.Provider>
      </ForceDetail.Provider>,
    )
    const el = screen.getByText('A very long milestone label that must stay inside')
    expect(el).toHaveStyle({ fontSize: '28px', lineHeight: '33.6px', overflow: 'hidden', WebkitLineClamp: '1', overflowWrap: 'anywhere' })
    expect(screen.getByTestId('deliverable-box')).toHaveStyle({ overflow: 'hidden' })
    // Containment, not just font size: one line (28 * 1.2 = 33.6px) fits the
    // box height minus its py:1 (8px) padding top and bottom; two lines (67.2px) would not.
    expect(28 * 1.2).toBeLessThanOrEqual(DELIVERABLE_BOX_SIZE.h - 16)
    expect(2 * 28 * 1.2).toBeGreaterThan(DELIVERABLE_BOX_SIZE.h - 16)
    cleanup()
    render(
      <ForceDetail.Provider value>
        <SimpleExport.Provider value>
          <DeliverableBox {...({ id: 'D', data: { label: null, taskName: 'A very long task name', onOpen: vi.fn() } } as unknown as ComponentProps<typeof DeliverableBox>)} />
        </SimpleExport.Provider>
      </ForceDetail.Provider>,
    )
    expect(screen.getByText(/No milestone yet/)).toHaveStyle({ fontSize: '28px', lineHeight: '33.6px', overflow: 'hidden', WebkitLineClamp: '1', overflowWrap: 'anywhere' })
  })

  it('opens a milestone with Space as well as Enter, and wraps a long label', () => {
    const onOpen = vi.fn()
    render(
      <ForceDetail.Provider value>
        <SimpleExport.Provider value={false}>
          <DeliverableBox {...({ id: 'D', data: { label: 'A very long milestone label that must wrap', taskName: 'T', counts: '1 / 2', onOpen } } as unknown as ComponentProps<typeof DeliverableBox>)} />
        </SimpleExport.Provider>
      </ForceDetail.Provider>,
    )
    const tile = screen.getByTestId('deliverable-box')
    expect(screen.getByText('A very long milestone label that must wrap')).toHaveStyle({ whiteSpace: 'normal', overflowWrap: 'anywhere' })
    fireEvent.keyDown(tile, { key: ' ' })
    fireEvent.keyDown(tile, { key: 'Enter' })
    expect(onOpen).toHaveBeenCalledTimes(2)
  })

  it('a group label takes the same 28px title in the simple export, like the tasks', () => {
    render(
      <ForceDetail.Provider value>
        <SimpleExport.Provider value>
          <LabelBox {...({ id: 'L', data: { label: 'Phase 1' } } as unknown as ComponentProps<typeof LabelBox>)} />
        </SimpleExport.Provider>
      </ForceDetail.Provider>,
    )
    expect(screen.getByText('Phase 1')).toHaveStyle({ fontSize: '28px' })
  })
})

describe('TaskBox long box and touch', () => {
  it('keeps keyboard focus on the last field of a long, scrolling box', () => {
    box(false)
    const paper = screen.getByLabelText('Notes').closest('.MuiPaper-root')
    expect(paper).toHaveStyle({ height: '300px', overflow: 'auto' })
    const notes = screen.getByLabelText('Notes')
    act(() => notes.focus())
    expect(document.activeElement).toBe(notes)
  })

  it('gives its remove button a 44px touch target on phone', () => {
    setViewportWidth(390)
    box(false)
    expect(screen.getByLabelText('Remove from diagram')).toHaveStyle({ minWidth: '44px', minHeight: '44px' })
    setViewportWidth(1280)
  })
})
