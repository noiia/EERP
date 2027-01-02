import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import {
  ChartSkeleton,
  DiagramSkeleton,
  FeedSkeleton,
  MetricSkeleton,
  TableSkeleton,
} from './skeletons'

afterEach(() => cleanup())

describe('content-shaped skeletons', () => {
  it('TableSkeleton renders status container with header bar and rows × columns cells', () => {
    const { container } = render(<TableSkeleton rows={3} columns={2} label="Loading table" />)
    const status = screen.getByRole('status', { name: 'Loading table' })
    expect(status).toHaveAttribute('aria-busy', 'true')
    const skeletons = container.querySelectorAll('.MuiSkeleton-root')
    // 1 header bar + 3 rows × 2 columns
    expect(skeletons).toHaveLength(1 + 3 * 2)
    expect(skeletons[0]).toHaveClass('MuiSkeleton-wave')
  })

  it('TableSkeleton defaults to 4 × 4 cells and Loading label', () => {
    const { container } = render(<TableSkeleton />)
    expect(screen.getByRole('status', { name: 'Loading' })).toHaveAttribute('aria-busy', 'true')
    expect(container.querySelectorAll('.MuiSkeleton-root')).toHaveLength(1 + 4 * 4)
  })

  it('ChartSkeleton renders bar-shaped wave skeletons inside the requested height', () => {
    const { container } = render(<ChartSkeleton height={160} label="Loading chart" />)
    const status = screen.getByRole('status', { name: 'Loading chart' })
    expect(status).toHaveAttribute('aria-busy', 'true')
    expect(status).toHaveStyle({ height: '160px' })
    const bars = container.querySelectorAll('.MuiSkeleton-root')
    expect(bars.length).toBeGreaterThanOrEqual(4)
    expect(bars[0]).toHaveClass('MuiSkeleton-wave')
  })

  it('DiagramSkeleton renders 3 flowchart node skeleton cards', () => {
    const { container } = render(<DiagramSkeleton label="Loading diagram" />)
    const status = screen.getByRole('status', { name: 'Loading diagram' })
    expect(status).toHaveAttribute('aria-busy', 'true')
    const nodes = container.querySelectorAll('.MuiSkeleton-root')
    expect(nodes).toHaveLength(3)
    expect(nodes[0]).toHaveClass('MuiSkeleton-wave')
  })

  it('FeedSkeleton renders requested avatar + two-line rows', () => {
    const { container } = render(<FeedSkeleton items={4} label="Loading feed" />)
    const status = screen.getByRole('status', { name: 'Loading feed' })
    expect(status).toHaveAttribute('aria-busy', 'true')
    // 4 items × (1 circular avatar + 2 text lines)
    expect(container.querySelectorAll('.MuiSkeleton-root')).toHaveLength(4 * 3)
    expect(container.querySelectorAll('.MuiSkeleton-circular')).toHaveLength(4)
  })

  it('MetricSkeleton renders compact KPI caption and value skeletons', () => {
    const { container } = render(<MetricSkeleton label="Loading metric" />)
    const status = screen.getByRole('status', { name: 'Loading metric' })
    expect(status).toHaveAttribute('aria-busy', 'true')
    const parts = container.querySelectorAll('.MuiSkeleton-root')
    expect(parts).toHaveLength(2)
    expect(parts[0]).toHaveClass('MuiSkeleton-wave')
  })
})
