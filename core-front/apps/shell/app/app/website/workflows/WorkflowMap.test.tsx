import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import type { Block } from '@/website/types'
import type { WfPage } from '@/website/workflow'

// React Flow's canvas needs real layout (ResizeObserver, sizes) jsdom lacks: the stub
// renders the nodes/edges it is given and keeps its props, so the tests drive the
// map's own handlers (onNodeClick, onReconnect) the way React Flow would call them.
type RfNode = { id: string; data: { label: ReactNode }; selected?: boolean; position: { x: number; y: number }; connectable?: boolean; measured?: { width: number; height: number }; style?: Record<string, unknown> }
type RfEdge = { id: string; source: string; target: string; selected?: boolean; deletable?: boolean; reconnectable?: boolean | string; style?: { stroke?: string; strokeDasharray?: string; strokeWidth?: number }; labelBgPadding?: [number, number]; labelBgBorderRadius?: number }
type RfProps = {
  nodes: RfNode[]
  edges: RfEdge[]
  onNodeClick?: (e: unknown, n: RfNode) => void
  onReconnect?: (old: RfEdge, conn: { source: string; target: string; sourceHandle: null; targetHandle: null }) => void
  onConnect?: (conn: { source: string; target: string; sourceHandle: null; targetHandle: null }) => void
  isValidConnection?: (conn: { source: string; target: string }) => boolean
  onEdgeClick?: (e: unknown, edge: RfEdge) => void
  onNodesChange?: (changes: ({ type: 'position'; id: string; position?: { x: number; y: number } } | { type: 'dimensions'; id: string; dimensions?: { width: number; height: number } })[]) => void
  onNodeDragStop?: (e: unknown, n: RfNode) => void
  onBeforeDelete?: (els: { nodes: RfNode[]; edges: RfEdge[] }) => Promise<boolean>
  nodesDraggable?: boolean
  edgeTypes?: Record<string, (p: Record<string, unknown>) => ReactNode>
  nodesConnectable?: boolean
}
const rf = vi.hoisted(() => ({ props: null as unknown as RfProps, zoom: 1 }))
vi.mock('@xyflow/react', () => ({
  ReactFlow: (props: RfProps & { children?: ReactNode }) => {
    rf.props = props
    return (
      <div>
        {props.nodes.map((n) => (
          <button key={n.id} data-testid={`node-${n.id}`} onClick={(e) => props.onNodeClick?.(e, n)}>{n.data.label}</button>
        ))}
        {props.edges.map((e) => (
          <span key={e.id} data-testid={`edge-${e.id}`} data-target={e.target} data-selected={String(!!e.selected)} />
        ))}
        {props.children}
      </div>
    )
  },
  Background: () => null,
  BaseEdge: ({ label }: { label?: ReactNode }) => <span data-testid="edge-label">{label}</span>,
  useStore: (select: (s: { transform: [number, number, number] }) => unknown) => select({ transform: [0, 0, rf.zoom] }),
  getBezierPath: () => ['', 0, 0, 0, 0],
  Controls: () => null,
  MarkerType: { ArrowClosed: 'arrowclosed' },
  Position: { Left: 'left', Right: 'right' },
}))
vi.mock('@xyflow/react/dist/style.css', () => ({}))

const push = vi.fn()
const refresh = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh, prefetch: vi.fn() }) }))

const getPageLayout = vi.fn<(id: string) => Promise<Block[] | null>>()
const saveLayout = vi.fn<(id: string, layout: Block[]) => Promise<string | null>>()
const savePositions = vi.fn<(p: Record<string, { x: number; y: number }>) => Promise<string | null>>()
vi.mock('@/website/editor-actions', () => ({
  getPageLayout: (id: string) => getPageLayout(id),
  saveLayout: (id: string, layout: Block[]) => saveLayout(id, layout),
  saveWorkflowPositions: (p: Record<string, { x: number; y: number }>) => savePositions(p),
}))

import { WorkflowMap } from './WorkflowMap'

const hero = (href: string, next = ''): Block => ({ id: 'h1', type: 'hero', x: 0, y: 0, w: 36, h: 10, config: { cta_label: 'Go', cta_href: href, cta_next: next } })
const pages: WfPage[] = [
  { id: 'p-home', slug: '', title: 'Home', published: true, in_menu: true, layout: [hero('/about')] },
  { id: 'p-about', slug: 'about', title: 'About', published: true, in_menu: true, layout: [hero('/login', 'gone')] },
  { id: 'p-contact', slug: 'contact', title: 'Contact', published: true, in_menu: false, layout: [] },
]
const homeEdge = 'p-home:h1:cta_href'

