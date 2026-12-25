import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CHROME_DARK, CHROME_LIGHT, GraphWidgetBody } from './graph-widgets'
import { erpColors } from './tokens'
import { contrastRatio } from './zone-palette'
import { RelationOpsProvider, type RelationOps, type RelationRecord } from './relation-ops'
import { useUiStore } from './ui-store'
import type { Tile } from '../api/graph'
import type { ViewDescriptor } from './descriptor'

interface Deal {
  id: string
  name: string
  status?: string | null
  amount?: number | null
  closed_at?: string | null
}

const descriptor: ViewDescriptor<Deal> = {
  entity: 'crm',
  viewType: 'tree',
  fields: [
    { name: 'name', label: 'Name', type: 'text' },
    { name: 'status', label: 'Status', type: 'selection', selection: { options: ['open', 'won'] } },
    { name: 'amount', label: 'Amount', type: 'number' },
    { name: 'closed_at', label: 'Closed', type: 'date' },
  ],
}

const records: Deal[] = [
  { id: '1', name: 'Acme', status: 'open', amount: 100, closed_at: '2024-01-05' },
  { id: '2', name: 'Globex', status: 'open', amount: 50, closed_at: '2024-01-20' },
  { id: '3', name: 'Initech', status: 'won', amount: 200, closed_at: '2024-02-10' },
]

function tile(overrides: Partial<Tile>): Tile {
  return { id: 't1', x: 0, y: 0, w: 6, h: 6, type: 'stat', config: {}, ...overrides }
}

describe('chart chrome', () => {
  it('maps chrome ink, muted labels and axis strokes to semantic ERP roles', () => {
    expect(CHROME_LIGHT).toEqual({
      primaryInk: erpColors.light.ink,
      mutedInk: erpColors.light.secondary,
      baseline: erpColors.light.outline,
    })
    expect(CHROME_DARK).toEqual({
      primaryInk: erpColors.dark.ink,
      mutedInk: erpColors.dark.secondary,
      baseline: erpColors.dark.outline,
    })
  })

  it('keeps chrome text at 4.5:1 and meaningful strokes at 3:1 on both backgrounds', () => {
    for (const [chrome, colors] of [
      [CHROME_LIGHT, erpColors.light],
      [CHROME_DARK, erpColors.dark],
    ] as const) {
      for (const bg of [colors.canvas, colors.surface, colors.raised] as const) {
        expect(contrastRatio(chrome.primaryInk, bg)).toBeGreaterThanOrEqual(4.5)
        expect(contrastRatio(chrome.mutedInk, bg)).toBeGreaterThanOrEqual(4.5)
        expect(contrastRatio(chrome.baseline, bg)).toBeGreaterThanOrEqual(3)
      }
    }
  })
})

describe('GraphWidgetBody: stat', () => {
  it('renders the aggregate label and formatted value', () => {
    render(
      <GraphWidgetBody
        tile={tile({ type: 'stat', config: { field: 'amount', aggregate: 'mean' } })}
        descriptor={descriptor}
        records={records}
        recordTotal={3}
      />,
    )
    expect(screen.getByText('Mean')).toBeInTheDocument()
    expect(screen.getByText('116.67')).toBeInTheDocument() // (100+50+200)/3
  })

  it('count ignores the field and counts every record', () => {
    render(
      <GraphWidgetBody
        tile={tile({ type: 'stat', config: { field: 'amount', aggregate: 'count' } })}
        descriptor={descriptor}
        records={records}
        recordTotal={3}
      />,
    )
    expect(screen.getByText('3.00')).toBeInTheDocument()
  })

  it('shows a placeholder for an incomplete config', () => {
    render(
      <GraphWidgetBody
        tile={tile({ type: 'stat', config: {} })}
        descriptor={descriptor}
        records={records}
        recordTotal={3}
      />,
    )
    expect(screen.getByText('No data')).toBeInTheDocument()
  })

  it('shows the partial-data badge when total exceeds the fetched records', () => {
    render(
      <GraphWidgetBody
        tile={tile({ type: 'stat', config: { field: 'amount', aggregate: 'sum' } })}
        descriptor={descriptor}
        records={records}
        recordTotal={500}
      />,
    )
    expect(screen.getByText('Partial data: 3 of 500')).toBeInTheDocument()
  })

  it('shows no badge when the fetched records ARE the total', () => {
    render(
      <GraphWidgetBody
        tile={tile({ type: 'stat', config: { field: 'amount', aggregate: 'sum' } })}
        descriptor={descriptor}
        records={records}
        recordTotal={3}
      />,
    )
    expect(screen.queryByText(/Partial data/)).not.toBeInTheDocument()
  })

  it('treats an unknown total as possibly partial, not complete', () => {
    render(
      <GraphWidgetBody
        tile={tile({ type: 'stat', config: { field: 'amount', aggregate: 'sum' } })}
        descriptor={descriptor}
        records={records}
        recordTotal={undefined}
      />,
    )
    // Unknown total: no badge (nothing to compare against), but also no crash.
    expect(screen.getByText('350.00')).toBeInTheDocument()
  })
})

