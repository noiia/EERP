'use server'
import { apiRequest } from '@eerp/core-front/server'

// Server Action for Settings → Developer → Read cache (Go: GET /api/v1/cache/stats,
// docs/adr/ADR-022-optional-redis-query-cache.md § Promotion rules).

export interface CacheRules {
  window_seconds: number
  min_reads: number
  min_latency_ms: number
  hot_reads: number
  hot_ttl_seconds: number
}

export interface CacheTableStats {
  table: string
  lookups: number
  hits: number
  stored: number
  skipped: number
}

export interface CacheStats {
  enabled: boolean
  rules: CacheRules
  tables: CacheTableStats[]
}

/** The read cache's rules and per-table counters; null when they can't be read
 * (no cache:stats:read, backend down). */
export async function getCacheStats(): Promise<CacheStats | null> {
  try {
    return await apiRequest<CacheStats>('GET', '/cache/stats')
  } catch {
    return null
  }
}
