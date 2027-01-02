import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactGridLayoutProps } from 'react-grid-layout'
import { GraphRenderer, applyRGLLayout } from './graph-renderer'
import { GraphOpsProvider, type GraphOps } from './graph-ops'
import type { GraphLayout, Tile } from '../api/graph'
import type { ViewDescriptor } from './descriptor'
import { useSessionStore, type Identity } from './session-store'

// react-grid-layout's actual drag/resize (react-draggable/react-resizable) measure
// real DOM geometry (getBoundingClientRect), which jsdom always reports as a zero
// rect — there is no event-simulation path to drive it (this is exactly the
// jsdom-testability concern docs/roadmaps/list-view-modes.md's Architecture
// Decision #7 named). So we mock at the COMPONENT boundary instead of the DOM-event
// boundary: capture the props GraphRenderer hands to <ReactGridLayout>, assert on
// those, and drive onLayoutChange directly to simulate "a drag/resize just
// finished." Real compaction/collision behavior is NOT covered here — see the
// real-browser verification pass in the roadmap doc instead.
let capturedRGLProps: ReactGridLayoutProps | null = null

// The measured container width GraphRenderer sees — mutable so tests can drive
// the phone projection (< layout.phoneMaxWidth) as well as the desktop grid.
const measured = vi.hoisted(() => ({ containerWidth: 900 }))

vi.mock('react-grid-layout', () => ({
  __esModule: true,
  default: (props: ReactGridLayoutProps) => {
    capturedRGLProps = props
    return <div data-testid="rgl-mock">{props.children}</div>
  },
  useContainerWidth: () => ({
    width: measured.containerWidth,
    mounted: true,
    containerRef: { current: null },
    measureWidth: () => {},
  }),
  verticalCompactor: (layout: unknown) => layout,
}))

/** The most recent props GraphRenderer handed to the mocked <ReactGridLayout>. */
function rgl(): ReactGridLayoutProps {
  if (!capturedRGLProps) throw new Error('ReactGridLayout has not rendered yet')
  return capturedRGLProps
}

interface Deal {
  id: string
  name: string
}

const descriptor: ViewDescriptor<Deal> = {
  entity: 'crm',
  viewType: 'tree',
  fields: [{ name: 'name', label: 'Name', type: 'text' }],
}

function identityWith(permissions: string[]): Identity {
  return { userId: 'u1', tenantId: 't1', roles: ['tester'], permissions }
}

function fakeOps(overrides: Partial<GraphOps> = {}): GraphOps {
  return {
    get: vi.fn(async () => ({ tiles: [] }) as GraphLayout),
    save: vi.fn(async () => ({ ok: true }) as const),
    ...overrides,
  }
}

async function pickWidgetType(name: string) {
  fireEvent.mouseDown(screen.getByLabelText('Widget type'))
  fireEvent.click(await screen.findByRole('option', { name }))
}

const savedTile: Tile = { id: 't1', x: 0, y: 0, w: 6, h: 6, type: 'stat', title: 'Revenue', config: {} }

