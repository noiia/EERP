import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ComponentType, ReactNode } from 'react'
import type { GanttExchangeConfig, ZonesConfig } from '../../api/view-fields'
import { useUiStore } from '../ui-store'

// React Flow stubbed as in wbs-renderer.test.tsx: each node drawn through its nodeTypes component.
type RfNode = { id: string; type: string; data: unknown; className?: string; position: { x: number; y: number } }
type RfEdge = { id: string; source: string; target: string; className?: string; markerEnd?: unknown; deletable?: boolean; label?: unknown }
type RfProps = {
  onNodeDoubleClick?: (e: unknown, n: RfNode) => void
  nodes: RfNode[]
  edges: RfEdge[]
  nodeTypes: Record<string, ComponentType<{ id: string; data: unknown }>>
  onConnect?: (c: { source: string; target: string }) => void
  onEdgesDelete?: (e: RfEdge[]) => void
  onEdgeDoubleClick?: (e: unknown, edge: RfEdge) => void
  nodesDraggable?: boolean
  children?: ReactNode
}
const rf = vi.hoisted(() => ({ props: null as unknown as RfProps, zoom: 1 }))
vi.mock('@xyflow/react', () => ({
  ReactFlow: (props: RfProps) => {
    rf.props = props
    return (
      <div data-testid="react-flow">
        {props.nodes.map((n) => {
          const C = props.nodeTypes[n.type]
          return <div key={n.id} data-testid={`node-${n.id}`} onDoubleClick={(e) => props.onNodeDoubleClick?.(e, n)}><C id={n.id} data={n.data} /></div>
        })}
        {props.children}
      </div>
    )
  },
  Background: () => null,
  Controls: () => null,
  ViewportPortal: ({ children }: { children?: React.ReactNode }) => children,
  Handle: () => null,
  useStore: (select: (s: { transform: [number, number, number] }) => unknown) => select({ transform: [0, 0, rf.zoom] }),
  Position: { Left: 'left', Right: 'right', Top: 'top', Bottom: 'bottom' },
  getNodesBounds: () => ({ x: 0, y: 0, width: 100, height: 50 }),
}))
vi.mock('./export', () => ({ exportPng: vi.fn(), exportPdf: vi.fn(), revealClippedText: () => () => {} }))
const push = vi.hoisted(() => vi.fn())
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }))

import { PertRenderer } from './pert-renderer'
import type { TaskBoxData } from './task-box'
import { RelationOpsProvider, type RelationOps } from '../relation-ops'
import { ApiError } from '../../api/errors'
import type { ViewDescriptor } from '../descriptor'
import type { EntityActions } from '../stores'
import { useSessionStore } from '../session-store'
import { moduleRegistry } from '../../registry'

type Task = { id: string; name: string; planned_hours: number | null; date_start: string | null; deadline: string | null; closed?: boolean }
type Link = { id: string; depends_on_id: string; task_id: string; relation_type?: string; lag_days?: number }
const descriptor: ViewDescriptor = {
  entity: 'project_task',
  viewType: 'tree',
  formPath: '/project/tasks/:id',
  fields: [
    { name: 'name', label: 'Name', type: 'text' },
    { name: 'planned_hours', label: 'Planned', type: 'number' },
  ],
}
const dep = { entity: 'project_task_dependency', fromField: 'depends_on_id', toField: 'task_id' }
// Diamond A → B → D, A → C → D; B (2 d) is longer than C (1 d).
const diamond = (): Task[] => [
  { id: 'A', name: 'Spec', planned_hours: 8, date_start: null, deadline: null },
  { id: 'B', name: 'Build', planned_hours: 16, date_start: null, deadline: null },
  { id: 'C', name: 'Docs', planned_hours: 8, date_start: null, deadline: null, closed: true },
  { id: 'D', name: 'Ship', planned_hours: 8, date_start: null, deadline: null },
]
const diamondLinks = (): Link[] => [
  { id: 'l1', depends_on_id: 'A', task_id: 'B' },
  { id: 'l2', depends_on_id: 'A', task_id: 'C' },
  { id: 'l3', depends_on_id: 'B', task_id: 'D' },
  { id: 'l4', depends_on_id: 'C', task_id: 'D' },
]

