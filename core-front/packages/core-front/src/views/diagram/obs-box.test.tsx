import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { Position, type EdgeProps } from '@xyflow/react'
import { setViewportWidth } from '../../test/viewport'
import { BusEdge, ObsBox, type BusEdgeType, type ObsBoxData } from './obs-box'
import type { ComponentProps } from 'react'

vi.mock('@xyflow/react', () => ({
  BaseEdge: ({ path }: { path: string }) => <path d={path} />,
  Handle: () => null,
  Position: { Top: 'top', Bottom: 'bottom', Left: 'left', Right: 'right' },
  useStore: (sel: (s: unknown) => unknown) => sel({ transform: [0, 0, 1], width: 0, height: 0 }),
}))

describe('BusEdge', () => {
  it('runs down to the bus, across to the trunk left of the child, down, then into its left side', () => {
    const props = {
      id: 'e', source: 'p', target: 'c', sourceX: 100, sourceY: 110, targetX: 300, targetY: 255,
      sourcePosition: Position.Bottom, targetPosition: Position.Left, data: { trunk: 20 },
    } as unknown as EdgeProps<BusEdgeType>
    const { container } = render(<svg><BusEdge {...props} /></svg>)
    expect(container.querySelector('path')!.getAttribute('d')).toBe('M100,110V140H280V255H300')
  })
})

afterEach(() => {
  cleanup()
  setViewportWidth(1280)
})

describe('ObsBox', () => {
  const data = (over: Partial<ObsBoxData> = {}): ObsBoxData => ({
    row: { id: 'b1', parent_id: null, kind: 'text', contact_id: null, user_id: null, title: 'A very long role title', text: 'Free text', color: '#ff0000', x: 0, y: 0 },
    editable: true,
    onColor: vi.fn(async () => {}),
    onDelete: vi.fn(),
    onEdit: vi.fn(),
    ...over,
  })
  const renderBox = (d: ObsBoxData) =>
    render(<ObsBox {...({ id: 'b1', data: d } as unknown as ComponentProps<typeof ObsBox>)} />)

  it('paints its color through sx so canvas hover and selection can override it', () => {
    renderBox(data())
    const paper = screen.getByTestId('obs-box')
    expect(paper).toHaveStyle({ backgroundColor: 'rgb(255, 0, 0)' })
    // An inline background would beat the canvas .selected/.hover rules.
    expect(paper.style.backgroundColor).toBe('')
  })

  it('wraps a long detailed title instead of clipping it on one line', () => {
    renderBox(data())
    expect(screen.getByText('A very long role title')).toHaveStyle({ whiteSpace: 'normal', overflowWrap: 'anywhere' })
  })

  it('gives its actions 44px touch targets on a phone', () => {
    setViewportWidth(390)
    renderBox(data())
    for (const name of ['Color', 'Delete']) {
      expect(screen.getByRole('button', { name })).toHaveStyle({ minWidth: '44px', minHeight: '44px' })
    }
  })
})