describe('GraphRenderer', () => {
  beforeEach(() => {
    useSessionStore.setState({ identity: null })
    capturedRGLProps = null
    measured.containerWidth = 900
  })

  it('aggregates a tile server-side over every row when the host supports it (no partial badge)', async () => {
    const statTile: Tile = { ...savedTile, config: { field: 'amount', aggregate: 'sum' } }
    const aggregate = vi.fn(async () => [{ value: 123456, count: 100000 }])
    const ops = fakeOps({ get: vi.fn(async () => ({ tiles: [statTile] })), aggregate })
    render(
      <GraphOpsProvider ops={ops}>
        <GraphRenderer
          descriptor={{ ...descriptor, listFilter: { filter: { kind: 'deal' } } }}
          records={[{ id: '1', name: 'a' }]}
          recordTotal={100000}
          listOptions={{ filter: { status: 'won' } }}
        />
      </GraphOpsProvider>,
    )
    expect(await screen.findByText('123,456.00')).toBeInTheDocument()
    expect(screen.queryByText(/Partial data/)).not.toBeInTheDocument()
    expect(aggregate).toHaveBeenCalledWith(
      'crm',
      { aggregate: 'sum', value: 'amount' },
      { filter: { kind: 'deal', status: 'won' } },
    )
  })

  it('flags a client-side tile as partial when the total exceeds the loaded page', async () => {
    const countTile: Tile = { ...savedTile, config: { field: 'name', aggregate: 'count' } }
    const ops = fakeOps({ get: vi.fn(async () => ({ tiles: [countTile] })) })
    render(
      <GraphOpsProvider ops={ops}>
        <GraphRenderer
          descriptor={descriptor}
          records={[
            { id: '1', name: 'a' },
            { id: '2', name: 'b' },
            { id: '3', name: 'c' },
          ]}
          recordTotal={500}
        />
      </GraphOpsProvider>,
    )
    expect(await screen.findByText('Partial data: 3 of 500')).toBeInTheDocument()
    expect(screen.getByText('3.00')).toBeInTheDocument()
  })

  it('renders an inert message with no crash when no GraphOpsProvider is mounted', () => {
    render(<GraphRenderer descriptor={descriptor} records={[]} />)
    expect(screen.getByText(/Graph layouts are not available/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
  })

  it('loads the saved layout and renders it read-only without write permission', async () => {
    const ops = fakeOps({ get: vi.fn(async () => ({ tiles: [savedTile] })) })
    render(
      <GraphOpsProvider ops={ops}>
        <GraphRenderer descriptor={descriptor} records={[]} />
      </GraphOpsProvider>,
    )
    await waitFor(() => expect(ops.get).toHaveBeenCalledWith('crm'))
    expect(await screen.findByTestId('graph-tile-t1')).toHaveTextContent('Revenue')
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Hide widget' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '+ Add widget' })).not.toBeInTheDocument()
    expect(rgl().dragConfig!.enabled).toBe(false)
    expect(rgl().resizeConfig!.enabled).toBe(false)
  })

  it('centers the tiles in read mode, and gives the editor the full canvas', async () => {
    useSessionStore.setState({ identity: identityWith(['settings:views:write']) })
    const ops = fakeOps({ get: vi.fn(async () => ({ tiles: [savedTile, { ...savedTile, id: 't2', x: 6 }] })) })
    render(
      <GraphOpsProvider ops={ops}>
        <GraphRenderer descriptor={descriptor} records={[]} />
      </GraphOpsProvider>,
    )
    await screen.findByTestId('graph-tile-t2')
    // Two 6-column tiles = 12 × 30px, centered in the 900px container.
    expect(rgl().width).toBe(360)
    expect(rgl().gridConfig!.cols).toBe(12)
    expect(screen.getByTestId('graph-grid')).toHaveStyle({ width: '360px', marginLeft: 'auto', marginRight: 'auto' })

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(rgl().width).toBe(900)
    expect(rgl().gridConfig!.cols).toBe(30)
  })

  it('shows Edit only for a session granted settings:views:write', async () => {
    useSessionStore.setState({ identity: identityWith(['settings:views:write']) })
    render(
      <GraphOpsProvider ops={fakeOps()}>
        <GraphRenderer descriptor={descriptor} records={[]} />
      </GraphOpsProvider>,
    )
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeInTheDocument()
  })

  it('the editing grid uses a fixed GRID_UNIT row height and a container-width-derived column count', async () => {
    useSessionStore.setState({ identity: identityWith(['settings:views:write']) })
    render(
      <GraphOpsProvider ops={fakeOps({ get: vi.fn(async () => ({ tiles: [savedTile] })) })}>
        <GraphRenderer descriptor={descriptor} records={[]} />
      </GraphOpsProvider>,
    )
    await screen.findByTestId('graph-tile-t1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    // useContainerWidth is mocked to 900px; cols = round(900/30) = 30.
    expect(rgl().gridConfig).toMatchObject({ cols: 30, rowHeight: 30 })
  })

  it('edit mode enables drag/resize and reveals Hide/Configure/Add widget; view mode has none', async () => {
    useSessionStore.setState({ identity: identityWith(['settings:views:write']) })
    render(
      <GraphOpsProvider ops={fakeOps({ get: vi.fn(async () => ({ tiles: [savedTile] })) })}>
        <GraphRenderer descriptor={descriptor} records={[]} />
      </GraphOpsProvider>,
    )
    await screen.findByTestId('graph-tile-t1')
    expect(rgl().dragConfig!.enabled).toBe(false)
    expect(rgl().resizeConfig!.enabled).toBe(false)
    expect(screen.queryByRole('button', { name: 'Hide widget' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(rgl().dragConfig!.enabled).toBe(true)
    expect(rgl().resizeConfig!.enabled).toBe(true)
    expect(screen.getByRole('button', { name: 'Configure widget' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Hide widget' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '+ Add widget' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
  })

  it('in edit mode a click on a tile opens its wizard filled with the tile; a drag or view mode does not', async () => {
    useSessionStore.setState({ identity: identityWith(['settings:views:write']) })
    render(
      <GraphOpsProvider ops={fakeOps({ get: vi.fn(async () => ({ tiles: [savedTile] })) })}>
        <GraphRenderer descriptor={descriptor} records={[]} />
      </GraphOpsProvider>,
    )
    await screen.findByTestId('graph-tile-t1')
    const card = () => screen.getByTestId('graph-card-t1')
    fireEvent.click(card())
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.pointerDown(card(), { clientX: 10, clientY: 10 })
    fireEvent.click(card(), { clientX: 60, clientY: 10 })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    fireEvent.pointerDown(card(), { clientX: 10, clientY: 10 })
    fireEvent.click(card(), { clientX: 11, clientY: 10 })
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Configure widget')).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Title')).toHaveValue('Revenue')
  })

  it('Add default graphs brings the module defaults onto the draft, then saves them like any tile', async () => {
    useSessionStore.setState({ identity: identityWith(['settings:views:write']) })
    const d1: Tile = { id: 'd1', x: 0, y: 0, w: 4, h: 4, type: 'pie', title: 'By stage', config: {} }
    const d2: Tile = { id: 'd2', x: 4, y: 2, w: 4, h: 4, type: 'stat', title: 'Done', config: {} }
    const save = vi.fn(async () => ({ ok: true as const }))
    render(
      <GraphOpsProvider ops={fakeOps({ get: vi.fn(async () => ({ tiles: [savedTile, { ...d2, hidden: true }], defaults: [d1, d2] })), save })}>
        <GraphRenderer descriptor={descriptor} records={[]} />
      </GraphOpsProvider>,
    )
    await screen.findByTestId('graph-tile-t1')
    // Edit mode only.
    expect(screen.queryByRole('button', { name: 'Add default graphs' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add default graphs' }))
    // Every default is on the canvas now: the button goes away.
    expect(screen.queryByRole('button', { name: 'Add default graphs' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(save).toHaveBeenCalled())
    const tiles = (save.mock.calls[0] as unknown as [string, Tile[]])[1]
    // The hidden default is shown where it was; the absent one lands below the visible tiles (t1 ends at y 6).
    expect(tiles.find((tl) => tl.id === 'd2')).toMatchObject({ x: 4, y: 2, hidden: false })
    expect(tiles.find((tl) => tl.id === 'd1')).toMatchObject({ x: 0, y: 6, w: 4, h: 4, type: 'pie' })
    expect(tiles).toHaveLength(3)
  })

  it('offers no Add default graphs without module defaults', async () => {
    useSessionStore.setState({ identity: identityWith(['settings:views:write']) })
    render(
      <GraphOpsProvider ops={fakeOps({ get: vi.fn(async () => ({ tiles: [savedTile] })) })}>
        <GraphRenderer descriptor={descriptor} records={[]} />
      </GraphOpsProvider>,
    )
    await screen.findByTestId('graph-tile-t1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(screen.queryByRole('button', { name: 'Add default graphs' })).not.toBeInTheDocument()
  })

  it('the whole tile is the drag surface, and resize is enabled from all 8 handles', async () => {
    useSessionStore.setState({ identity: identityWith(['settings:views:write']) })
    render(
      <GraphOpsProvider ops={fakeOps({ get: vi.fn(async () => ({ tiles: [savedTile] })) })}>
        <GraphRenderer descriptor={descriptor} records={[]} />
      </GraphOpsProvider>,
    )
    await screen.findByTestId('graph-tile-t1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    // No dragConfig.handle: there's no dedicated header anymore, so RGL's default
    // (an unset/empty handle selector) makes the entire tile draggable.
    expect(rgl().dragConfig!.handle).toBeUndefined()
    expect(rgl().dragConfig!.cancel).toBe('.graph-tile-no-drag')
    expect(rgl().resizeConfig!.handles).toEqual(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'])
  })

  it('the tile has no header bar, a 5px gap from its occupied cell, and 8px rounded corners', async () => {
    render(
      <GraphOpsProvider ops={fakeOps({ get: vi.fn(async () => ({ tiles: [savedTile] })) })}>
        <GraphRenderer descriptor={descriptor} records={[]} />
      </GraphOpsProvider>,
    )
    const cell = await screen.findByTestId('graph-tile-t1')
    expect(screen.queryByTestId('graph-tile-header-t1')).not.toBeInTheDocument()
    const card = cell.firstElementChild as HTMLElement
    expect(card).toHaveStyle({ borderRadius: '8px', inset: '5px' })
    // The title renders at a larger variant than the old header's "caption" one.
    expect(screen.getByText('Revenue')).toHaveClass('MuiTypography-subtitle1')
  })

  it('each tile\'s layout item carries its type\'s minimum size', async () => {
    useSessionStore.setState({ identity: identityWith(['settings:views:write']) })
    const pieTile: Tile = { id: 't2', x: 0, y: 6, w: 6, h: 6, type: 'pie', config: {} }
    render(
      <GraphOpsProvider ops={fakeOps({ get: vi.fn(async () => ({ tiles: [savedTile, pieTile] })) })}>
        <GraphRenderer descriptor={descriptor} records={[]} />
      </GraphOpsProvider>,
    )
    await screen.findByTestId('graph-tile-t1')
    const statItem = rgl().layout!.find((item: { i: string }) => item.i === 't1')
    const pieItem = rgl().layout!.find((item: { i: string }) => item.i === 't2')
    expect(statItem).toMatchObject({ minW: 2, minH: 2 })
    expect(pieItem).toMatchObject({ minW: 5, minH: 5 })
  })

  it('adding a widget appends a tile at the type/title chosen in the dialog', async () => {
    useSessionStore.setState({ identity: identityWith(['settings:views:write']) })
    render(
      <GraphOpsProvider ops={fakeOps({ get: vi.fn(async () => ({ tiles: [savedTile] })) })}>
        <GraphRenderer descriptor={descriptor} records={[]} />
      </GraphOpsProvider>,
    )
    await screen.findByTestId('graph-tile-t1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.click(screen.getByRole('button', { name: '+ Add widget' }))

    await pickWidgetType('pie')
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'By region' } })
    fireEvent.mouseDown(screen.getByLabelText('Group by field'))
    fireEvent.click(await screen.findByRole('option', { name: 'Name' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    const cards = screen.getAllByTestId(/^graph-tile-(?!header-)/)
    const added = cards.find((el) => el.getAttribute('data-testid') !== 'graph-tile-t1')!
    expect(added).toHaveTextContent('By region')
    // Stacks below the existing tile (y = savedTile.y + savedTile.h = 6).
    const addedItem = rgl().layout!.find((item: { i: string }) => item.i !== 't1')
    expect(addedItem).toMatchObject({ x: 0, y: 6, minW: 5, minH: 5 })
  })

  it('hiding a tile removes it from the grid and lists it as a restorable chip', async () => {
    useSessionStore.setState({ identity: identityWith(['settings:views:write']) })
    render(
      <GraphOpsProvider ops={fakeOps({ get: vi.fn(async () => ({ tiles: [savedTile] })) })}>
        <GraphRenderer descriptor={descriptor} records={[]} />
      </GraphOpsProvider>,
    )
    await screen.findByTestId('graph-tile-t1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.click(screen.getByRole('button', { name: 'Hide widget' }))

    expect(screen.queryByTestId('graph-tile-t1')).not.toBeInTheDocument()
    expect(rgl().layout!).toEqual([])
    expect(screen.getByTestId('graph-hidden-chip-t1')).toHaveTextContent('Revenue')
  })

  it('restoring a hidden tile via its chip brings it back to its prior geometry', async () => {
    useSessionStore.setState({ identity: identityWith(['settings:views:write']) })
    render(
      <GraphOpsProvider ops={fakeOps({ get: vi.fn(async () => ({ tiles: [savedTile] })) })}>
        <GraphRenderer descriptor={descriptor} records={[]} />
      </GraphOpsProvider>,
    )
    await screen.findByTestId('graph-tile-t1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.click(screen.getByRole('button', { name: 'Hide widget' }))
    fireEvent.click(screen.getByTestId('graph-hidden-chip-t1'))

    expect(screen.queryByTestId('graph-hidden-chip-t1')).not.toBeInTheDocument()
    expect(await screen.findByTestId('graph-tile-t1')).toHaveTextContent('Revenue')
    const restoredItem = rgl().layout!.find((item: { i: string }) => item.i === 't1')
    expect(restoredItem).toMatchObject({ x: 0, y: 0, w: 6, h: 6 })
  })

  it('a hidden tile is excluded from Save\'s payload geometry changes but keeps its config', async () => {
    useSessionStore.setState({ identity: identityWith(['settings:views:write']) })
    const save = vi.fn(async () => ({ ok: true }) as const)
    render(
      <GraphOpsProvider ops={fakeOps({ get: vi.fn(async () => ({ tiles: [savedTile] })), save })}>
        <GraphRenderer descriptor={descriptor} records={[]} />
      </GraphOpsProvider>,
    )
    await screen.findByTestId('graph-tile-t1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.click(screen.getByRole('button', { name: 'Hide widget' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(save).toHaveBeenCalledWith('crm', [{ ...savedTile, hidden: true }]))
  })

  it('onLayoutChange updates the draft; Save persists the merged geometry', async () => {
    useSessionStore.setState({ identity: identityWith(['settings:views:write']) })
    const save = vi.fn(async () => ({ ok: true }) as const)
    render(
      <GraphOpsProvider ops={fakeOps({ get: vi.fn(async () => ({ tiles: [savedTile] })), save })}>
        <GraphRenderer descriptor={descriptor} records={[]} />
      </GraphOpsProvider>,
    )
    await screen.findByTestId('graph-tile-t1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))

    // Simulate "a drag/resize just finished" the way RGL itself would report it.
    act(() => rgl().onLayoutChange!([{ i: 't1', x: 2, y: 0, w: 6, h: 6 }]))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(save).toHaveBeenCalledWith('crm', [{ ...savedTile, x: 2, y: 0 }]))
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeInTheDocument()
  })

  it('onLayoutChange is a no-op outside edit mode', async () => {
    useSessionStore.setState({ identity: identityWith(['settings:views:write']) })
    render(
      <GraphOpsProvider ops={fakeOps({ get: vi.fn(async () => ({ tiles: [savedTile] })) })}>
        <GraphRenderer descriptor={descriptor} records={[]} />
      </GraphOpsProvider>,
    )
    await screen.findByTestId('graph-tile-t1')
    // View mode: no editing draft to mutate, even if the (inert) grid reports a change.
    act(() => rgl().onLayoutChange!([{ i: 't1', x: 2, y: 0, w: 6, h: 6 }]))
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const item = rgl().layout!.find((i: { i: string }) => i.i === 't1')
    expect(item).toMatchObject({ x: 0, y: 0 })
  })

  it('Cancel discards the in-progress edit', async () => {
    useSessionStore.setState({ identity: identityWith(['settings:views:write']) })
    const save = vi.fn(async () => ({ ok: true }) as const)
    render(
      <GraphOpsProvider ops={fakeOps({ get: vi.fn(async () => ({ tiles: [savedTile] })), save })}>
        <GraphRenderer descriptor={descriptor} records={[]} />
      </GraphOpsProvider>,
    )
    await screen.findByTestId('graph-tile-t1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    act(() => rgl().onLayoutChange!([{ i: 't1', x: 3, y: 0, w: 6, h: 6 }]))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(save).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument()
    // Re-entering Edit re-seeds the draft from the last SAVED layout, not the discarded one.
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const item = rgl().layout!.find((i: { i: string }) => i.i === 't1')
    expect(item).toMatchObject({ x: 0, y: 0 })
  })

  it('a rejected Save keeps the draft and surfaces the error', async () => {
    useSessionStore.setState({ identity: identityWith(['settings:views:write']) })
    const save = vi.fn(async () => ({ ok: false, message: 'Forbidden' }) as const)
    render(
      <GraphOpsProvider ops={fakeOps({ get: vi.fn(async () => ({ tiles: [savedTile] })), save })}>
        <GraphRenderer descriptor={descriptor} records={[]} />
      </GraphOpsProvider>,
    )
    await screen.findByTestId('graph-tile-t1')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByText('Forbidden')).toBeInTheDocument()
    // Still editing: Save/Cancel remain, the draft was not discarded.
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
  })

  describe('phone projection (docs/roadmaps/responsive-displays.md, Phase 2)', () => {
    // Two tiles whose (y, x) order DIFFERS from their array order, so the
    // projection's sort is actually exercised: t-bottom is first in the saved
    // array but sits lower on the canvas.
    const bottomTile: Tile = { id: 't-bottom', x: 0, y: 6, w: 6, h: 6, type: 'stat', title: 'Bottom', config: {} }
    const topTile: Tile = { id: 't-top', x: 0, y: 0, w: 6, h: 4, type: 'stat', title: 'Top', config: {} }
    const hiddenTile: Tile = { id: 't-hidden', x: 6, y: 0, w: 6, h: 6, type: 'stat', hidden: true, config: {} }
    const phoneOps = () => fakeOps({ get: vi.fn(async () => ({ tiles: [bottomTile, topTile, hiddenTile] })) })

    it('below phoneMaxWidth renders a single-column stack ordered by (y, x) — no RGL mounted', async () => {
      measured.containerWidth = 360
      render(
        <GraphOpsProvider ops={phoneOps()}>
          <GraphRenderer descriptor={descriptor} records={[]} />
        </GraphOpsProvider>,
      )
      await screen.findByTestId('graph-phone-stack')
      expect(screen.queryByTestId('rgl-mock')).not.toBeInTheDocument()
      expect(capturedRGLProps).toBeNull()

      const ids = screen
        .getAllByTestId(/^graph-tile-/)
        .map((el) => el.getAttribute('data-testid'))
      expect(ids).toEqual(['graph-tile-t-top', 'graph-tile-t-bottom'])
      // Hidden tiles stay hidden in the projection too.
      expect(screen.queryByTestId('graph-tile-t-hidden')).not.toBeInTheDocument()
    })

    it('sizes each projected tile h × GRID_UNIT tall, floored at the type minimum', async () => {
      measured.containerWidth = 360
      render(
        <GraphOpsProvider ops={phoneOps()}>
          <GraphRenderer descriptor={descriptor} records={[]} />
        </GraphOpsProvider>,
      )
      // h=6 → 180px; topTile's h=4 exceeds stat's minH=2, so no flooring here.
      expect(await screen.findByTestId('graph-tile-t-bottom')).toHaveStyle({ height: '180px' })
      expect(screen.getByTestId('graph-tile-t-top')).toHaveStyle({ height: '120px' })
    })

    it('hides Edit even for a session with settings:views:write — the projection is read-only', async () => {
      measured.containerWidth = 360
      useSessionStore.setState({ identity: identityWith(['settings:views:write']) })
      render(
        <GraphOpsProvider ops={phoneOps()}>
          <GraphRenderer descriptor={descriptor} records={[]} />
        </GraphOpsProvider>,
      )
      await screen.findByTestId('graph-phone-stack')
      expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Hide widget' })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: '+ Add widget' })).not.toBeInTheDocument()
    })

    it('at exactly 600 the desktop grid mounts: the phone switch is strictly below 600', async () => {
      measured.containerWidth = 600
      useSessionStore.setState({ identity: identityWith(['settings:views:write']) })
      render(
        <GraphOpsProvider ops={phoneOps()}>
          <GraphRenderer descriptor={descriptor} records={[]} />
        </GraphOpsProvider>,
      )
      await screen.findByTestId('rgl-mock')
      expect(screen.queryByTestId('graph-phone-stack')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument()
    })

    it('at 599 during an edit the projection writes nothing and parks the draft until 600', async () => {
      useSessionStore.setState({ identity: identityWith(['settings:views:write']) })
      const save = vi.fn(async () => ({ ok: true as const }))
      const ops = fakeOps({ get: vi.fn(async () => ({ tiles: [savedTile] })), save })
      const tree = () => (
        <GraphOpsProvider ops={ops}>
          <GraphRenderer descriptor={descriptor} records={[]} />
        </GraphOpsProvider>
      )
      const { rerender } = render(tree())
      await screen.findByTestId('graph-tile-t1')
      fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
      act(() => rgl().onLayoutChange!([{ i: 't1', x: 2, y: 0, w: 6, h: 6 }]))

      measured.containerWidth = 599
      rerender(tree())
      await screen.findByTestId('graph-phone-stack')
      expect(screen.queryByTestId('rgl-mock')).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: '+ Add widget' })).not.toBeInTheDocument()
      expect(save).not.toHaveBeenCalled()

      measured.containerWidth = 600
      rerender(tree())
      await screen.findByTestId('rgl-mock')
      // The parked draft (not the saved geometry) is still the one being edited.
      expect(rgl().layout!.find((i: { i: string }) => i.i === 't1')).toMatchObject({ x: 2 })
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      await waitFor(() => expect(save).toHaveBeenCalledWith('crm', [{ ...savedTile, x: 2 }]))
    })

    it('growing back past phoneMaxWidth restores the RGL grid path', async () => {
      measured.containerWidth = 360
      useSessionStore.setState({ identity: identityWith(['settings:views:write']) })
      const { rerender } = render(
        <GraphOpsProvider ops={phoneOps()}>
          <GraphRenderer descriptor={descriptor} records={[]} />
        </GraphOpsProvider>,
      )
      await screen.findByTestId('graph-phone-stack')

      measured.containerWidth = 900
      rerender(
        <GraphOpsProvider ops={phoneOps()}>
          <GraphRenderer descriptor={descriptor} records={[]} />
        </GraphOpsProvider>,
      )
      expect(await screen.findByTestId('rgl-mock')).toBeInTheDocument()
      expect(screen.queryByTestId('graph-phone-stack')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument()
    })
  })
})

describe('applyRGLLayout', () => {
  const tiles: Tile[] = [
    { id: 't1', x: 0, y: 0, w: 6, h: 6, type: 'stat', config: {} },
    { id: 't2', x: 6, y: 0, w: 4, h: 4, type: 'pie', config: {}, hidden: true },
  ]

  it('merges reported x/y/w/h onto the matching tile by id', () => {
    const result = applyRGLLayout(tiles, [{ i: 't1', x: 2, y: 1, w: 8, h: 7 }])
    expect(result.find((t) => t.id === 't1')).toMatchObject({ x: 2, y: 1, w: 8, h: 7 })
  })

  it('leaves a tile absent from the reported layout (hidden, not rendered) untouched', () => {
    const result = applyRGLLayout(tiles, [{ i: 't1', x: 2, y: 1, w: 8, h: 7 }])
    expect(result.find((t) => t.id === 't2')).toEqual(tiles[1])
  })

  it('preserves title/type/config, only replacing geometry', () => {
    const withTitle: Tile[] = [{ id: 't1', x: 0, y: 0, w: 6, h: 6, type: 'stat', title: 'Revenue', config: { a: 1 } }]
    const result = applyRGLLayout(withTitle, [{ i: 't1', x: 3, y: 3, w: 3, h: 3 }])
    expect(result[0]).toEqual({ id: 't1', x: 3, y: 3, w: 3, h: 3, type: 'stat', title: 'Revenue', config: { a: 1 } })
  })
})
