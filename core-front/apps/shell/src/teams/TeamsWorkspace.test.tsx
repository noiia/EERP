import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), prefetch: vi.fn() }) }))
const listDirect = vi.fn()
const listMessages = vi.fn()
const listPersonalTodoLists = vi.fn()
const listTeamTodoLists = vi.fn()
const personalTodoList = { id: 'l2', team_id: null, owner_id: 'u1', name: 'Groceries', position: 0 }
const teamTodoList = { id: 'l1', team_id: 't1', owner_id: 'u1', name: 'Sprint', position: 0 }
vi.mock('./client', () => ({
  getTeam: () =>
    Promise.resolve({
      id: 't1',
      name: 'Sales',
      description: '',
      role: 'guest',
      member_count: 1,
      unread: 0,
    }),
  listMembers: () =>
    Promise.resolve([{ user_id: 'u1', display_name: 'Alice', email: 'a@x', role: 'owner' }]),
  listChannels: () =>
    Promise.resolve([
      { id: 'c1', team_id: 't1', kind: 'channel', name: 'general', unread: 0 },
      { id: 'c2', team_id: 't1', kind: 'channel', name: 'random', unread: 1 },
    ]),
  listDirect: () => listDirect(),
  listTeamTodoLists: () => listTeamTodoLists(),
  listPersonalTodoLists: () => listPersonalTodoLists(),
  listTodoItems: () => Promise.resolve([]),
  listShared: () => Promise.reject(Object.assign(new Error(''), { status: 404 })),
  listFiles: (_t: string, folder?: string) =>
    folder
      ? Promise.resolve({
          folder: { id: folder, name: 'Contracts', parent_id: null },
          path: [],
          folders: [],
          files: [],
        })
      : Promise.reject(Object.assign(new Error(''), { status: 404 })),
  listMessages: (...a: unknown[]) => listMessages(...a),
  markRead: () => Promise.resolve(),
  directory: () => Promise.resolve([]),
}))

import { handleChatFrame, notifyLiveReconnect, useRecordLabelStore } from '@eerp/core-front'
import { TeamsWorkspace } from './TeamsWorkspace'
import { useChatStore } from './chat-store'

const message = (id: string, channel_id: string) => ({
  id,
  channel_id,
  author_id: 'u1',
  author_name: 'Alice',
  body: 'hey',
  created_at: '2026-01-01T00:00:00Z',
  attachments: [],
  reactions: [],
})

