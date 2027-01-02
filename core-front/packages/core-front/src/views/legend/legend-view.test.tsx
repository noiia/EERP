import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { useUiStore } from '../ui-store'
import type { LegendItem } from './legend'
import { LegendBlock, LegendFrame, LegendMarkIcon, LegendPanel } from './legend-view'

const items: LegendItem[] = [
  { key: 'a', label: 'Critical path', reason: 'Zero slack', mark: { shape: 'line', color: '#f00', width: 2, arrow: true } },
  { key: 'b', label: 'Closed', mark: { shape: 'box', color: '#fff', outline: '#ccc', opacity: 0.5 } },
]

beforeEach(() => {
  act(() => useUiStore.getState().setLegend({ position: 'bottom-left', collapsed: false, showAll: false }))
})

describe('LegendMarkIcon', () => {
  it('keeps a diamond outline as a non-color cue', () => {
    const { container } = render(<LegendMarkIcon mark={{ shape: 'diamond', color: '#123456', outline: '#000000' }} />)
    const diamond = container.querySelectorAll('div')[1] as HTMLElement
    expect(diamond).toBeTruthy()
    expect(diamond.style.borderWidth).toBe('1px')
    expect(diamond.style.borderStyle).toBe('solid')
  })
})

describe('LegendPanel', () => {
  it('lists each entry with its reason and folds from the keyboard-reachable header button', () => {
    render(<LegendPanel items={items} />)
    const header = screen.getByRole('button', { name: /Legend/ })
    expect(header).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Critical path')).toBeInTheDocument()
    expect(screen.getByText('Zero slack')).toBeInTheDocument()
    fireEvent.click(header)
    expect(header).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Critical path')).toBeNull()
    expect(useUiStore.getState().legend.collapsed).toBe(true)
  })

  it('keeps "Show all" and the corner as user preferences', () => {
    render(<LegendPanel items={items} />)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show all' }))
    expect(useUiStore.getState().legend.showAll).toBe(true)
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Legend position' }))
    fireEvent.click(screen.getByRole('option', { name: 'Top right' }))
    expect(useUiStore.getState().legend.position).toBe('top-right')
  })

  it('floats over a canvas corner as an overlay', () => {
    act(() => useUiStore.getState().setLegend({ position: 'top-right' }))
    render(<LegendPanel items={items} overlay />)
    expect(screen.getByTestId('diagram-legend')).toHaveStyle({ position: 'absolute', top: '8px', right: '8px' })
  })

  it('says when the view has nothing to explain, and offers Show all', () => {
    render(<LegendPanel items={[]} />)
    expect(screen.getByText('Nothing to explain in this view')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Show all' })).toBeInTheDocument()
  })
})

describe('LegendFrame', () => {
  it('puts the panel above or below the diagram', () => {
    const { rerender, container } = render(<LegendFrame items={items}><div data-testid="diagram" /></LegendFrame>)
    const order = () => [...container.querySelectorAll('[data-testid="diagram"], [data-testid="diagram-legend"]')].map((e) => e.getAttribute('data-testid'))
    expect(order()).toEqual(['diagram', 'diagram-legend'])
    act(() => useUiStore.getState().setLegend({ position: 'top-left' }))
    rerender(<LegendFrame items={items}><div data-testid="diagram" /></LegendFrame>)
    expect(order()).toEqual(['diagram-legend', 'diagram'])
  })

  it('renders the diagram alone when the view has no legend', () => {
    render(<LegendFrame items={null}><div data-testid="diagram" /></LegendFrame>)
    expect(screen.queryByTestId('diagram-legend')).toBeNull()
  })
})

describe('LegendBlock', () => {
  it('draws every entry for an export, even with the panel folded', () => {
    act(() => useUiStore.getState().setLegend({ collapsed: true }))
    render(<LegendBlock items={items} />)
    const block = screen.getByTestId('legend-block')
    expect(within(block).getAllByRole('listitem')).toHaveLength(2)
    expect(within(block).getByText('Closed')).toBeInTheDocument()
  })

  it('draws nothing without entries', () => {
    const { container } = render(<LegendBlock items={[]} />)
    expect(container).toBeEmptyDOMElement()
  })
})
