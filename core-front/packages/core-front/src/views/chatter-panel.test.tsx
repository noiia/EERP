import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ChatterOpsProvider, type ChatterMessageRecord } from './chatter-ops'
import { ChatterPanel } from './chatter-panel'
import { SaveFeedbackHost, useSaveFeedbackStore } from './save-feedback'
import { useUiStore } from './ui-store'
import { CHATTER_REFRESH, useEntityRefreshStore } from './entity-refresh-store'
import { useSessionStore, type Identity } from './session-store'

// All emotion rules for every `css-` class on the element (MUI emits one class
// per variant plus one per `sx`, so a single-class lookup can miss the `sx`).
function emotionRules(el: Element): { context: string; body: string }[] {
  const classes = [...el.classList].filter((c) => c.startsWith('css-'))
  if (classes.length === 0) return [] // plain layout element: no generated styles to inspect
  const css = [...document.querySelectorAll('style')].map((s) => s.textContent ?? '').join('\n')
  const rules: { context: string; body: string }[] = []
  for (const cls of classes) {
    const re = new RegExp(`(?:((?:@media|@container)[^{]*?)\\{)?\\.${cls}\\{([^}]*)\\}`, 'g')
    let m: RegExpExecArray | null
    while ((m = re.exec(css))) rules.push({ context: m[1] ?? '', body: m[2] ?? '' })
  }
  return rules
}

vi.mock('./pdf-thumbnail', () => ({ PdfThumbnail: () => null }))

beforeEach(() => {
  useUiStore.setState({ chatterWidth: 360 })
  useSaveFeedbackStore.setState({ pending: 0, savedAt: null })
})

