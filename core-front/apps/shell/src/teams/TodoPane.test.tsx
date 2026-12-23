import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const push = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, prefetch: vi.fn() }) }))
const api = vi.hoisted(() => ({
  listTodoItems: vi.fn(),
  createTodoItem: vi.fn(),
  updateTodoItem: vi.fn(),
  deleteTodoItem: vi.fn(),
  orderTodoItems: vi.fn(),
  renameTodoList: vi.fn(),
  deleteTodoList: vi.fn(),
}))
vi.mock('./client', () => api)
const frames = vi.hoisted(() => ({
  fn: null as null | ((f: Record<string, unknown>) => void),
  reconnect: null as null | (() => void),
}))
vi.mock('@eerp/core-front', async (orig) => ({
  ...(await orig<object>()),
  onChatFrame: (fn: (f: Record<string, unknown>) => void) => {
    frames.fn = fn
    return () => {
      frames.fn = null
    }
  },
  onLiveReconnect: (fn: () => void) => {
    frames.reconnect = fn
    return () => {
      frames.reconnect = null
    }
  },
}))

import { useSessionStore } from '@eerp/core-front'
import { TodoPane } from './TodoPane'
import type { Member, Role, TodoItem, TodoList } from './client'

const list: TodoList = { id: 'l1', team_id: 't1', owner_id: 'u1', name: 'Sprint', position: 0 }
const item = (over: Partial<TodoItem>): TodoItem => ({
  id: 'i1',
  list_id: 'l1',
  text: 'Write',
  checked: false,
  checked_at: null,
  checked_by: null,
  position: 0,
  assignee_id: null,
  due_at: null,
  created_by: 'u1',
  ...over,
})
const members: Member[] = [
  { user_id: 'u1', display_name: 'Alice', email: 'a@x', role: 'owner' },
  { user_id: 'u2', display_name: 'Bob', email: 'b@x', role: 'member' },
  { user_id: 'u3', display_name: 'Gus', email: 'g@x', role: 'guest' },
]
const renderPane = (role: Role = 'owner', l: TodoList = list) =>
  render(<TodoPane list={l} role={role} members={members} onListChanged={vi.fn()} />)