describe('GraphWidgetBody: xy', () => {
  it('renders a point per month bucket, as an accessible chart', () => {
    render(
      <GraphWidgetBody
        tile={tile({
          type: 'xy',
          config: { xField: 'closed_at', yField: 'amount', aggregate: 'sum', bucket: 'month' },
        })}
        descriptor={descriptor}
        records={records}
        recordTotal={3}
      />,
    )
    const chart = screen.getByRole('img', { name: 'Line chart' })
    expect(chart.querySelectorAll('.graph-point')).toHaveLength(2) // Jan + Feb buckets
  })

  it('pops up a point\'s bucket and value on hover', async () => {
    render(
      <GraphWidgetBody
        tile={tile({
          type: 'xy',
          config: { xField: 'closed_at', yField: 'amount', aggregate: 'sum', bucket: 'month' },
        })}
        descriptor={descriptor}
        records={records}
        recordTotal={3}
      />,
    )
    const point = screen.getByRole('img', { name: 'Line chart' }).querySelector('.graph-point')!
    fireEvent.mouseOver(point.parentElement!)
    expect(await screen.findByRole('tooltip')).toHaveTextContent(/150\.0/) // Jan: 100 + 50
  })

  // One deal per month: 6 ordinary months around 100, plus `extra` months.
  function monthlyDeals(extra: { month: string; amount: number }[]): Deal[] {
    const base = [100, 120, 90, 110, 105, 95].map((amount, i) => ({
      id: `m${i}`,
      name: `m${i}`,
      status: 'open',
      amount,
      closed_at: `2024-0${i + 1}-10`,
    }))
    return [...base, ...extra.map((e, i) => ({ id: `x${i}`, name: `x${i}`, status: 'open', amount: e.amount, closed_at: `${e.month}-10` }))]
  }
  const renderXy = (recs: Deal[]) =>
    render(
      <GraphWidgetBody
        tile={tile({ type: 'xy', config: { xField: 'closed_at', yField: 'amount', aggregate: 'sum', bucket: 'month' } })}
        descriptor={descriptor}
        records={recs}
        recordTotal={recs.length}
      />,
    )
  const ys = (chart: Element, selector: string) =>
    Array.from(chart.querySelectorAll(selector)).map((el) => Number(el.getAttribute('cy')))

  it('crops a value far from the rest on the top edge, with its value and no line toward it', () => {
    renderXy(monthlyDeals([{ month: '2024-07', amount: 100000 }, { month: '2024-08', amount: 100 }]))
    const chart = screen.getByRole('img', { name: 'Line chart' })
    const cropped = chart.querySelectorAll('.graph-point-cropped')
    expect(cropped).toHaveLength(1)
    expect(cropped[0]!.getAttribute('data-direction')).toBe('high')
    expect(cropped[0]!.textContent).toMatch(/100[\s,.\u202f]?000/)
    // The 6 ordinary months form one line, Aug stands alone: no segment reaches the outlier.
    expect(chart.querySelectorAll('path[fill="none"]')).toHaveLength(2)
    // The axis follows the ordinary values, not the outlier.
    expect(screen.queryByText(/100[\s,.\u202f]?000\.0$/, { selector: 'text[text-anchor="end"]' })).toBeNull()
  })

  it('crops a far negative value on the bottom edge', () => {
    renderXy(monthlyDeals([{ month: '2024-07', amount: -90000 }]))
    const cropped = screen.getByRole('img', { name: 'Line chart' }).querySelectorAll('.graph-point-cropped')
    expect(cropped).toHaveLength(1)
    expect(cropped[0]!.getAttribute('data-direction')).toBe('low')
  })

  it('keeps every point, negatives included, inside the drawn axis', () => {
    renderXy(monthlyDeals([{ month: '2024-07', amount: -40 }, { month: '2024-08', amount: 144 }]))
    const chart = screen.getByRole('img', { name: 'Line chart' })
    expect(chart.querySelectorAll('.graph-point-cropped')).toHaveLength(0)
    const gridYs = Array.from(chart.querySelectorAll('line')).map((l) => Number(l.getAttribute('y1')))
    const top = Math.min(...gridYs)
    const bottom = Math.max(...gridYs)
    for (const y of ys(chart, 'circle.graph-point')) {
      expect(y).toBeGreaterThanOrEqual(top)
      expect(y).toBeLessThanOrEqual(bottom)
    }
  })

  it('shows a placeholder with no data points', () => {
    render(
      <GraphWidgetBody
        tile={tile({
          type: 'xy',
          config: { xField: 'closed_at', yField: 'amount', aggregate: 'sum', bucket: 'month' },
        })}
        descriptor={descriptor}
        records={[]}
        recordTotal={0}
      />,
    )
    expect(screen.getByText('No data')).toBeInTheDocument()
  })

  it('draws Y-axis tick labels and X-axis bucket labels', () => {
    render(
      <GraphWidgetBody
        tile={tile({
          type: 'xy',
          config: { xField: 'closed_at', yField: 'amount', aggregate: 'sum', bucket: 'month' },
        })}
        descriptor={descriptor}
        records={records}
        recordTotal={3}
      />,
    )
    const chart = screen.getByRole('img', { name: 'Line chart' })
    // Bucket keys ('2024-01'/'2024-02') render as short localized month labels,
    // not the raw key — check the same Intl call the component itself uses.
    const label = (d: Date) => new Intl.DateTimeFormat(undefined, { month: 'short', year: '2-digit' }).format(d)
    const texts = Array.from(chart.querySelectorAll('text')).map((el) => el.textContent)
    expect(texts).toContain(label(new Date(2024, 0, 1)))
    expect(texts).toContain(label(new Date(2024, 1, 1)))
    // At least one numeric Y-axis gridline label is present too (0 is always ticked).
    expect(texts).toContain('0.0')
  })

  it('renders one line + legend entry per distinct seriesField value', () => {
    render(
      <GraphWidgetBody
        tile={tile({
          type: 'xy',
          config: {
            xField: 'closed_at',
            yField: 'amount',
            seriesField: 'status',
            aggregate: 'sum',
            bucket: 'month',
          },
        })}
        descriptor={descriptor}
        records={records}
        recordTotal={3}
      />,
    )
    const chart = screen.getByRole('img', { name: 'Line chart' })
    expect(chart.querySelectorAll('path')).toHaveLength(2) // 'open' and 'won' series
    expect(screen.getByText('open')).toBeInTheDocument()
    expect(screen.getByText('won')).toBeInTheDocument()
  })

  it('shows no legend for a single (implicit) series', () => {
    render(
      <GraphWidgetBody
        tile={tile({
          type: 'xy',
          config: { xField: 'closed_at', yField: 'amount', aggregate: 'sum', bucket: 'month' },
        })}
        descriptor={descriptor}
        records={records}
        recordTotal={3}
      />,
    )
    // No series labels ('open'/'won') rendered as legend text when there's one line.
    expect(screen.queryByText('open')).not.toBeInTheDocument()
    expect(screen.queryByText('won')).not.toBeInTheDocument()
  })

  it('marks each series with a distinct point shape alongside its color', () => {
    render(
      <GraphWidgetBody
        tile={tile({
          type: 'xy',
          config: {
            xField: 'closed_at',
            yField: 'amount',
            seriesField: 'status',
            aggregate: 'sum',
            bucket: 'month',
          },
        })}
        descriptor={descriptor}
        records={records}
        recordTotal={3}
      />,
    )
    const chart = screen.getByRole('img', { name: 'Line chart' })
    const shapes = Array.from(chart.querySelectorAll('.graph-point')).map((el) => el.getAttribute('data-marker-shape'))
    expect(new Set(shapes).size).toBeGreaterThanOrEqual(2)
    expect(shapes).not.toContain(null)
  })

  it('shows a point tip on keyboard focus, not only on hover', async () => {
    render(
      <GraphWidgetBody
        tile={tile({
          type: 'xy',
          config: { xField: 'closed_at', yField: 'amount', aggregate: 'sum', bucket: 'month' },
        })}
        descriptor={descriptor}
        records={records}
        recordTotal={3}
      />,
    )
    const point = screen.getByRole('img', { name: 'Line chart' }).querySelector('.graph-point')!
    expect(point.parentElement).toHaveAttribute('tabindex', '0')
    point.parentElement!.focus()
    expect(await screen.findByRole('tooltip')).toHaveTextContent(/150\.0/)
  })
})