describe('TeamsWorkspace', () => {
  it('full-bleeds by cancelling the single inset at xs/sm/lg and fills viewport minus the 48px bar', async () => {
    const { container } = render(<TeamsWorkspace teamId="t1" view={{ kind: 'channel', id: 'c1' }} />)
    await screen.findByRole('heading', { name: '# general' })
    const cls = [...(container.firstElementChild as Element).classList]
    const rules = (list: CSSRuleList, media = ''): string[] => [...list].flatMap((r) =>
      r instanceof CSSMediaRule ? rules(r.cssRules, r.conditionText)
        : r instanceof CSSStyleRule && cls.some((c) => r.selectorText.includes(c))
          ? (['marginLeft', 'marginRight', 'marginTop', 'marginBottom', 'height'] as const)
              .filter((p) => r.style[p as keyof CSSStyleDeclaration])
              .map((p) => `${media || 'all'} ${p}: ${r.style[p as keyof CSSStyleDeclaration]}`) : [])
    const found = new Set([...document.styleSheets].flatMap((sheet) => rules(sheet.cssRules)))
    expect([...found].sort()).toEqual([
      '(min-width: 0px) marginBottom: calc(-12px)',
      '(min-width: 0px) marginLeft: calc(-12px)',
      '(min-width: 0px) marginRight: calc(-12px)',
      '(min-width: 0px) marginTop: calc(-12px)',
      '(min-width: 1200px) marginBottom: calc(-24px)',
      '(min-width: 1200px) marginLeft: calc(-24px)',
      '(min-width: 1200px) marginRight: calc(-24px)',
      '(min-width: 1200px) marginTop: calc(-24px)',
      '(min-width: 600px) marginBottom: calc(-16px)',
      '(min-width: 600px) marginLeft: calc(-16px)',
      '(min-width: 600px) marginRight: calc(-16px)',
      '(min-width: 600px) marginTop: calc(-16px)',
      'all height: calc(100dvh - 48px)',
    ])
  })

  beforeEach(() => {
    useChatStore.setState({ open: null, messages: {}, hasMore: {}, unread: {} })
    listDirect.mockReset().mockResolvedValue([])
    listMessages.mockReset().mockResolvedValue([])
    listPersonalTodoLists.mockReset().mockResolvedValue([personalTodoList])
    listTeamTodoLists.mockReset().mockResolvedValue([teamTodoList])
  })

  it('re-reads the sidebar and the open channel when the live socket reconnects', async () => {
    render(<TeamsWorkspace teamId="t1" view={{ kind: 'channel', id: 'c1' }} />)
    await screen.findByRole('heading', { name: '# general' })
    await waitFor(() => expect(listMessages).toHaveBeenCalledTimes(1))
    const directs = listDirect.mock.calls.length
    listMessages.mockResolvedValueOnce([message('m9', 'c1')])
    act(() => notifyLiveReconnect())
    await waitFor(() => expect(listDirect).toHaveBeenCalledTimes(directs + 1))
    await waitFor(() => expect(listMessages).toHaveBeenCalledTimes(2))
    expect(listMessages).toHaveBeenLastCalledWith('c1', undefined, 50)
    expect(await screen.findByText('hey')).toBeInTheDocument()
  })

  it('names the breadcrumb after the team and channel, not their ids', async () => {
    const { unmount } = render(<TeamsWorkspace teamId="t1" view={{ kind: 'channel', id: 'c1' }} />)
    await waitFor(() =>
      expect(useRecordLabelStore.getState()).toMatchObject({
        id: 'c1',
        label: 'Sales / # general',
      }),
    )
    unmount()
    expect(useRecordLabelStore.getState().label).toBeNull()
  })

  it('names a direct conversation after the other person', async () => {
    listDirect.mockResolvedValue([
      {
        id: 'd1',
        other_user: { id: 'u2', display_name: 'Bob', email: 'b@x' },
        unread: 0,
        last_message_at: null,
      },
    ])
    render(<TeamsWorkspace view={{ kind: 'direct', id: 'd1' }} />)
    await waitFor(() =>
      expect(useRecordLabelStore.getState()).toMatchObject({ id: 'd1', label: 'Bob' }),
    )
  })

  it('opens a team to-do list, named after the team and the list', async () => {
    render(<TeamsWorkspace teamId="t1" view={{ kind: 'todo', id: 'l1' }} />)
    expect(await screen.findByRole('heading', { name: 'Sprint' })).toBeInTheDocument()
    await waitFor(() =>
      expect(useRecordLabelStore.getState()).toMatchObject({ id: 'l1', label: 'Sales / Sprint' }),
    )
  })

  it('says so when the to-do list no longer exists, instead of loading forever', async () => {
    render(<TeamsWorkspace view={{ kind: 'todo', id: 'gone' }} />)
    expect(await screen.findByText(/this list no longer exists/i)).toBeInTheDocument()
  })

  it('restores the page inset and a structured empty state on the to-do lists hub', async () => {
    render(<TeamsWorkspace view={{ kind: 'todo' }} />)
    expect(await screen.findByRole('heading', { name: 'To do lists' })).toBeInTheDocument()
    expect(screen.getByText(/create a list with the \+ next to to do lists/i)).toBeInTheDocument()
    const pane = screen.getByTestId('teams-todo-empty')
    // The workspace cancels the .erp-page inset for full-bleed panes; the
    // hub placeholder must re-apply it (12 / 16 / 24 px at xs / sm / lg).
    const cls = [...pane.classList]
    const rules = (list: CSSRuleList, media = ''): string[] =>
      [...list].flatMap((r) =>
        r instanceof CSSMediaRule
          ? rules(r.cssRules, r.conditionText)
          : r instanceof CSSStyleRule && cls.some((c) => r.selectorText.includes(c))
            ? (['paddingLeft', 'paddingRight'] as const)
                .filter((p) => r.style[p as keyof CSSStyleDeclaration])
                .map((p) => `${media || 'all'} ${p}: ${r.style[p as keyof CSSStyleDeclaration]}`)
            : [],
      )
    const found = new Set([...document.styleSheets].flatMap((sheet) => rules(sheet.cssRules)))
    expect([...found].sort()).toEqual([
      '(min-width: 0px) paddingLeft: 12px',
      '(min-width: 0px) paddingRight: 12px',
      '(min-width: 1200px) paddingLeft: 24px',
      '(min-width: 1200px) paddingRight: 24px',
      '(min-width: 600px) paddingLeft: 16px',
      '(min-width: 600px) paddingRight: 16px',
    ])
    expect(pane.querySelector('.MuiCard-root')).toHaveStyle({ padding: '32px' })
  })

  it('opens a personal to-do list', async () => {
    render(<TeamsWorkspace view={{ kind: 'todo', id: 'l2' }} />)
    expect(await screen.findByRole('heading', { name: 'Groceries' })).toBeInTheDocument()
  })

  it('finds a personal to-do list even when a residual team is set', async () => {
    render(<TeamsWorkspace teamId="t1" view={{ kind: 'todo', id: 'l2' }} />)
    expect(await screen.findByRole('heading', { name: 'Groceries' })).toBeInTheDocument()
    expect(screen.queryByText(/this list no longer exists/i)).toBeNull()
  })

  it('keeps previously loaded personal lists and stays loading when a reload fails', async () => {
    const flush = async () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
    listPersonalTodoLists.mockRejectedValueOnce(new Error('boom'))
    render(<TeamsWorkspace view={{ kind: 'todo', id: 'l2' }} />)
    await waitFor(() => expect(listPersonalTodoLists).toHaveBeenCalledTimes(1))
    await flush()
    // A failed first fetch must not mark the scope read: still loading, not gone.
    expect(screen.getByText(/loading…/i)).toBeInTheDocument()
    expect(screen.queryByText(/this list no longer exists/i)).toBeNull()

    // A later successful reload loads the list.
    listPersonalTodoLists.mockResolvedValue([personalTodoList])
    await act(async () => {
      handleChatFrame({ type: 'todo_list' } as never)
    })
    await flush()
    expect(await screen.findByRole('heading', { name: 'Groceries' })).toBeInTheDocument()
    // The successful reload really refetched, rather than serving a cache.
    expect(listPersonalTodoLists).toHaveBeenCalledTimes(2)

    // A later failure keeps the previously loaded list instead of clearing it.
    listPersonalTodoLists.mockRejectedValueOnce(new Error('boom'))
    await act(async () => {
      handleChatFrame({ type: 'todo_list' } as never)
    })
    await flush()
    // The failing reload was attempted (call count grew), yet the title persists.
    expect(listPersonalTodoLists).toHaveBeenCalledTimes(3)
    expect(screen.getByRole('heading', { name: 'Groceries' })).toBeInTheDocument()
    expect(screen.queryByText(/this list no longer exists/i)).toBeNull()
  })

  it('still says the list is gone when both fetches succeed and the id is absent everywhere', async () => {
    render(<TeamsWorkspace teamId="t1" view={{ kind: 'todo', id: 'gone' }} />)
    expect(await screen.findByText(/this list no longer exists/i)).toBeInTheDocument()
  })

  it('names the files page after the team', async () => {
    render(<TeamsWorkspace teamId="t1" view={{ kind: 'files' }} />)
    await waitFor(() =>
      expect(useRecordLabelStore.getState()).toMatchObject({ id: 'files', label: 'Sales / Files' }),
    )
  })

  it('adds the open folder to the files crumb', async () => {
    render(<TeamsWorkspace teamId="t1" view={{ kind: 'files', id: 'f1' }} />)
    await waitFor(() =>
      expect(useRecordLabelStore.getState()).toMatchObject({
        id: 'files',
        label: 'Sales / Files / Contracts',
      }),
    )
  })

  it('opens the channel read-only for a guest, without attachments', async () => {
    render(<TeamsWorkspace teamId="t1" view={{ kind: 'channel', id: 'c1' }} />)
    expect(await screen.findByRole('heading', { name: '# general' })).toBeInTheDocument()
    expect(await screen.findByText(/read only/i)).toBeInTheDocument()
  })

  it('counts live messages of other channels and refreshes directs on a new conversation', async () => {
    render(<TeamsWorkspace teamId="t1" view={{ kind: 'channel', id: 'c1' }} />)
    await screen.findByRole('link', { name: /random/ })
    act(() => {
      handleChatFrame({
        type: 'chat_message',
        channel_id: 'c2',
        team_id: 't1',
        message: message('m1', 'c2'),
      } as never)
    })
    await waitFor(() => expect(screen.getByRole('link', { name: /random/ })).toHaveTextContent('2'))
    expect(listDirect).toHaveBeenCalledTimes(1)
    act(() => {
      handleChatFrame({
        type: 'chat_message',
        channel_id: 'd9',
        team_id: null,
        message: message('m2', 'd9'),
      } as never)
    })
    await waitFor(() => expect(listDirect).toHaveBeenCalledTimes(2))
  })

  it('leaves a placeholder main pane for the files and shared views', async () => {
    const { rerender } = render(<TeamsWorkspace teamId="t1" view={{ kind: 'files' }} />)
    expect(screen.getByTestId('teams-files-pane')).toBeInTheDocument()
    rerender(<TeamsWorkspace view={{ kind: 'shared' }} />)
    expect(screen.getByTestId('teams-shared-pane')).toBeInTheDocument()
    await waitFor(() => expect(listDirect).toHaveBeenCalled())
  })

  it('shows an empty direct workspace', async () => {
    render(<TeamsWorkspace view={{ kind: 'direct' }} />)
    expect(screen.getByText(/start a conversation/i)).toBeInTheDocument()
    await waitFor(() => expect(listDirect).toHaveBeenCalled())
  })

  it('below 600 px the sidebar is a temporary drawer that closes on channel switch and returns focus', async () => {
    const real = window.matchMedia
    window.matchMedia = ((query: string) => ({
      matches: query.includes('599.95'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
    try {
      const { rerender } = render(<TeamsWorkspace teamId="t1" view={{ kind: 'channel', id: 'c1' }} />)
      const opener = await screen.findByRole('button', { name: /open the sidebar/i })
      expect(opener).toHaveAttribute('aria-expanded', 'false')
      expect(opener).toHaveStyle({ height: '44px', minWidth: '44px' })
      fireEvent.click(opener)
      await waitFor(() => expect(opener).toHaveAttribute('aria-expanded', 'true'))
      expect(await screen.findByRole('navigation', { name: /teams/i })).toBeInTheDocument()
      // The paper is 260 px (capped at viewport minus 32 px), set inline so the
      // theme's 360 px side-anchor Drawer rule cannot widen it.
      const paper = document.querySelector('#teams-sidebar-drawer .MuiDrawer-paper')
      expect(paper).not.toBeNull()
      // jsdom normalizes calc(100vw - 32px) to -32px + 100vw.
      expect((paper as HTMLElement).style.width).toBe('min(260px, -32px + 100vw)')
      rerender(<TeamsWorkspace teamId="t1" view={{ kind: 'channel', id: 'c2' }} />)
      await waitFor(() => expect(opener).toHaveAttribute('aria-expanded', 'false'))
      expect(document.activeElement).toBe(opener)
      await waitFor(() => expect(screen.queryByRole('navigation', { name: /teams/i })).toBeNull())
    } finally {
      window.matchMedia = real
    }
  })

  it('below 600 px the drawer also closes on a team change alone, returning focus', async () => {
    const real = window.matchMedia
    window.matchMedia = ((query: string) => ({
      matches: query.includes('599.95'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
    try {
      const { rerender } = render(<TeamsWorkspace teamId="t1" view={{ kind: 'channel', id: 'c1' }} />)
      const opener = await screen.findByRole('button', { name: /open the sidebar/i })
      fireEvent.click(opener)
      await waitFor(() => expect(opener).toHaveAttribute('aria-expanded', 'true'))
      // Same kind and id, only the team changes: the drawer must still close.
      rerender(<TeamsWorkspace teamId="t2" view={{ kind: 'channel', id: 'c1' }} />)
      await waitFor(() => expect(opener).toHaveAttribute('aria-expanded', 'false'))
      expect(document.activeElement).toBe(opener)
      await waitFor(() => expect(screen.queryByRole('navigation', { name: /teams/i })).toBeNull())
    } finally {
      window.matchMedia = real
    }
  })

  it('cancels a file drop the pane does not accept, so the browser never opens the file', async () => {
    const { container } = render(
      <TeamsWorkspace teamId="t1" view={{ kind: 'channel', id: 'c1' }} />,
    )
    await screen.findByRole('heading', { name: '# general' })
    const dataTransfer = { types: ['Files'], files: [] }
    // guest: the chat pane is not droppable; the sidebar is outside it altogether
    expect(fireEvent.dragOver(screen.getByTestId('teams-chat-pane'), { dataTransfer })).toBe(false)
    expect(fireEvent.drop(container.querySelector('nav') as HTMLElement, { dataTransfer })).toBe(
      false,
    )
    expect(
      fireEvent.dragOver(container.querySelector('nav') as HTMLElement, {
        dataTransfer: { types: ['text/plain'], files: [] },
      }),
    ).toBe(true)
  })
})
