'use server'
import { ApiError, apiRequest } from '@eerp/core-front/server'

// Server Actions for the workspace's code-cron run limits (Go: GET|PUT
// /api/v1/settings/cron, internal/cron/limits.go; ADR-046).

export interface CronLimits {
  memory_mb: number
  timeout_seconds: number
  max_api_calls: number
}

export async function getCronLimits(): Promise<CronLimits | null> {
  try {
    return await apiRequest<CronLimits>('GET', '/settings/cron')
  } catch {
    return null
  }
}

export async function saveCronLimits(l: CronLimits): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    await apiRequest('PUT', '/settings/cron', l)
    return { ok: true }
  } catch (e) {
    return { ok: false, message: e instanceof ApiError ? e.message : '' }
  }
}