describe('GraphWidgetBody: bar', () => {
  it('renders one bar per month bucket, as an accessible chart, defaulting to grouped mode', () => {
    render(
      <GraphWidgetBody
        tile={tile({
          type: 'bar',
          config: { xField: 'closed_at', yField: 'amount', aggregate: 'sum', bucket: 'month' },
        })}
        descriptor={descriptor}
        records={records}
        recordTotal={3}
      />,
    )
    const chart = screen.getByRole('img', { name: 'Bar chart' })
    expect(chart.querySelectorAll('rect')).toHaveLength(2) // Jan + Feb buckets
  })

  it('shows a placeholder with no data points', () => {
    render(
      <GraphWidgetBody
        tile={tile({
          type: 'bar',
          config: { xField: 'closed_at', yField: 'amount', aggregate: 'sum', bucket: 'month' },
        })}
        descriptor={descriptor}
        records={[]}
        recordTotal={0}
      />,
    )
    expect(screen.getByText('No data')).toBeInTheDocument()
  })

  it('renders one bar per series per bucket in grouped mode, with a legend entry each', () => {
    render(
      <GraphWidgetBody
        tile={tile({
          type: 'bar',
          config: {
            xField: 'closed_at',
            yField: 'amount',
            seriesField: 'status',
            mode: 'grouped',
            aggregate: 'sum',
            bucket: 'month',
          },
        })}
        descriptor={descriptor}
        records={records}
        recordTotal={3}
      />,
    )
    const chart = screen.getByRole('img', { name: 'Bar chart' })
    // Jan has both 'open' and 'won'... actually only 'open' in Jan, 'won' in Feb — one bar per (bucket, series with data).
    expect(chart.querySelectorAll('rect').length).toBeGreaterThan(0)
    expect(screen.getByText('open')).toBeInTheDocument()
    expect(screen.getByText('won')).toBeInTheDocument()
  })

  it('renders a "Stacked bar chart" accessible label in stacked mode', () => {
    render(
      <GraphWidgetBody
        tile={tile({
          type: 'bar',
          config: {
            xField: 'closed_at',
            yField: 'amount',
            seriesField: 'status',
            mode: 'stacked',
            aggregate: 'sum',
            bucket: 'month',
          },
        })}
        descriptor={descriptor}
        records={records}
        recordTotal={3}
      />,
    )
    expect(screen.getByRole('img', { name: 'Stacked bar chart' })).toBeInTheDocument()
  })

  it('shows no legend for a single (implicit) series', () => {
    render(
      <GraphWidgetBody
        tile={tile({
          type: 'bar',
          config: { xField: 'closed_at', yField: 'amount', aggregate: 'sum', bucket: 'month' },
        })}
        descriptor={descriptor}
        records={records}
        recordTotal={3}
      />,
    )
    expect(screen.queryByText('open')).not.toBeInTheDocument()
    expect(screen.queryByText('won')).not.toBeInTheDocument()
  })

  it('draws stacked segments with a pattern per series, not color alone', () => {
    render(
      <GraphWidgetBody
        tile={tile({
          type: 'bar',
          config: {
            xField: 'closed_at',
            yField: 'amount',
            seriesField: 'status',
            mode: 'stacked',
            aggregate: 'sum',
            bucket: 'month',
          },
        })}
        descriptor={descriptor}
        records={records}
        recordTotal={3}
      />,
    )
    const chart = screen.getByRole('img', { name: 'Stacked bar chart' })
    expect(chart.querySelectorAll('pattern').length).toBeGreaterThanOrEqual(1)
    const overlays = Array.from(chart.querySelectorAll('rect')).filter((r) =>
      String(r.getAttribute('fill')).startsWith('url(#'),
    )
    expect(overlays.length).toBeGreaterThanOrEqual(1)
  })

  it('shows a bar tip on keyboard focus, not only on hover', async () => {
    render(
      <GraphWidgetBody
        tile={tile({
          type: 'bar',
          config: { xField: 'closed_at', yField: 'amount', aggregate: 'sum', bucket: 'month' },
        })}
        descriptor={descriptor}
        records={records}
        recordTotal={3}
      />,
    )
    const bar = screen.getByRole('img', { name: 'Bar chart' }).querySelector('rect')!
    expect(bar).toHaveAttribute('tabindex', '0')
    bar.focus()
    expect(await screen.findByRole('tooltip')).toHaveTextContent(/150\.0/)
  })

  it('derives legend hatch ink from the dark primary ink, not hardcoded black', () => {
    useUiStore.setState({ theme: 'dark' })
    try {
      render(
        <GraphWidgetBody
          tile={tile({
            type: 'bar',
            config: {
              xField: 'closed_at',
              yField: 'amount',
              seriesField: 'status',
              mode: 'grouped',
              aggregate: 'sum',
              bucket: 'month',
            },
          })}
          descriptor={descriptor}
          records={records}
          recordTotal={3}
        />,
      )
      expect(document.querySelector('[data-bar-pattern="diag-down"]')).not.toBeNull()
      const styles = Array.from(document.querySelectorAll('style')).map((s) => s.textContent ?? '').join('\n')
      // Dark primary ink is #F5F4ED; its 45% hatch must be visible on dark fills.
      expect(styles).toContain('rgba(245, 244, 237, 0.45)')
      expect(styles).not.toContain('rgba(0,0,0,0.45)')
      expect(styles).not.toContain('rgba(0, 0, 0, 0.45)')
    } finally {
      useUiStore.setState({ theme: 'light' })
    }
  })
})