beforeEach(() => {
  push.mockReset(); refresh.mockReset(); getPageLayout.mockReset(); saveLayout.mockReset(); savePositions.mockReset()
})

describe('WorkflowMap', () => {
  it('drops arrow labels when zoomed out', () => {
    render(<WorkflowMap pages={pages} />)
    const Edge = rf.props.edgeTypes!.labeled
    const props = { id: 'e', sourceX: 0, sourceY: 0, targetX: 100, targetY: 0, sourcePosition: 'right', targetPosition: 'left', label: 'Go' }
    const { rerender } = render(<>{Edge(props)}</>)
    expect(screen.getAllByTestId('edge-label').at(-1)).toHaveTextContent('Go')
    rf.zoom = 0.3
    rerender(<>{Edge(props)}</>)
    expect(screen.getAllByTestId('edge-label').at(-1)).toHaveTextContent('')
    rf.zoom = 1
  })

  it('renders a node per page plus the system and missing nodes', () => {
    render(<WorkflowMap pages={pages} />)
    for (const id of ['page:', 'page:about', 'page:contact', 'sys:login', 'page:gone']) {
      expect(screen.getByTestId(`node-${id}`)).toBeInTheDocument()
    }
    expect(screen.getByTestId('node-page:')).toHaveTextContent('Home')
  })

  it('opens a page in the builder on click; system and missing nodes are not clickable', () => {
    render(<WorkflowMap pages={pages} />)
    fireEvent.click(screen.getByTestId('node-page:about'))
    expect(push).toHaveBeenCalledWith('/app/website/pages/p-about/design')
    push.mockReset()
    fireEvent.click(screen.getByTestId('node-sys:login'))
    fireEvent.click(screen.getByTestId('node-page:gone'))
    expect(push).not.toHaveBeenCalled()
  })

  it('re-targets a dragged edge on the freshly read layout and saves it', async () => {
    // The page changed since the map loaded: an extra block exists. The save must keep it.
    const extra: Block = { id: 't1', type: 'text', x: 0, y: 10, w: 36, h: 2, config: { body: 'new' } }
    getPageLayout.mockResolvedValue([hero('/about'), extra])
    saveLayout.mockResolvedValue(null)
    render(<WorkflowMap pages={pages} canEdit />)
    const old = rf.props.edges.find((e) => e.id === homeEdge)!
    await act(async () => rf.props.onReconnect!(old, { source: 'page:', target: 'page:contact', sourceHandle: null, targetHandle: null }))
    expect(getPageLayout).toHaveBeenCalledWith('p-home')
    expect(saveLayout).toHaveBeenCalledWith('p-home', [hero('/contact'), extra])
    await waitFor(() => expect(screen.getByTestId(`edge-${homeEdge}`)).toHaveAttribute('data-target', 'page:contact'))
    expect(refresh).toHaveBeenCalled()
  })

  it('shows the error and snaps the edge back when the save fails', async () => {
    getPageLayout.mockResolvedValue([hero('/about')])
    saveLayout.mockResolvedValue('slug is reserved')
    render(<WorkflowMap pages={pages} canEdit />)
    const old = rf.props.edges.find((e) => e.id === homeEdge)!
    await act(async () => rf.props.onReconnect!(old, { source: 'page:', target: 'page:contact', sourceHandle: null, targetHandle: null }))
    expect(await screen.findByText('slug is reserved')).toBeInTheDocument()
    expect(screen.getByTestId(`edge-${homeEdge}`)).toHaveAttribute('data-target', 'page:about')
  })

  it('snaps back without saving when the drop is refused', async () => {
    getPageLayout.mockResolvedValue([hero('/about')])
    render(<WorkflowMap pages={pages} canEdit />)
    const nextEdge = rf.props.edges.find((e) => e.id === 'p-about:h1:cta_href:next')!
    // cta_next is a slug: it can't point at the login page.
    await act(async () => rf.props.onReconnect!(nextEdge, { source: 'sys:login', target: 'sys:login', sourceHandle: null, targetHandle: null }))
    expect(saveLayout).not.toHaveBeenCalled()
    expect(screen.getByTestId('edge-p-about:h1:cta_href:next')).toHaveAttribute('data-target', 'page:gone')
  })

  it('lists problems and highlights the edge of the one clicked', () => {
    render(<WorkflowMap pages={pages} />)
    const item = screen.getByRole('button', { name: /link to a page that doesn't exist/i })
    expect(screen.getByTestId('edge-p-about:h1:cta_href:next')).toHaveAttribute('data-selected', 'false')
    fireEvent.click(item)
    expect(screen.getByTestId('edge-p-about:h1:cta_href:next')).toHaveAttribute('data-selected', 'true')
  })

  it('read-only: no moving, linking, re-targeting or removing', () => {
    render(<WorkflowMap pages={pages} />)
    expect(rf.props.nodesDraggable).toBe(false)
    expect(rf.props.nodesConnectable).toBe(false)
    const e = rf.props.edges.find((x) => x.id === homeEdge)!
    expect(e.reconnectable).toBe(false)
    expect(e.deletable).toBe(false)
    expect(screen.queryByRole('button', { name: 'Remove link' })).not.toBeInTheDocument()
  })

  it('places saved boxes where they were left and saves a moved one', async () => {
    savePositions.mockResolvedValue(null)
    render(<WorkflowMap pages={pages} canArrange positions={{ 'page:about': { x: 900, y: 40 }, 'page:deleted': { x: 1, y: 1 } }} />)
    expect(rf.props.nodes.find((n) => n.id === 'page:about')!.position).toEqual({ x: 900, y: 40 })
    act(() => rf.props.onNodesChange!([{ type: 'position', id: 'page:contact', position: { x: 50, y: 60 } }]))
    const contact = rf.props.nodes.find((n) => n.id === 'page:contact')!
    expect(contact.position).toEqual({ x: 50, y: 60 })
    await act(async () => rf.props.onNodeDragStop!({}, contact))

    // A stale id (page deleted since) is dropped from the saved set.
    expect(savePositions).toHaveBeenCalledWith({ 'page:about': { x: 900, y: 40 }, 'page:contact': { x: 50, y: 60 } })
  })

  it('a box dropped on another lands beside it, and labels get a spot of their own', async () => {
    savePositions.mockResolvedValue(null)
    render(<WorkflowMap pages={pages} canArrange positions={{ 'page:about': { x: 900, y: 40 } }} />)
    const contact = { ...rf.props.nodes.find((n) => n.id === 'page:contact')!, position: { x: 905, y: 45 } }
    await act(async () => rf.props.onNodeDragStop!({}, contact))
    const saved = savePositions.mock.calls[0][0]['page:contact']
    expect(saved).not.toEqual({ x: 905, y: 45 })
    // Default box size 150×40 plus the 16px gap: clear of page:about on at least one axis.
    expect(Math.abs(saved.x - 900) >= 166 || Math.abs(saved.y - 40) >= 56).toBe(true)
    const edges = rf.props.edges as (RfEdge & { type?: string; data?: { spot?: unknown } })[]
    expect(edges.every((e) => e.type === 'labeled' && e.data?.spot)).toBe(true)
  })

  it('a new arrow asks which block holds it, then saves a new button block', async () => {
    getPageLayout.mockResolvedValue([])
    saveLayout.mockResolvedValue(null)
    render(<WorkflowMap pages={pages} canEdit />)
    expect(rf.props.isValidConnection!({ source: 'page:contact', target: 'page:gone' })).toBe(false)
    expect(rf.props.isValidConnection!({ source: 'sys:login', target: 'page:about' })).toBe(false)
    expect(rf.props.isValidConnection!({ source: 'page:contact', target: 'page:about' })).toBe(true)
    act(() => rf.props.onConnect!({ source: 'page:contact', target: 'page:about', sourceHandle: null, targetHandle: null }))
    expect(screen.getByRole('radio', { name: 'Add a new button block at the bottom of the page' })).toBeChecked()
    fireEvent.change(screen.getByLabelText(/Button text/), { target: { value: 'Learn more' } })
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Add link' })))
    expect(getPageLayout).toHaveBeenCalledWith('p-contact')
    const [id, layout] = saveLayout.mock.calls[0]
    expect(id).toBe('p-contact')
    expect(layout).toHaveLength(1)
    expect(layout[0]).toMatchObject({ type: 'section', config: { cta_href: '/about', cta_label: 'Learn more' } })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(rf.props.edges.some((e) => e.source === 'page:contact' && e.target === 'page:about')).toBe(true)
  })

  it('removes a selected arrow after confirmation; Delete asks too', async () => {
    getPageLayout.mockResolvedValue([hero('/about')])
    saveLayout.mockResolvedValue(null)
    render(<WorkflowMap pages={pages} canEdit />)
    const edge = rf.props.edges.find((e) => e.id === homeEdge)!
    expect(edge.deletable).toBe(true)
    // React Flow's own deletion is always refused: the map asks first.
    let allowed: boolean | undefined
    await act(async () => { allowed = await rf.props.onBeforeDelete!({ nodes: [], edges: [edge] }) })
    expect(allowed).toBe(false)
    expect(screen.getByText('Remove this link?')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByText('Remove this link?')).not.toBeInTheDocument())

    act(() => rf.props.onEdgeClick!({}, edge))
    fireEvent.click(screen.getByRole('button', { name: 'Remove link' }))
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Remove' })))
    expect(saveLayout).toHaveBeenCalledWith('p-home', [{ ...hero('/about'), config: {} }])
    await waitFor(() => expect(screen.queryByTestId(`edge-${homeEdge}`)).not.toBeInTheDocument())
  })

  it('wraps a long node label in a bounded, padded box instead of overflowing', () => {
    const longTitle = 'A very long page title that must wrap inside its workflow box rather than running past it'
    render(<WorkflowMap pages={[{ ...pages[0], title: longTitle }]} />)
    expect(screen.getByTestId('node-page:')).toHaveTextContent(longTitle)
    const node = rf.props.nodes.find((n) => n.id === 'page:')!
    expect(node.style).toMatchObject({ maxWidth: 280, minWidth: 160, padding: 12, borderRadius: 6 })
  })

  it('marks a selected node with a focus outline and selected fill, not a primary shadow', () => {
    render(<WorkflowMap pages={[{ id: 'p-u', slug: 'unpub', title: 'Unpublished', published: false, in_menu: true, layout: [] }, ...pages]} />)
    fireEvent.click(screen.getByRole('button', { name: /unpublished page in the menu/i }))
    const node = rf.props.nodes.find((n) => n.id === 'page:unpub')!
    expect(node.selected).toBe(true)
    expect(node.style?.outline).toMatch(/^2px solid /)
    expect(node.style?.boxShadow).toBeUndefined()
    const other = rf.props.nodes.find((n) => n.id === 'page:')!
    expect(node.style?.background).not.toBe(other.style?.background)
  })

  it('distinguishes problem edges by dash pattern as well as colour, and pads their labels', () => {
    render(<WorkflowMap pages={pages} />)
    const errorEdge = rf.props.edges.find((e) => e.id === 'p-about:h1:cta_href:next')!
    expect(errorEdge.style?.strokeDasharray).toBe('2 3')
    expect(errorEdge.labelBgPadding).toEqual([4, 6])
    expect(errorEdge.labelBgBorderRadius).toBe(4)
    const plain = rf.props.edges.find((e) => e.id === homeEdge)!
    expect(plain.style?.strokeDasharray).toBeUndefined()
  })

  it('legends problem levels with distinct shapes, not colour alone', () => {
    render(<WorkflowMap pages={pages} />)
    expect(screen.getByText('Selected page')).toBeInTheDocument()
    expect(document.querySelector('.fa-triangle-exclamation')).not.toBeNull()
    expect(document.querySelector('.fa-circle-exclamation')).not.toBeNull()
  })

  it('keeps a box clear of a neighbour measured after resize, not the default size', async () => {
    savePositions.mockResolvedValue(null)
    render(<WorkflowMap pages={pages} canArrange positions={{ 'page:about': { x: 900, y: 40 } }} />)
    act(() => rf.props.onNodesChange!([
      { type: 'dimensions', id: 'page:about', dimensions: { width: 200, height: 60 } },
      { type: 'dimensions', id: 'page:contact', dimensions: { width: 200, height: 60 } },
    ]))
    const contact = { ...rf.props.nodes.find((n) => n.id === 'page:contact')!, position: { x: 905, y: 45 } }
    await act(async () => rf.props.onNodeDragStop!({}, contact))
    const saved = savePositions.mock.calls[0][0]['page:contact']
    // 200px wide + 16px gap, 60px tall + 16px gap.
    expect(Math.abs(saved.x - 900) >= 216 || Math.abs(saved.y - 40) >= 76).toBe(true)
  })

  it('keeps every box measured while one is dragged, so none disappears', () => {
    render(<WorkflowMap pages={pages} canArrange />)
    act(() => rf.props.onNodesChange!(rf.props.nodes.map((n) => ({ type: 'dimensions' as const, id: n.id, dimensions: { width: 150, height: 40 } }))))
    act(() => rf.props.onNodesChange!([{ type: 'position', id: 'page:about', position: { x: 10, y: 10 } }]))
    for (const n of rf.props.nodes) expect(n.measured).toEqual({ width: 150, height: 40 })
  })
})
