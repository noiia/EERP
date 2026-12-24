import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import type { CacheStats as Stats } from '@/lib/cache-stats'

const getCacheStats = vi.fn()
vi.mock('@/lib/cache-stats', () => ({ getCacheStats: () => getCacheStats() }))

import CacheStats from './CacheStats'

const rules = { window_seconds: 60, min_reads: 2, min_latency_ms: 50, hot_reads: 20, hot_ttl_seconds: 300 }

beforeEach(() => {
  getCacheStats.mockReset()
})

describe('CacheStats', () => {
  it('says the cache is off without Redis', async () => {
    getCacheStats.mockResolvedValue({ enabled: false, rules, tables: [] } satisfies Stats)
    render(<CacheStats />)
    expect(await screen.findByText('The read cache is off (no redis_url).')).toBeInTheDocument()
  })

  it('lists each table with its counters and shows the rules', async () => {
    getCacheStats.mockResolvedValue({
      enabled: true,
      rules,
      tables: [{ table: 'product', lookups: 30, hits: 20, stored: 6, skipped: 4 }],
    } satisfies Stats)
    render(<CacheStats />)
    const row = (await screen.findByText('product')).closest('tr')!
    expect(within(row).getAllByRole('cell').map((c) => c.textContent)).toEqual(['product', '30', '20', '6', '4'])
    expect(screen.getByText(/min_reads 2 · min_latency_ms 50 · hot_reads 20 · hot_ttl_seconds 300/)).toBeInTheDocument()
  })

  it('shows an error when the statistics cannot be read', async () => {
    getCacheStats.mockResolvedValue(null)
    render(<CacheStats />)
    expect(await screen.findByText('Could not load the read cache statistics.')).toBeInTheDocument()
  })
})