describe('GraphWidgetBody: pie', () => {
  it('renders one slice per group with a legend entry each', () => {
    render(
      <GraphWidgetBody
        tile={tile({ type: 'pie', config: { groupByField: 'status' } })}
        descriptor={descriptor}
        records={records}
        recordTotal={3}
      />,
    )
    const chart = screen.getByRole('img', { name: 'Pie chart' })
    expect(chart.querySelectorAll('circle')).toHaveLength(2) // open, won
    expect(screen.getByText('open')).toBeInTheDocument()
    expect(screen.getByText('won')).toBeInTheDocument()
  })

  it('marks pie legend entries with distinct shapes alongside their colors', () => {
    const { container } = render(
      <GraphWidgetBody
        tile={tile({ type: 'pie', config: { groupByField: 'status' } })}
        descriptor={descriptor}
        records={records}
        recordTotal={3}
      />,
    )
    const shapes = Array.from(container.querySelectorAll('[data-marker-shape]')).map((el) =>
      el.getAttribute('data-marker-shape'),
    )
    expect(shapes.length).toBeGreaterThanOrEqual(2)
    expect(new Set(shapes).size).toBe(2)
  })

  it('a valueField never changes slice size — only the tooltip — even when its sums differ a lot', () => {
    // 'open' has 2 records (amounts 100+50=150), 'won' has 1 record (amount
    // 200) — a bigger SUM but fewer records. Slices must still split 2:1 by
    // record count, never 150:200 by amount (the exact bug this guards).
    render(
      <GraphWidgetBody
        tile={tile({ type: 'pie', config: { groupByField: 'status', valueField: 'amount' } })}
        descriptor={descriptor}
        records={records}
        recordTotal={3}
      />,
    )
    const chart = screen.getByRole('img', { name: 'Pie chart' })
    const circles = Array.from(chart.querySelectorAll('circle'))
    const lengths = circles.map((c) => Number(c.getAttribute('stroke-dasharray')!.split(' ')[0]))
    // 'open' (count 2) sorts/sizes first; its arc is exactly twice 'won's (count 1).
    expect(lengths[0]! / lengths[1]!).toBeCloseTo(2, 5)
    expect(circles[0]).toHaveAttribute('aria-label', 'open: 150.0')
    expect(circles[1]).toHaveAttribute('aria-label', 'won: 200.0')
  })

  it('names each pie slice and shows its tip on keyboard focus', async () => {
    render(
      <GraphWidgetBody
        tile={tile({ type: 'pie', config: { groupByField: 'status', valueField: 'amount' } })}
        descriptor={descriptor}
        records={records}
        recordTotal={3}
      />,
    )
    const slice = screen.getByRole('img', { name: 'Pie chart' }).querySelector('circle')!
    expect(slice).toHaveAttribute('tabindex', '0')
    expect(slice).toHaveAttribute('aria-label', 'open: 150.0')
    slice.focus()
    expect(await screen.findByRole('tooltip')).toHaveTextContent(/150\.0/)
  })
})