function setup(opts: { zones?: ZonesConfig; tasks?: Task[]; links?: Link[]; write?: boolean; linkWrite?: boolean; create?: RelationOps['create']; update?: EntityActions<Task>['update']; listPage?: RelationOps['listPage']; serverOptions?: object; exchange?: GanttExchangeConfig; list?: RelationOps['list']; colorTagsField?: string; descriptor?: ViewDescriptor; dep?: typeof dep & { typeField?: string; lagField?: string } } = {}) {
  const { tasks = diamond(), links = diamondLinks(), write = true, linkWrite = write } = opts
  useSessionStore.setState({
    identity: {
      userId: 'u1',
      tenantId: 't1',
      roles: [],
      permissions: ['project_task:project_task:read', ...(write ? ['project_task:project_task:write'] : []), ...(linkWrite ? ['project_task_dependency:project_task_dependency:write'] : [])],
    },
  } as never)
  const ops: RelationOps = {
    list: opts.list ?? vi.fn(async () => []),
    get: vi.fn(),
    create: opts.create ?? vi.fn(async (_e: string, body: Record<string, unknown>) => ({ id: 'new', ...body })),
    remove: vi.fn(async () => {}),
    update: vi.fn(async (_e: string, id: string, body: Record<string, unknown>) => ({ id, ...body })),
    listPage: opts.listPage ?? vi.fn(async (_e: string, o?: { in?: Record<string, string[]> }) => {
      const records = links.filter((l) => o?.in?.task_id?.includes(l.task_id) || o?.in?.depends_on_id?.includes(l.depends_on_id))
      return { records, total: records.length }
    }),
    getViewLayout: async () => ({ positions: {}, folded: [] }),
    saveViewLayout: vi.fn(async () => {}),
  } as unknown as RelationOps
  const actions: EntityActions<Task> = {
    create: vi.fn(),
    update: opts.update ?? vi.fn(async (id: string, body: Partial<Task>) => ({ ...tasks.find((r) => r.id === id)!, ...body })),
  }
  const onRecordsChange = vi.fn()
  render(
    <RelationOpsProvider ops={ops}>
      <PertRenderer
        descriptor={opts.descriptor ?? descriptor}
        colorTagsField={opts.colorTagsField}
        initialData={tasks}
        actions={actions}
        dependencies={opts.dep ?? dep}
        startField="date_start"
        endField="deadline"
        hoursField="planned_hours"
        boxFields={['name', 'planned_hours', 'name', 'nope']}
        onRecordsChange={onRecordsChange}
        serverOptions={opts.serverOptions}
        exchange={opts.exchange}
        zones={opts.zones}
      />
    </RelationOpsProvider>,
  )
  return { ops, actions, onRecordsChange }
}
const node = (id: string) => rf.props.nodes.find((n) => n.id === id)!
const critical = () => rf.props.nodes.filter((n) => n.className?.includes('critical')).map((n) => n.id)

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('PertRenderer', () => {
  it('draws each task\'s color groups as a solid bar on its box', async () => {
    rf.zoom = 1
    const colorsField = {
      name: 'color_groups', label: 'Color groups', type: 'relation' as const, widget: 'colortags',
      relation: { entity: 'color', kind: 'many2many' as const, via: 'rec_color', viaFields: { own: 'rec_id', related: 'color_id' }, labelField: 'name' },
    }
    setup({
      descriptor: { ...descriptor, fields: [...descriptor.fields, colorsField] },
      colorTagsField: 'color_groups',
      list: vi.fn(async (entity: string) =>
        entity === 'rec_color'
          ? [{ id: 'j1', rec_id: 'A', color_id: 'c1' }, { id: 'j2', rec_id: 'A', color_id: 'c2' }, { id: 'j3', rec_id: 'B', color_id: 'c1' }]
          : [{ id: 'c1', color: '#ff0000' }, { id: 'c2', color: '#00ff00' }],
      ) as unknown as RelationOps['list'],
    })
    const bar = (id: string) => screen.getByTestId(`node-${id}`).querySelector<HTMLElement>('[data-testid="color-ribbon"]')
    await waitFor(() => expect(bar('B')?.style.background).toBe('rgb(255, 0, 0)'))
    expect(bar('A')!.style.background).toBe('linear-gradient(to right, rgb(255, 0, 0) 0%, rgb(255, 0, 0) 50%, rgb(0, 255, 0) 50%, rgb(0, 255, 0) 100%)')
    expect(bar('A')!.style.height).toBe('10px')
    expect(bar('D')).toBeNull()
  })

  it('zoomed out, boxes show only their title', async () => {
    rf.zoom = 0.3
    try {
      setup()
      expect(await screen.findByText('Spec')).toBeInTheDocument()
      expect(screen.getAllByTestId('task-box-far')).toHaveLength(4)
      expect(screen.queryByText(/^ES /)).toBeNull()
    } finally {
      rf.zoom = 1
    }
  })

  it('takes a task off the diagram and adds it back from the Add task menu', async () => {
    setup()
    await waitFor(() => expect(rf.props.edges).toHaveLength(4))
    const add = screen.getByRole('button', { name: 'Add task' })
    expect(add).toBeDisabled()
    fireEvent.click(within(screen.getByTestId('node-A')).getByLabelText('Remove from diagram'))
    expect(rf.props.nodes.map((n) => n.id)).not.toContain('A')
    // Its links leave the drawing, the records and dependency rows stay.
    expect(rf.props.edges.map((e) => e.id)).toEqual(['l3', 'l4'])
    fireEvent.click(within(screen.getByTestId('node-B')).getByLabelText('Remove from diagram'))
    expect(add).toBeEnabled()
    fireEvent.click(add)
    const menu = await screen.findByTestId('pert-add-task-menu')
    expect(within(menu).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Spec', 'Build'])
    // Typing filters the list, nothing is added yet.
    fireEvent.change(within(menu).getByLabelText('Search'), { target: { value: 'bui' } })
    expect(within(menu).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Build'])
    expect(rf.props.nodes.map((n) => n.id)).not.toContain('B')
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Build' }))
    expect(rf.props.nodes.map((n) => n.id)).toContain('B')
    expect(within(menu).getByRole('checkbox')).toBeChecked()
  })

  it('highlights the critical chain', async () => {
    setup()
    await waitFor(() => expect(rf.props.edges).toHaveLength(4))
    expect(critical()).toEqual(['A', 'B', 'D'])
    expect(rf.props.edges.filter((e) => e.className?.includes('critical')).map((e) => e.id)).toEqual(['l1', 'l3'])
    expect(rf.props.edges.every((e) => e.markerEnd)).toBe(true)
    expect(node('C').className).toContain('closed')
    expect(screen.getAllByLabelText('Name').map((i) => (i as HTMLInputElement).value)).toEqual(['Spec', 'Build', 'Docs', 'Ship'])
    expect(screen.getAllByText(/^Slack/).length).toBe(4)
    expect(screen.getAllByText(/Free slack: \d/).length).toBe(4)
    // Only the zero-float critical tasks carry a drag.
    expect(screen.getAllByText(/^Drag: \d/).length).toBe(3)
    fireEvent.doubleClick(screen.getByTestId('node-A').firstElementChild!)
    expect(push).toHaveBeenCalledWith(expect.stringContaining('/project/tasks/A'))
  })

  it('Critical path only shows the critical chain alone, read-only, laid out from the first step', async () => {
    const { ops } = setup()
    await waitFor(() => expect(rf.props.edges).toHaveLength(4))
    fireEvent.click(screen.getByRole('button', { name: 'Critical path only' }))
    expect(rf.props.nodes.map((n) => n.id)).toEqual(['A', 'B', 'D'])
    expect(rf.props.edges.map((e) => e.id)).toEqual(['l1', 'l3'])
    // 3 boxes stay one line, in order.
    expect(node('A').position.y).toBe(node('D').position.y)
    expect(node('A').position.x).toBeLessThan(node('B').position.x)
    expect(node('B').position.x).toBeLessThan(node('D').position.x)
    expect(rf.props.nodesDraggable).toBe(false)
    expect(screen.queryByRole('button', { name: 'Add task' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Critical path only' }))
    await waitFor(() => expect(rf.props.nodes.map((n) => n.id)).toEqual(['A', 'B', 'C', 'D']))
    expect(ops.saveViewLayout).not.toHaveBeenCalled()
  })

  it('shows no-estimate badge', async () => {
    setup({ tasks: [...diamond(), { id: 'E', name: 'Idle', planned_hours: null, date_start: null, deadline: null }] })
    // The badge and the legend.
    await waitFor(() => expect(screen.getAllByText('No estimate')).toHaveLength(2))
  })

  it('shows hidden links count', async () => {
    setup({ links: [...diamondLinks(), { id: 'l9', depends_on_id: 'X', task_id: 'B' }, { id: 'l8', depends_on_id: 'D', task_id: 'Y' }] })
    expect(await screen.findByText('2 hidden links')).toBeInTheDocument()
    expect(rf.props.edges).toHaveLength(4)
  })

  it('counts a link from a shown task to a hidden one', async () => {
    setup({ links: [...diamondLinks(), { id: 'l9', depends_on_id: 'D', task_id: 'X' }] })
    expect(await screen.findByText('1 hidden link')).toBeInTheDocument()
    expect(rf.props.edges).toHaveLength(4)
  })

  it('shows a spinner while the records load', async () => {
    setup({ serverOptions: {}, listPage: vi.fn(() => new Promise<never>(() => {})) })
    expect(await screen.findByRole('progressbar')).toBeInTheDocument()
    expect(screen.queryByTestId('react-flow')).toBeNull()
  })

  it('gates arrows on the dependency entity, not the task one', async () => {
    setup({ write: false, linkWrite: true })
    await waitFor(() => expect(rf.props.edges).toHaveLength(4))
    expect(rf.props.onConnect).toBeDefined()
    expect(rf.props.edges.every((e) => e.deletable === true)).toBe(true)
    cleanup()
    const { ops } = setup({ write: true, linkWrite: false })
    await waitFor(() => expect(rf.props.edges).toHaveLength(4))
    // Still connectable for notes, but a box-to-box arrow creates nothing.
    act(() => rf.props.onConnect!({ source: 'D', target: 'A' }))
    expect(ops.create).not.toHaveBeenCalled()
  })

  it('edits a box field through the form descriptor', async () => {
    const spy = vi.spyOn(moduleRegistry, 'formDescriptorFor').mockReturnValue({ ...descriptor, viewType: 'form', fields: [{ name: 'name', label: 'Title', type: 'text' }] })
    setup()
    expect((await screen.findAllByLabelText('Title')).length).toBe(4)
    spy.mockRestore()
  })

  it('creates a dependency on connect', async () => {
    const { ops } = setup()
    await waitFor(() => expect(rf.props.edges).toHaveLength(4))
    act(() => rf.props.onConnect!({ source: 'A', target: 'A' }))
    act(() => rf.props.onConnect!({ source: 'A', target: 'B' }))
    expect(ops.create).not.toHaveBeenCalled()
    act(() => rf.props.onConnect!({ source: 'B', target: 'C' }))
    expect(ops.create).toHaveBeenCalledWith('project_task_dependency', { depends_on_id: 'B', task_id: 'C' })
    await waitFor(() => expect(rf.props.edges.map((e) => e.id)).toContain('new'))
    // B → C → D (1 + 2 + 1 + 1): C is now on the critical path.
    expect(critical()).toEqual(['A', 'B', 'C', 'D'])
  })

  it('labels typed links, computes with them and edits one on double-click', async () => {
    const links = diamondLinks().map((l) => (l.id === 'l3' ? { ...l, relation_type: 'ss', lag_days: 1 } : l))
    const { ops } = setup({ links, dep: { ...dep, typeField: 'relation_type', lagField: 'lag_days' } })
    await waitFor(() => expect(rf.props.edges.find((e) => e.id === 'l3')?.label).toBe('SS +1d'))
    expect(rf.props.edges.find((e) => e.id === 'l1')?.label).toBeUndefined()
    // D starts 1 day after B starts (day 2), as it would after C: both branches drive it, C turns critical.
    expect(critical()).toEqual(['A', 'B', 'C', 'D'])
    act(() => rf.props.onEdgeDoubleClick!({}, rf.props.edges.find((e) => e.id === 'l3')!))
    fireEvent.click(await screen.findByRole('tab', { name: /Lag$/ }))
    fireEvent.change(screen.getByLabelText('Lag (days)'), { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(ops.update).toHaveBeenCalledWith('project_task_dependency', 'l3', { relation_type: 'ss', lag_days: 0 }))
    await waitFor(() => expect(rf.props.edges.find((e) => e.id === 'l3')?.label).toBe('SS'))
  })

  it('deletes a dependency on edge delete', async () => {
    const { ops } = setup()
    await waitFor(() => expect(rf.props.edges).toHaveLength(4))
    act(() => rf.props.onEdgesDelete!([rf.props.edges.find((e) => e.id === 'l3')!]))
    expect(ops.remove).toHaveBeenCalledWith('project_task_dependency', 'l3')
    await waitFor(() => expect(rf.props.edges.map((e) => e.id)).toEqual(['l1', 'l2', 'l4']))
  })

  it('keeps the edge on a rejected delete', async () => {
    const { ops } = setup()
    vi.mocked(ops.remove).mockRejectedValueOnce(new ApiError({ code: 'FORBIDDEN', message: 'no', status: 403 }))
    await waitFor(() => expect(rf.props.edges).toHaveLength(4))
    act(() => rf.props.onEdgesDelete!([rf.props.edges[0]]))
    expect(await screen.findByText('no')).toBeInTheDocument()
    expect(rf.props.edges).toHaveLength(4)
  })

  it('reverts on a rejected link', async () => {
    const create = vi.fn(async () => {
      throw new ApiError({ code: 'VALIDATION_ERROR', message: 'cycle', status: 422 })
    })
    setup({ create })
    await waitFor(() => expect(rf.props.edges).toHaveLength(4))
    act(() => rf.props.onConnect!({ source: 'D', target: 'A' }))
    expect(await screen.findByText('cycle')).toBeInTheDocument()
    expect(rf.props.edges).toHaveLength(4)
  })

  it('recomputes after editing planned hours', async () => {
    const { actions, onRecordsChange } = setup()
    await waitFor(() => expect(critical()).toEqual(['A', 'B', 'D']))
    await act(() => (node('C').data as TaskBoxData).onCommit('planned_hours', 80))
    expect(actions.update).toHaveBeenCalledWith('C', { planned_hours: 80 })
    expect(critical()).toEqual(['A', 'C', 'D'])
    expect(onRecordsChange).toHaveBeenLastCalledWith(expect.arrayContaining([expect.objectContaining({ id: 'C', planned_hours: 80 })]))
  })

  it('warns on a cycle and highlights nothing', async () => {
    setup({ links: [...diamondLinks(), { id: 'l5', depends_on_id: 'D', task_id: 'A' }] })
    expect(await screen.findByText('Dependency cycle: critical path not computed')).toBeInTheDocument()
    expect(critical()).toEqual([])
  })

  it('inserts an unlinked box dropped on an arrow', async () => {
    let n = 0
    const create = vi.fn(async (_e: string, body: Record<string, unknown>) => ({ id: `n${++n}`, ...body }))
    const { ops } = setup({ tasks: [...diamond(), { id: 'E', name: 'Test', planned_hours: 8, date_start: null, deadline: null }], create })
    await waitFor(() => expect(rf.props.edges).toHaveLength(4))
    // Centered on the A → B arrow (right-middle of A to left-middle of B).
    const dropAt = () => {
      const a = node('A').position
      const b = node('B').position
      return { x: (a.x + 240 + b.x) / 2 - 120, y: (a.y + b.y) / 2 }
    }
    const drop = (id: string) =>
      act(() => (rf.props as unknown as { onNodeDragStop: (e: unknown, n: unknown) => void }).onNodeDragStop(null, { ...node(id), position: dropAt() }))
    drop('D') // linked: never inserted
    expect(create).not.toHaveBeenCalled()
    // Dragged over the arrow: it's highlighted with a "+".
    act(() => (rf.props as unknown as { onNodesChange: (c: unknown[]) => void }).onNodesChange([{ type: 'position', id: 'E', dragging: true, position: dropAt() }]))
    expect(rf.props.edges.find((e) => e.id === 'l1')).toMatchObject({ className: 'insert-target', label: '+' })
    drop('E')
    expect(rf.props.edges.find((e) => e.className === 'insert-target')).toBeUndefined()
    await waitFor(() => expect(ops.remove).toHaveBeenCalledWith('project_task_dependency', 'l1'))
    expect(create).toHaveBeenCalledWith('project_task_dependency', { depends_on_id: 'A', task_id: 'E' })
    expect(create).toHaveBeenCalledWith('project_task_dependency', { depends_on_id: 'E', task_id: 'B' })
    await waitFor(() => expect(rf.props.edges.map((e) => e.id).sort()).toEqual(['l2', 'l3', 'l4', 'n1', 'n2']))
    // One undo puts the arrow back as it was.
    await act(async () => fireEvent.keyDown(window, { key: 'z', ctrlKey: true }))
    await waitFor(() => expect(rf.props.edges.map((e) => `${e.source}>${e.target}`).sort()).toEqual(['A>B', 'A>C', 'B>D', 'C>D']))
  })

  it('undoes and redoes link changes by their two ends', async () => {
    let n = 0
    const create = vi.fn(async (_e: string, body: Record<string, unknown>) => ({ id: `n${++n}`, ...body }))
    const { ops } = setup({ create })
    await waitFor(() => expect(rf.props.edges).toHaveLength(4))
    const ends = () => rf.props.edges.map((e) => `${e.source}>${e.target}`).sort()
    act(() => rf.props.onConnect!({ source: 'B', target: 'C' }))
    await waitFor(() => expect(ends()).toContain('B>C'))
    await act(async () => fireEvent.keyDown(window, { key: 'z', ctrlKey: true }))
    await waitFor(() => expect(ends()).not.toContain('B>C'))
    expect(ops.remove).toHaveBeenLastCalledWith('project_task_dependency', 'n1')
    await act(async () => fireEvent.keyDown(window, { key: 'y', ctrlKey: true }))
    await waitFor(() => expect(ends()).toContain('B>C'))
    // A deleted arrow comes back as a new row.
    act(() => rf.props.onEdgesDelete!([rf.props.edges.find((e) => e.id === 'l3')!]))
    await waitFor(() => expect(ends()).not.toContain('B>D'))
    await act(async () => fireEvent.keyDown(window, { key: 'z', ctrlKey: true }))
    await waitFor(() => expect(ends()).toContain('B>D'))
    expect(create).toHaveBeenLastCalledWith('project_task_dependency', { depends_on_id: 'B', task_id: 'D' })
  })

  it('undoes a box edit', async () => {
    const { actions } = setup()
    await waitFor(() => expect(rf.props.edges).toHaveLength(4))
    await act(() => (node('C').data as TaskBoxData).onCommit('planned_hours', 80))
    await act(async () => fireEvent.keyDown(window, { key: 'z', ctrlKey: true }))
    await waitFor(() => expect(actions.update).toHaveBeenLastCalledWith('C', { planned_hours: 8 }))
  })

  it('shows an undo failure', async () => {
    const { ops } = setup()
    await waitFor(() => expect(rf.props.edges).toHaveLength(4))
    act(() => rf.props.onConnect!({ source: 'B', target: 'C' }))
    await waitFor(() => expect(rf.props.edges).toHaveLength(5))
    vi.mocked(ops.remove).mockRejectedValueOnce(new ApiError({ code: 'FORBIDDEN', message: 'nope', status: 403 }))
    await act(async () => fireEvent.keyDown(window, { key: 'z', ctrlKey: true }))
    expect(await screen.findByText('nope')).toBeInTheDocument()
  })

  it('is read-only without the write permission', async () => {
    const { ops } = setup({ write: false })
    await waitFor(() => expect(rf.props.edges).toHaveLength(4))
    act(() => rf.props.onConnect!({ source: 'D', target: 'A' }))
    act(() => rf.props.onEdgesDelete!([rf.props.edges[0]]))
    expect(ops.create).not.toHaveBeenCalled()
    expect(ops.remove).not.toHaveBeenCalled()
    expect(rf.props.edges.every((e) => e.deletable === false)).toBe(true)
    expect(screen.getAllByLabelText('Name').every((i) => (i as HTMLInputElement).disabled)).toBe(true)
  })
})

describe('PERT plan exchange', () => {
  const exchange: GanttExchangeConfig = {
    scopeField: 'project_id',
    scopeEntity: 'project',
    formats: [{ key: 'mspdi', label: 'Microsoft Project (.xml)', accept: '.xml' }],
  }
  it('offers the plan file menu on a pinned project only', async () => {
    const links = diamondLinks()
    setup({
      exchange,
      serverOptions: { filter: { project_id: 'p1' } },
      listPage: vi.fn(async (_e: string, o?: { filter?: Record<string, string>; in?: Record<string, string[]> }) => {
        const records = o?.filter ? diamond() : links.filter((l) => o?.in?.task_id?.includes(l.task_id) || o?.in?.depends_on_id?.includes(l.depends_on_id))
        return { records, total: records.length }
      }) as unknown as RelationOps['listPage'],
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Plan file' }))
    expect(screen.getByRole('menuitem', { name: 'Export Microsoft Project (.xml)' })).toHaveAttribute('href', '/api/exchange/project/p1/mspdi/export')
    cleanup()
    setup({ exchange })
    await act(async () => {})
    expect(screen.queryByRole('button', { name: 'Plan file' })).toBeNull()
  })
})

describe('PertRenderer zones', () => {
  const zones: ZonesConfig = { entity: 'project_zone', scopeField: 'project_id', startField: 'date_start', endField: 'date_end', labelField: 'name', colorField: 'color', kindField: 'kind' }
  const day = (offset: number) => {
    const d = new Date()
    d.setDate(d.getDate() + offset)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }
  it('surrounds the boxes whose dates overlap a zone, behind them, titled and listed in the legend', async () => {
    act(() => useUiStore.getState().setZonesHidden(false))
    const links = diamondLinks()
    setup({
      zones,
      serverOptions: { filter: { project_id: 'p1' } },
      listPage: vi.fn(async (e: string, o?: { filter?: Record<string, string>; in?: Record<string, string[]> }) => {
        // Tomorrow only: B (days 1-3) and C (days 1-2) run then; A ends as it starts, D starts after.
        if (e === 'project_zone') return { records: [{ id: 'z1', name: 'School', date_start: day(1), date_end: day(1), color: 'mint', kind: 'unavailability' }], total: 1 }
        const records = o?.filter ? diamond() : links.filter((l) => o?.in?.task_id?.includes(l.task_id) || o?.in?.depends_on_id?.includes(l.depends_on_id))
        return { records, total: records.length }
      }) as unknown as RelationOps['listPage'],
    })
    const region = await screen.findByTestId('diagram-region-z1')
    expect(within(region).getByText('School')).toBeInTheDocument()
    expect(region).toHaveStyle({ pointerEvents: 'none' })
    expect(region.style.backgroundImage).toMatch(/repeating-linear-gradient/)
    expect(within(screen.getByTestId('diagram-legend')).getByText('Zone: Unavailability')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Zones' }))
    await waitFor(() => expect(screen.queryByTestId('diagram-region-z1')).toBeNull())
    act(() => useUiStore.getState().setZonesHidden(false))
  })
})
