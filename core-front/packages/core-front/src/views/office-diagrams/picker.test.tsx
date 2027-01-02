import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { moduleRegistry } from '../../registry'
import type { ViewDescriptor } from '../descriptor'
import { RelationOpsProvider, type RelationOps } from '../relation-ops'
import { useSessionStore } from '../session-store'
import { DiagramPicker } from './picker'

vi.mock('./preview', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./preview')>()
  return {
    ...actual,
    diagramPng: vi.fn(async () => ({ image: 'data:image/png;base64,AA', width: 100, height: 50 })),
  }
})

const projectId = 'aaaaaaaa-1111-4111-8111-111111111111'
const descriptor: ViewDescriptor = {
  entity: 'task',
  navLabel: 'Tasks',
  viewType: 'tree',
  permissions: ['task:task:read'],
  fields: [
    {
      name: 'project_id',
      type: 'relation',
      relation: { entity: 'project', kind: 'many2one', labelField: 'name' },
    },
  ],
  viewModeDefaults: {
    wbsParentField: 'parent_id',
    wbsGroupField: 'project_id',
    ganttStartField: 'start',
    ganttEndField: 'end',
    pertDependencies: { entity: 'dependency', fromField: 'from_id', toField: 'to_id' },
  },
}
const ops: RelationOps = {
  get: vi.fn(async (entity: string, id: string) =>
    entity === 'project' ? { id, name: 'Project' } : { id }),
  listPage: vi.fn(async (entity: string) => ({
    records:
      entity === 'task'
        ? [{ id: 'a', name: 'Design', start: '2026-11-01', end: '2026-11-05', hours: 16 }]
        : [],
    total: 1,
  })),
  list: vi.fn(async () => []),
  create: vi.fn(async () => ({ id: 'new' })),
  remove: vi.fn(async () => undefined),
}

afterEach(() => {
  vi.restoreAllMocks()
  useSessionStore.setState({ identity: null })
})

function renderPicker(
  initial: string,
  onInsert: ReturnType<
    typeof vi.fn<
      (value: { image: string; width: number; height: number; data: string }) => Promise<void>
    >
  >,
) {
  useSessionStore.setState({
    identity: { userId: 'u1', tenantId: 't1', roles: [], permissions: ['*:*:*'] },
  })
  vi.spyOn(moduleRegistry, 'buildRegistry').mockReturnValue(
    new Map([['/tasks', { descriptor }]]) as never,
  )
  return render(
    <RelationOpsProvider ops={ops}>
      <DiagramPicker initial={initial} editing onClose={vi.fn()} onInsert={onInsert} />
    </RelationOpsProvider>,
  )
}

describe('DiagramPicker payload', () => {
  it('inserts an unchanged selection with its original payload verbatim', async () => {
    const initial = JSON.stringify({
      version: 1,
      source: '/tasks',
      projectId,
      kind: 'gantt',
      title: '  Planning  ',
      residual: false,
    })
    const onInsert = vi.fn<
      (value: { image: string; width: number; height: number; data: string }) => Promise<void>
    >(async () => undefined)
    renderPicker(initial, onInsert)
    const update = await screen.findByRole('button', { name: 'Update diagram' })
    await waitFor(() => expect(update).not.toBeDisabled())
    fireEvent.click(update)
    await waitFor(() => expect(onInsert).toHaveBeenCalledOnce())
    expect(onInsert).toHaveBeenCalledWith({
      image: 'data:image/png;base64,AA',
      width: 100,
      height: 50,
      data: initial,
    })
  })

  it('shows no diagram source when the account has no permission', async () => {
    useSessionStore.setState({
      identity: { userId: 'u1', tenantId: 't1', roles: [], permissions: [] },
    })
    vi.spyOn(moduleRegistry, 'buildRegistry').mockReturnValue(
      new Map([['/tasks', { descriptor }]]) as never,
    )
    render(
      <RelationOpsProvider ops={ops}>
        <DiagramPicker initial={null} editing={false} onClose={vi.fn()} onInsert={vi.fn()} />
      </RelationOpsProvider>,
    )
    expect(
      await screen.findByText(/No diagram source is available for your account/),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Insert diagram' })).toBeDisabled()
  })
})