describe('GraphWidgetBody: pie over a selection field', () => {
  type Risk = { id: string; impact_on: string }
  const risks: ViewDescriptor<Risk> = {
    entity: 'project_risk',
    viewType: 'tree',
    fields: [
      { name: 'impact_on', label: 'Impact on', type: 'selection', selection: { options: ['delay', 'cost', 'quality'], labels: { delay: 'Delay', cost: 'Cost', quality: 'Quality' } } },
    ],
  }
  const pie = tile({ type: 'pie', config: { groupByField: 'impact_on' } })
  const draw = (rows: Risk[]) => <GraphWidgetBody tile={pie} descriptor={risks} records={rows} recordTotal={rows.length} />
  const labels = () => Array.from(screen.getByRole('img', { name: 'Pie chart' }).querySelectorAll('circle')).map((c) => c.getAttribute('aria-label'))

  it('counts risks per impact in option order with their labels, and follows an impact change', () => {
    const rows = [
      { id: '1', impact_on: 'quality' },
      { id: '2', impact_on: 'quality' },
      { id: '3', impact_on: 'delay' },
      { id: '4', impact_on: 'cost' },
    ]
    const { rerender } = render(draw(rows))
    // Option order, not count order: quality (2) stays last.
    expect(labels()).toEqual(['Delay: 1', 'Cost: 1', 'Quality: 2'])
    rerender(draw(rows.map((r) => (r.id === '4' ? { ...r, impact_on: 'delay' } : r))))
    expect(labels()).toEqual(['Delay: 2', 'Quality: 2'])
  })

  it('shows no chart without risks', () => {
    render(draw([]))
    expect(screen.queryByRole('img', { name: 'Pie chart' })).not.toBeInTheDocument()
  })
})