describe('ChatterPanel', () => {
  it('renders a report entry and re-reads the feed when a report is generated', async () => {
    const report: ChatterMessageRecord = {
      id: 'r1',
      author: 'ann@x.com',
      authorId: 'u1',
      kind: 'report',
      body: '',
      createdAt: '2026-01-01T00:00:00Z',
      report: { id: 'o1', name: 'propertymanagement.rentReceipt' },
    }
    const ops = { list: vi.fn(async () => [report]), create: vi.fn() }
    render(
      <ChatterOpsProvider ops={ops}>
        <ChatterPanel entity="property_management" recordId="1" />
      </ChatterOpsProvider>,
    )
    expect(await screen.findByText('Rent receipt')).toBeInTheDocument()
    expect(ops.list).toHaveBeenCalledTimes(1)
    useEntityRefreshStore.getState().bump(CHATTER_REFRESH)
    await waitFor(() => expect(ops.list).toHaveBeenCalledTimes(2))
  })

  it('renders nothing with no ChatterOpsProvider mounted', () => {
    const { container } = render(<ChatterPanel entity="crm" recordId="1" />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows the unsaved-record hint instead of the composer when there is no record id yet', () => {
    const ops = { list: vi.fn(), create: vi.fn() }
    render(
      <ChatterOpsProvider ops={ops}>
        <ChatterPanel entity="crm" recordId={null} />
      </ChatterOpsProvider>,
    )
    expect(screen.getByText('Available once the record has been saved.')).toBeInTheDocument()
    expect(ops.list).not.toHaveBeenCalled()
  })

  it('renders a message as "author : body"', async () => {
    const messages: ChatterMessageRecord[] = [
      {
        id: 'm1',
        author: 'alice@x.com',
        authorId: 'u1',
        kind: 'message',
        body: 'Looks good',
        createdAt: '2026-01-01T00:00:00Z',
      },
    ]
    const ops = { list: vi.fn(async () => messages), create: vi.fn() }
    render(
      <ChatterOpsProvider ops={ops}>
        <ChatterPanel entity="crm" recordId="1" />
      </ChatterOpsProvider>,
    )
    expect(await screen.findByText('alice@x.com')).toBeInTheDocument()
    expect(screen.getByText('Looks good')).toBeInTheDocument()
  })

  it('renders a log entry\'s changed fields as "author - field : old" / icon / "new", one line per field', async () => {
    const messages: ChatterMessageRecord[] = [
      {
        id: 'm2',
        author: 'bob@x.com',
        authorId: 'u2',
        kind: 'log',
        body: 'Status : open → won\nAmount : 10 → 20',
        createdAt: '2026-01-02T00:00:00Z',
      },
    ]
    const ops = { list: vi.fn(async () => messages), create: vi.fn() }
    const { container } = render(
      <ChatterOpsProvider ops={ops}>
        <ChatterPanel entity="crm" recordId="1" />
      </ChatterOpsProvider>,
    )
    await waitFor(() => expect(ops.list).toHaveBeenCalledWith('crm', '1'))
    expect(await screen.findByText('bob@x.com - Status : open')).toBeInTheDocument()
    expect(screen.getByText('won')).toBeInTheDocument()
    expect(screen.getByText('bob@x.com - Amount : 10')).toBeInTheDocument()
    expect(screen.getByText('20')).toBeInTheDocument()
    // The arrow glyph is never rendered as raw text — only as an icon.
    expect(screen.queryByText(/→/)).not.toBeInTheDocument()
    expect(container.querySelectorAll('svg').length).toBeGreaterThanOrEqual(2)
  })

  it('falls back to plain "author - line" for a log line with no arrow', async () => {
    const messages: ChatterMessageRecord[] = [
      {
        id: 'm3',
        author: 'bob@x.com',
        authorId: 'u2',
        kind: 'log',
        body: 'legacy note',
        createdAt: '2026-01-02T00:00:00Z',
      },
    ]
    const ops = { list: vi.fn(async () => messages), create: vi.fn() }
    render(
      <ChatterOpsProvider ops={ops}>
        <ChatterPanel entity="crm" recordId="1" />
      </ChatterOpsProvider>,
    )
    expect(await screen.findByText('bob@x.com - legacy note')).toBeInTheDocument()
  })

  it('posting a message calls create and prepends it to the feed', async () => {
    const created: ChatterMessageRecord = {
      id: 'm3',
      author: 'me@x.com',
      authorId: 'u3',
      kind: 'message',
      body: 'New comment',
      createdAt: '2026-01-03T00:00:00Z',
    }
    const ops = { list: vi.fn(async () => []), create: vi.fn(async () => created) }
    render(
      <ChatterOpsProvider ops={ops}>
        <ChatterPanel entity="crm" recordId="1" />
      </ChatterOpsProvider>,
    )
    await waitFor(() => expect(ops.list).toHaveBeenCalled())

    fireEvent.change(screen.getByPlaceholderText('Write a message…'), { target: { value: 'New comment' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    await waitFor(() => expect(ops.create).toHaveBeenCalledWith('crm', '1', 'message', 'New comment'))
    expect(await screen.findByText('New comment')).toBeInTheDocument()
    // The composer clears after a successful post.
    expect(screen.getByPlaceholderText('Write a message…')).toHaveValue('')
  })

  it('Ctrl+Enter in the composer sends the message', async () => {
    const created: ChatterMessageRecord = {
      id: 'm4',
      author: 'me@x.com',
      authorId: 'u3',
      kind: 'message',
      body: 'Quick note',
      createdAt: '2026-01-04T00:00:00Z',
    }
    const ops = { list: vi.fn(async () => []), create: vi.fn(async () => created) }
    render(
      <ChatterOpsProvider ops={ops}>
        <ChatterPanel entity="crm" recordId="1" />
      </ChatterOpsProvider>,
    )
    await waitFor(() => expect(ops.list).toHaveBeenCalled())

    const composer = screen.getByPlaceholderText('Write a message…')
    fireEvent.change(composer, { target: { value: 'Quick note' } })
    fireEvent.keyDown(composer, { key: 'Enter', ctrlKey: true })

    await waitFor(() => expect(ops.create).toHaveBeenCalledWith('crm', '1', 'message', 'Quick note'))
    expect(await screen.findByText('Quick note')).toBeInTheDocument()
  })

  it('resizes by keyboard from the handle: arrows move 8px (left widens, like dragging), Home/End hit the clamps', async () => {
    const ops = { list: vi.fn(async () => []), create: vi.fn() }
    const { container } = render(
      <ChatterOpsProvider ops={ops}>
        <ChatterPanel entity="crm" recordId="1" />
      </ChatterOpsProvider>,
    )
    // Query by aria-label directly: Testing Library's role+name lookup does
    // not expose a name for a `separator` (non-labelable role).
    const handle = container.querySelector('[aria-label="Resize chatter panel"]') as HTMLElement
    expect(handle).not.toBeNull()
    expect(handle).toHaveAttribute('aria-orientation', 'vertical')
    expect(handle).toHaveAttribute('aria-valuemin', '280')
    expect(handle).toHaveAttribute('aria-valuemax', '640')
    expect(handle).toHaveAttribute('aria-valuenow', '360')

    fireEvent.keyDown(handle, { key: 'ArrowLeft' })
    expect(useUiStore.getState().chatterWidth).toBe(368)
    expect(handle).toHaveAttribute('aria-valuenow', '368')

    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    expect(useUiStore.getState().chatterWidth).toBe(352)

    fireEvent.keyDown(handle, { key: 'Home' })
    expect(useUiStore.getState().chatterWidth).toBe(280)
    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    expect(useUiStore.getState().chatterWidth).toBe(280)

    fireEvent.keyDown(handle, { key: 'End' })
    expect(useUiStore.getState().chatterWidth).toBe(640)
    fireEvent.keyDown(handle, { key: 'ArrowLeft' })
    expect(useUiStore.getState().chatterWidth).toBe(640)
  })

  it('renders log entries in secondary text, never as a whole-entry opacity', async () => {
    const messages: ChatterMessageRecord[] = [
      {
        id: 'm2',
        author: 'bob@x.com',
        authorId: 'u2',
        kind: 'log',
        body: 'Status : open → won',
        createdAt: '2026-01-02T00:00:00Z',
      },
    ]
    const ops = { list: vi.fn(async () => messages), create: vi.fn() }
    render(
      <ChatterOpsProvider ops={ops}>
        <ChatterPanel entity="crm" recordId="1" />
      </ChatterOpsProvider>,
    )
    const text = await screen.findByText('bob@x.com - Status : open')
    // The text sits in a span inside the log-line Typography; assert on the
    // Typography itself, which carries the secondary text role.
    const line = text.closest('.MuiTypography-root')!
    expect(line).not.toBeNull()
    expect(emotionRules(line).some((r) => r.body.includes('color:'))).toBe(true)
    let el: Element | null = line
    for (let depth = 0; depth < 4 && el; depth++, el = el.parentElement) {
      expect(emotionRules(el).some((r) => r.body.includes('opacity:0.72'))).toBe(false)
    }
  })

  it('keeps the draft and reports a failed post instead of dropping it', async () => {
    const ops = {
      list: vi.fn(async () => []),
      create: vi.fn(async () => {
        throw new Error('Network down')
      }),
    }
    render(
      <ChatterOpsProvider ops={ops}>
        <ChatterPanel entity="crm" recordId="1" />
      </ChatterOpsProvider>,
    )
    await waitFor(() => expect(ops.list).toHaveBeenCalled())
    const composer = screen.getByPlaceholderText('Write a message…')
    fireEvent.change(composer, { target: { value: 'Unsent note' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Network down')
    expect(composer).toHaveValue('Unsent note')
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
    expect(ops.create).toHaveBeenCalledTimes(1)
  })

  it('posts once while a post is pending, even when Ctrl+Enter is pressed twice', async () => {
    let resolveCreate!: (m: ChatterMessageRecord) => void
    const ops = {
      list: vi.fn(async () => []),
      create: vi.fn(() => new Promise<ChatterMessageRecord>((resolve) => (resolveCreate = resolve))),
    }
    render(
      <ChatterOpsProvider ops={ops}>
        <ChatterPanel entity="crm" recordId="1" />
      </ChatterOpsProvider>,
    )
    await waitFor(() => expect(ops.list).toHaveBeenCalled())
    const composer = screen.getByPlaceholderText('Write a message…')
    fireEvent.change(composer, { target: { value: 'Once only' } })
    fireEvent.keyDown(composer, { key: 'Enter', ctrlKey: true })
    fireEvent.keyDown(composer, { key: 'Enter', ctrlKey: true })
    expect(ops.create).toHaveBeenCalledTimes(1)
    resolveCreate({
      id: 'm5',
      author: 'me@x.com',
      authorId: 'u3',
      kind: 'message',
      body: 'Once only',
      createdAt: '2026-01-05T00:00:00Z',
    })
    expect(await screen.findByText('Once only')).toBeInTheDocument()
  })

  it('exposes Send as a non-submitting button so the composer never saves the record', async () => {
    const ops = { list: vi.fn(async () => []), create: vi.fn() }
    render(
      <ChatterOpsProvider ops={ops}>
        <ChatterPanel entity="crm" recordId="1" />
      </ChatterOpsProvider>,
    )
    await waitFor(() => expect(ops.list).toHaveBeenCalled())
    expect(screen.getByRole('button', { name: 'Send' })).toHaveAttribute('type', 'button')
  })

  it('keeps report actions distinct from plain messages and log entries', async () => {
    const identity: Identity = {
      userId: 'u1',
      tenantId: 't1',
      roles: ['r'],
      permissions: ['report:sale.invoice:read'],
    }
    useSessionStore.setState({ identity })
    const messages: ChatterMessageRecord[] = [
      { id: 'm1', author: 'alice@x.com', authorId: 'u1', kind: 'message', body: 'Looks good', createdAt: '2026-01-01T00:00:00Z' },
      { id: 'm2', author: 'bob@x.com', authorId: 'u2', kind: 'log', body: 'Status : open → won', createdAt: '2026-01-02T00:00:00Z' },
      { id: 'r1', author: 'ann@x.com', authorId: 'u1', kind: 'report', body: '', createdAt: '2026-01-03T00:00:00Z', report: { id: 'o1', name: 'sale.invoice' } },
    ]
    const ops = { list: vi.fn(async () => messages), create: vi.fn() }
    render(
      <ChatterOpsProvider ops={ops}>
        <ChatterPanel entity="crm" recordId="1" />
      </ChatterOpsProvider>,
    )
    expect(await screen.findByText('Invoice')).toBeInTheDocument()
    // Only the report entry offers Preview/Download; messages and logs do not.
    expect(screen.getAllByRole('button', { name: 'Preview' })).toHaveLength(1)
    expect(screen.getAllByRole('link', { name: 'Download' })).toHaveLength(1)
  })

  it('the Send button stays disabled for a blank draft', async () => {
    const ops = { list: vi.fn(async () => []), create: vi.fn() }
    render(
      <ChatterOpsProvider ops={ops}>
        <ChatterPanel entity="crm" recordId="1" />
      </ChatterOpsProvider>,
    )
    await waitFor(() => expect(ops.list).toHaveBeenCalled())
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  })

  it('shows FeedSkeleton while initial ops.list is pending and replaces it with messages or "No activity yet."', async () => {
    let resolveList!: (items: ChatterMessageRecord[]) => void
    const ops = {
      list: vi.fn(() => new Promise<ChatterMessageRecord[]>((resolve) => (resolveList = resolve))),
      create: vi.fn(),
    }
    const { container, unmount } = render(
      <ChatterOpsProvider ops={ops}>
        <ChatterPanel entity="crm" recordId="1" />
      </ChatterOpsProvider>,
    )

    const skeleton = screen.getByRole('status', { name: 'Loading' })
    expect(skeleton).toHaveAttribute('aria-busy', 'true')
    expect(container.querySelectorAll('.MuiSkeleton-root').length).toBeGreaterThan(0)

    resolveList([
      {
        id: 'm1',
        author: 'alice@x.com',
        authorId: 'u1',
        kind: 'message',
        body: 'Loaded message',
        createdAt: '2026-01-01T00:00:00Z',
      },
    ])
    expect(await screen.findByText('Loaded message')).toBeInTheDocument()
    expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument()
    expect(screen.queryByText('No activity yet.')).not.toBeInTheDocument()
    unmount()

    let resolveEmpty!: (items: ChatterMessageRecord[]) => void
    const emptyOps = {
      list: vi.fn(() => new Promise<ChatterMessageRecord[]>((resolve) => (resolveEmpty = resolve))),
      create: vi.fn(),
    }
    const { unmount: unmountEmpty } = render(
      <ChatterOpsProvider ops={emptyOps}>
        <ChatterPanel entity="crm" recordId="2" />
      </ChatterOpsProvider>,
    )
    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument()
    resolveEmpty([])
    expect(await screen.findByText('No activity yet.')).toBeInTheDocument()
    expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument()
    unmountEmpty()

    let rejectList!: (err: Error) => void
    const errorOps = {
      list: vi.fn(() => new Promise<ChatterMessageRecord[]>((_, reject) => (rejectList = reject))),
      create: vi.fn(),
    }
    render(
      <ChatterOpsProvider ops={errorOps}>
        <ChatterPanel entity="crm" recordId="3" />
      </ChatterOpsProvider>,
    )
    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument()
    rejectList(new Error('Boom'))
    expect(await screen.findByText('No activity yet.')).toBeInTheDocument()
    expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument()
  })

  it('posts optimistically through trackSave and reconciles with the server record', async () => {
    let resolveCreate!: (m: ChatterMessageRecord) => void
    const ops = {
      list: vi.fn(async () => []),
      create: vi.fn(() => new Promise<ChatterMessageRecord>((resolve) => (resolveCreate = resolve))),
    }
    render(
      <ChatterOpsProvider ops={ops}>
        <SaveFeedbackHost />
        <ChatterPanel entity="crm" recordId="1" />
      </ChatterOpsProvider>,
    )
    await screen.findByText('No activity yet.')

    const composer = screen.getByPlaceholderText('Write a message…')
    fireEvent.change(composer, { target: { value: 'Optimistic note' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    // Immediately visible in the feed and draft cleared before ops.create resolves.
    expect(screen.getByText('Optimistic note')).toBeInTheDocument()
    expect(composer).toHaveValue('')
    expect(screen.queryByText('No activity yet.')).not.toBeInTheDocument()
    expect(screen.queryByText('me@x.com')).not.toBeInTheDocument()
    expect(screen.getByText('Saving…')).toBeInTheDocument()

    const createdAt = '2026-01-03T12:00:00Z'
    resolveCreate({
      id: 'srv-1',
      author: 'me@x.com',
      authorId: 'u3',
      kind: 'message',
      body: 'Optimistic note',
      createdAt,
    })

    expect(await screen.findByText('me@x.com')).toBeInTheDocument()
    expect(screen.getAllByText('Optimistic note')).toHaveLength(1)
    expect(screen.getByText(new Date(createdAt).toLocaleString())).toBeInTheDocument()
    expect(await screen.findByText('Saved.')).toBeInTheDocument()
  })

  it('rolls back an optimistic message and restores the draft when untouched on failure', async () => {
    let rejectCreate!: (err: Error) => void
    const ops = {
      list: vi.fn(async () => []),
      create: vi.fn(() => new Promise<ChatterMessageRecord>((_, reject) => (rejectCreate = reject))),
    }
    render(
      <ChatterOpsProvider ops={ops}>
        <ChatterPanel entity="crm" recordId="1" />
      </ChatterOpsProvider>,
    )
    await screen.findByText('No activity yet.')

    const composer = screen.getByPlaceholderText('Write a message…')
    fireEvent.change(composer, { target: { value: 'Unsent optimistic' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    expect(screen.getByText('Unsent optimistic', { selector: 'p' })).toBeInTheDocument()
    expect(composer).toHaveValue('')

    rejectCreate(new Error('Network down'))

    expect(await screen.findByRole('alert')).toHaveTextContent('Network down')
    expect(screen.queryByText('Unsent optimistic', { selector: 'p' })).not.toBeInTheDocument()
    expect(screen.getByText('No activity yet.')).toBeInTheDocument()
    expect(composer).toHaveValue('Unsent optimistic')
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
    expect(useSaveFeedbackStore.getState().pending).toBe(0)
    expect(useSaveFeedbackStore.getState().savedAt).toBeNull()
  })

  it('rolls back an optimistic message without overwriting a new draft typed while in flight', async () => {
    let rejectCreate!: (err: Error) => void
    const ops = {
      list: vi.fn(async () => []),
      create: vi.fn(() => new Promise<ChatterMessageRecord>((_, reject) => (rejectCreate = reject))),
    }
    render(
      <ChatterOpsProvider ops={ops}>
        <ChatterPanel entity="crm" recordId="1" />
      </ChatterOpsProvider>,
    )
    await screen.findByText('No activity yet.')

    const composer = screen.getByPlaceholderText('Write a message…')
    fireEvent.change(composer, { target: { value: 'First message' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    expect(screen.getByText('First message')).toBeInTheDocument()
    expect(composer).not.toBeDisabled()
    fireEvent.change(composer, { target: { value: 'Second draft' } })

    rejectCreate(new Error('Server rejected'))

    expect(await screen.findByRole('alert')).toHaveTextContent('Server rejected')
    expect(screen.queryByText('First message')).not.toBeInTheDocument()
    expect(composer).toHaveValue('Second draft')
  })

  it('reconciles each concurrent optimistic message without dropping the other', async () => {
    const resolvers: Array<(m: ChatterMessageRecord) => void> = []
    const ops = {
      list: vi.fn(async () => []),
      create: vi.fn(() => new Promise<ChatterMessageRecord>((resolve) => resolvers.push(resolve))),
    }
    render(
      <ChatterOpsProvider ops={ops}>
        <ChatterPanel entity="crm" recordId="1" />
      </ChatterOpsProvider>,
    )
    await screen.findByText('No activity yet.')

    const composer = screen.getByPlaceholderText('Write a message…')
    fireEvent.change(composer, { target: { value: 'First' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    fireEvent.change(composer, { target: { value: 'Second' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    expect(ops.create).toHaveBeenCalledTimes(2)
    expect(screen.getByText('First')).toBeInTheDocument()
    expect(screen.getByText('Second')).toBeInTheDocument()

    resolvers[0]!({
      id: 'srv-1',
      author: 'first@x.com',
      authorId: 'u1',
      kind: 'message',
      body: 'First',
      createdAt: '2026-01-03T12:00:00Z',
    })
    expect(await screen.findByText('first@x.com')).toBeInTheDocument()
    expect(screen.getByText('Second')).toBeInTheDocument()

    resolvers[1]!({
      id: 'srv-2',
      author: 'second@x.com',
      authorId: 'u1',
      kind: 'message',
      body: 'Second',
      createdAt: '2026-01-03T12:01:00Z',
    })
    expect(await screen.findByText('second@x.com')).toBeInTheDocument()
    expect(screen.getByText('First')).toBeInTheDocument()
    expect(screen.getByText('Second')).toBeInTheDocument()
  })
})
