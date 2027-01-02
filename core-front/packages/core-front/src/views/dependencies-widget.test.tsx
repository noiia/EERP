import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
import { useSessionStore } from './session-store'
import { resolveWidget, type FieldDescriptor } from './descriptor'
import { RelationOpsProvider, type RelationOps, type RelationRecord } from './relation-ops'
import { fieldWidget } from './widgets'
import type { EntityListOptions } from '../api/list-options'

// relation/dependencies: a task's predecessors and successors with their type and lag,
// added, edited and removed through the dependency wizard.

const field: FieldDescriptor = {
  name: 'dependencies',
  label: 'Dependencies',
  type: 'relation',
  widget: 'dependencies',
  widgetOptions: { typeField: 'relation_type', lagField: 'lag_days', manualField: 'relation_manual', scopeField: 'project_id' },
  relation: { entity: 'task', kind: 'many2many', via: 'dep', viaFields: { own: 'task_id', related: 'depends_on_id' }, labelField: 'name' },
}

const tasks: RelationRecord[] = [
  { id: 't1', name: 'Design', project_id: 'p1' },
  { id: 't2', name: 'Build', project_id: 'p1' },
  { id: 't3', name: 'Test', project_id: 'p1' },
  { id: 't4', name: 'Ship', project_id: 'p1' },
]

// t1 → t2 (ss +2) and t2 → t3 (fs): seen from t2, one predecessor and one successor.
const links: RelationRecord[] = [
  { id: 'd1', depends_on_id: 't1', task_id: 't2', relation_type: 'ss', lag_days: 2, project_id: 'p1' },
  { id: 'd2', depends_on_id: 't2', task_id: 't3', relation_type: 'fs', lag_days: 0, project_id: 'p1' },
]

function stubOps(overrides: Partial<RelationOps> = {}): RelationOps {
  return {
    list: vi.fn(async (entity: string, o?: EntityListOptions) => {
      if (entity === 'dep') {
        const f = o?.filter ?? {}
        return links.filter((l) => Object.entries(f).every(([k, v]) => String(l[k]) === v))
      }
      const ids = o?.in?.id
      return ids ? tasks.filter((t) => ids.includes(String(t.id))) : tasks
    }),
    get: vi.fn(),
    create: vi.fn(async (_e: string, body: Record<string, unknown>) => ({ id: 'd-new', ...body })),
    remove: vi.fn(async () => undefined),
    update: vi.fn(async (_e: string, id: string, body: Record<string, unknown>) => ({ id, ...body })),
    ...overrides,
  }
}

function renderWidget(ops: RelationOps, recordId: string | null = 't2') {
  const Widget = fieldWidget(field)
  return render(
    <RelationOpsProvider ops={ops}>
      <Widget field={field} value={undefined} onChange={vi.fn()} entity="task" recordId={recordId} draft={{ id: recordId, name: 'Build', project_id: 'p1' }} />
    </RelationOpsProvider>,
  )
}

function grant(write: boolean) {
  useSessionStore.setState({
    identity: { userId: 'u1', tenantId: 'x', roles: [], permissions: write ? ['dep:dep:write'] : ['dep:dep:read'] },
  })
}

describe('relation/dependencies', () => {
  beforeEach(() => grant(true))

  it('is a many2many opt-in widget', () => {
    expect(resolveWidget(field)).toBe('dependencies')
  })

  it('lists predecessors and successors apart, with their type and lag', async () => {
    renderWidget(stubOps())
    const preds = await screen.findByRole('list', { name: 'Predecessors' })
    expect(within(preds).getByText('Design')).toBeInTheDocument()
    expect(within(preds).getByText('SS')).toBeInTheDocument()
    expect(within(preds).getByText('+2 d')).toBeInTheDocument()
    const succs = screen.getByRole('list', { name: 'Successors' })
    expect(within(succs).getByText('Test')).toBeInTheDocument()
    expect(within(succs).getByText('FS')).toBeInTheDocument()
  })

  it('adds a link through the wizard, offering only tasks that make no cycle and are not linked', async () => {
    const ops = stubOps()
    renderWidget(ops)
    await screen.findByText('Design')
    fireEvent.click(screen.getByRole('button', { name: 'Add dependency' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }))
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Predecessor' }))
    const list = await screen.findByRole('listbox')
    // Design and Test are linked already, Build is itself: only Ship is left.
    expect(within(list).getAllByRole('option').map((o) => o.textContent)).toEqual(['Ship'])
    fireEvent.click(within(list).getByText('Ship'))
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    fireEvent.change(screen.getByLabelText('Lag (days)'), { target: { value: '-1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() =>
      expect(ops.create).toHaveBeenCalledWith('dep', { task_id: 't2', depends_on_id: 't4', relation_type: 'fs', lag_days: -1, relation_manual: true }),
    )
    // The picker read the project's tasks and links only.
    expect(ops.list).toHaveBeenCalledWith('task', expect.objectContaining({ filter: { project_id: 'p1' } }))
    expect(ops.list).toHaveBeenCalledWith('dep', expect.objectContaining({ filter: { project_id: 'p1' } }))
  })

  it('edits a link in place and removes one', async () => {
    const ops = stubOps()
    renderWidget(ops)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit dependency Design' }))
    fireEvent.click(await screen.findByRole('radio', { name: /Finish to finish/ }))
    fireEvent.click(screen.getByRole('tab', { name: /Lag$/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(ops.update).toHaveBeenCalledWith('dep', 'd1', { relation_type: 'ff', lag_days: 2, relation_manual: true }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove dependency Test' }))
    await waitFor(() => expect(ops.remove).toHaveBeenCalledWith('dep', 'd2'))
    await waitFor(() => expect(screen.queryByText('Test')).toBeNull())
  })

  it('edits a relationship from 44 px buttons outside the timeline', async () => {
    renderWidget(stubOps())
    const edit = await screen.findByRole('button', { name: 'Edit dependency Design' })
    expect(edit).toHaveStyle({ width: '44px', height: '44px' })
    expect(screen.getByRole('button', { name: 'Remove dependency Test' })).toHaveStyle({ width: '44px', height: '44px' })
  })

  it('returns focus to the edit button when the wizard is cancelled', async () => {
    renderWidget(stubOps())
    const edit = await screen.findByRole('button', { name: 'Edit dependency Design' })
    edit.focus()
    fireEvent.click(edit)
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(document.activeElement).toBe(edit)
  })

  it('shows a refused removal and keeps the row', async () => {
    renderWidget(stubOps({ remove: vi.fn(async () => Promise.reject(new Error('nope'))) }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove dependency Test' }))
    await waitFor(() => expect(screen.getByText('Test')).toBeInTheDocument())
  })

  it('is read-only without the link write right', async () => {
    grant(false)
    renderWidget(stubOps())
    await screen.findByText('Design')
    expect(screen.queryByRole('button', { name: 'Add dependency' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Remove dependency/ })).toBeNull()
  })

  it('waits for the record to be saved', () => {
    renderWidget(stubOps(), null)
    expect(screen.getByText('Available once the record has been saved.')).toBeInTheDocument()
  })
})