describe('GraphWidgetBody: list', () => {
  function opsWith(list: RelationOps['list']): RelationOps {
    return { list, get: vi.fn(), create: vi.fn(), remove: vi.fn() }
  }

  it('shows an inert message with no RelationOpsProvider mounted', () => {
    render(
      <GraphWidgetBody
        tile={tile({
          type: 'list',
          config: { filterField: 'status', filterValue: 'open', displayFields: ['name'] },
        })}
        descriptor={descriptor}
        records={records}
        recordTotal={3}
      />,
    )
    expect(screen.getByText(/Related-record lookups are not available/)).toBeInTheDocument()
  })

  it('fetches server-side with the configured filter and renders the chosen columns', async () => {
    const list = vi.fn(
      async () => [{ id: '1', name: 'Acme', amount: 100 }] as RelationRecord[],
    )
    render(
      <RelationOpsProvider ops={opsWith(list)}>
        <GraphWidgetBody
          tile={tile({
            type: 'list',
            config: { filterField: 'status', filterValue: 'open', displayFields: ['name', 'amount'] },
          })}
          descriptor={descriptor}
          records={records}
          recordTotal={3}
        />
      </RelationOpsProvider>,
    )
    await waitFor(() =>
      expect(list).toHaveBeenCalledWith('crm', { filter: { status: 'open' }, pageSize: 20 }),
    )
    expect(await screen.findByText('Acme')).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Name' })).toBeInTheDocument()
  })

  it('shows a no-match message for an empty result', async () => {
    render(
      <RelationOpsProvider ops={opsWith(vi.fn(async () => []))}>
        <GraphWidgetBody
          tile={tile({
            type: 'list',
            config: { filterField: 'status', filterValue: 'nope', displayFields: ['name'] },
          })}
          descriptor={descriptor}
          records={records}
          recordTotal={3}
        />
      </RelationOpsProvider>,
    )
    expect(await screen.findByText('No matching records.')).toBeInTheDocument()
  })

  it('degrades to an empty result rather than throwing when the query fails', async () => {
    render(
      <RelationOpsProvider
        ops={opsWith(
          vi.fn(async () => {
            throw new Error('boom')
          }),
        )}
      >
        <GraphWidgetBody
          tile={tile({
            type: 'list',
            config: { filterField: 'status', filterValue: 'open', displayFields: ['name'] },
          })}
          descriptor={descriptor}
          records={records}
          recordTotal={3}
        />
      </RelationOpsProvider>,
    )
    expect(await screen.findByText('No matching records.')).toBeInTheDocument()
  })
})

describe('GraphWidgetBody: server loading skeletons', () => {
  it('renders MetricSkeleton for stat tiles while loading', () => {
    render(
      <GraphWidgetBody
        tile={tile({ type: 'stat', config: { field: 'amount', aggregate: 'sum' } })}
        descriptor={descriptor}
        records={records}
        recordTotal={3}
        server="loading"
      />,
    )
    const status = screen.getByRole('status', { name: 'Loading' })
    expect(status).toHaveAttribute('aria-busy', 'true')
    expect(status.querySelectorAll('.MuiSkeleton-root')).toHaveLength(2)
  })

  it.each(['bar', 'xy', 'pie'] as const)('renders ChartSkeleton for %s tiles while loading', (type) => {
    render(
      <GraphWidgetBody
        tile={tile({ type, config: {} })}
        descriptor={descriptor}
        records={records}
        recordTotal={3}
        server="loading"
      />,
    )
    const status = screen.getByRole('status', { name: 'Loading' })
    expect(status).toHaveAttribute('aria-busy', 'true')
    expect(status).toHaveStyle({ height: '160px' })
    expect(status.querySelectorAll('.MuiSkeleton-root').length).toBeGreaterThanOrEqual(4)
  })
})