describe('TodoPane', () => {
  beforeEach(() => {
    Object.values(api).forEach((f) => f.mockReset())
    sessionStorage.clear()
    useSessionStore.setState({ identity: { userId: 'u1' } } as never)
    api.listTodoItems.mockResolvedValue([
      item({}),
      item({ id: 'i2', text: 'Late one', due_at: '2000-01-01T10:00:00Z', assignee_id: 'u2' }),
      item({ id: 'i3', text: 'Done one', checked: true }),
    ])
  })

  it('lists the items and flags an unchecked past-due item as overdue in text, and completed items as done', async () => {
    renderPane()
    expect(await screen.findByText('Write')).toBeInTheDocument()
    const late = screen.getByText('Late one').closest('li')!
    expect(within(late).getByText('Overdue')).toBeInTheDocument()
    expect(within(late).queryByText('Done')).toBeNull()
    expect(within(screen.getByText('Write').closest('li')!).queryByText('Overdue')).toBeNull()
    expect(within(screen.getByText('Done one').closest('li')!).getByText('Done')).toBeInTheDocument()
    expect(within(screen.getByText('Done one').closest('li')!).queryByText('Overdue')).toBeNull()
  })

  it('labels team and personal lists in text', async () => {
    const { unmount } = renderPane()
    expect(await screen.findByText('Team list')).toBeInTheDocument()
    unmount()
    renderPane('owner', { ...list, team_id: null })
    expect(await screen.findByText('Personal list')).toBeInTheDocument()
  })

  it('adds an item from the field', async () => {
    api.createTodoItem.mockResolvedValue(item({ id: 'i9', text: 'New task' }))
    renderPane()
    await screen.findByText('Write')
    fireEvent.change(screen.getByLabelText(/add an item/i), { target: { value: 'New task' } })
    fireEvent.keyDown(screen.getByLabelText(/add an item/i), { key: 'Enter' })
    await waitFor(() => expect(api.createTodoItem).toHaveBeenCalledWith('l1', { text: 'New task' }))
    expect(await screen.findByText('New task')).toBeInTheDocument()
  })

  it('ticks an item', async () => {
    api.updateTodoItem.mockResolvedValue(item({ checked: true }))
    renderPane()
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Write' }))
    await waitFor(() => expect(api.updateTodoItem).toHaveBeenCalledWith('i1', { checked: true }))
  })

  it('offers only owners and members as assignees', async () => {
    renderPane()
    await screen.findByText('Write')
    fireEvent.mouseDown(
      within(screen.getByText('Write').closest('li')!).getByRole('combobox', { name: /assignee/i }),
    )
    const options = await screen.findAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual(['Nobody', 'Alice', 'Bob'])
  })

  it('filters on Assigned to me and Hide done', async () => {
    renderPane()
    await screen.findByText('Write')
    fireEvent.click(screen.getByRole('button', { name: /hide done/i }))
    expect(screen.queryByText('Done one')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /assigned to me/i }))
    expect(screen.queryByText('Write')).toBeNull()
    expect(screen.queryByText('Late one')).toBeNull() // assigned to Bob
  })

  it('is read-only for a guest', async () => {
    renderPane('guest')
    await screen.findByText('Write')
    expect(screen.queryByLabelText(/add an item/i)).toBeNull()
    expect(screen.getByRole('checkbox', { name: 'Write' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: /delete item/i })).toBeNull()
  })

  it('applies live frames for its list only', async () => {
    renderPane()
    await screen.findByText('Write')
    act(() =>
      frames.fn?.({
        type: 'todo_item',
        action: 'created',
        list_id: 'l1',
        item: item({ id: 'i7', text: 'From Bob' }),
      }),
    )
    expect(await screen.findByText('From Bob')).toBeInTheDocument()
    act(() =>
      frames.fn?.({
        type: 'todo_item',
        action: 'created',
        list_id: 'other',
        item: item({ id: 'i8', text: 'Elsewhere' }),
      }),
    )
    expect(screen.queryByText('Elsewhere')).toBeNull()
    act(() => frames.fn?.({ type: 'todo_item', action: 'deleted', list_id: 'l1', item: item({}) }))
    await waitFor(() => expect(screen.queryByText('Write')).toBeNull())
  })

  it('re-reads its items when the live socket reconnects (frames are not replayed)', async () => {
    renderPane()
    await screen.findByText('Write')
    api.listTodoItems.mockResolvedValue([item({ id: 'i5', text: 'Missed while offline' })])
    act(() => frames.reconnect?.())
    expect(await screen.findByText('Missed while offline')).toBeInTheDocument()
  })

  it('has no Assigned to me filter on a personal list, and ignores a flag set elsewhere', async () => {
    sessionStorage.setItem('eerp.teams.todo.mine', '1')
    renderPane('owner', { ...list, team_id: null })
    expect(await screen.findByText('Write')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /assigned to me/i })).toBeNull()
  })

  it('saves a due time when the field is left, not on every keystroke', async () => {
    api.updateTodoItem.mockResolvedValue(item({ due_at: '2030-05-01T09:30:00.000Z' }))
    renderPane()
    await screen.findByText('Write')
    const due = within(screen.getByText('Write').closest('li')!).getByLabelText(/due/i)
    fireEvent.change(due, { target: { value: '2030-05-01T09:30' } })
    expect(api.updateTodoItem).not.toHaveBeenCalled()
    fireEvent.blur(due)
    await waitFor(() =>
      expect(api.updateTodoItem).toHaveBeenCalledWith('i1', {
        due_at: new Date('2030-05-01T09:30').toISOString(),
      }),
    )
  })

  it('navigates home to the team route when a team list is deleted', async () => {
    api.deleteTodoList.mockResolvedValue(undefined)
    push.mockClear()
    renderPane()
    await screen.findByText('Write')
    fireEvent.click(screen.getByRole('button', { name: /list options/i }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /delete list/i }))
    fireEvent.click(await screen.findByRole('button', { name: /confirm/i }))
    await waitFor(() => expect(api.deleteTodoList).toHaveBeenCalledWith('l1'))
    await waitFor(() => expect(push).toHaveBeenCalledWith('/app/teams/t1'))
  })

  it('navigates home to the personal route when a personal list is deleted', async () => {
    api.deleteTodoList.mockResolvedValue(undefined)
    push.mockClear()
    renderPane('owner', { ...list, team_id: null })
    await screen.findByText('Write')
    fireEvent.click(screen.getByRole('button', { name: /list options/i }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /delete list/i }))
    fireEvent.click(await screen.findByRole('button', { name: /confirm/i }))
    await waitFor(() => expect(api.deleteTodoList).toHaveBeenCalledWith('l1'))
    await waitFor(() => expect(push).toHaveBeenCalledWith('/app/teams/todo'))
  })

  it('lets only the creator or a team owner rename the list', async () => {
    const { unmount } = renderPane('member', { ...list, owner_id: 'u9' })
    await screen.findByText('Write')
    expect(screen.queryByRole('button', { name: /list options/i })).toBeNull()
    unmount()
    renderPane('member', { ...list, owner_id: 'u1' })
    expect(await screen.findByRole('button', { name: /list options/i })).toBeInTheDocument()
  })
})
