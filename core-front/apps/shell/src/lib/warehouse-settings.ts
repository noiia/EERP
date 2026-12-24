'use server'
import { apiRequest } from '@eerp/core-front/server'
import { toFailure, type SaveResult } from './save-result'

// Server Actions for the warehouse app's workspace settings (Go: GET|PUT
// /api/v1/settings/warehouse, modules/warehouse/reference.go).

export interface WarehouseSettings {
  /** Product references come from the sequence (PRD-00001), read-only. Default true. */
  auto_reference: boolean
}

export async function getWarehouseSettings(): Promise<WarehouseSettings | null> {
  try {
    return await apiRequest<WarehouseSettings>('GET', '/settings/warehouse')
  } catch {
    return null
  }
}

export async function saveWarehouseSettings(s: WarehouseSettings): Promise<SaveResult> {
  try {
    await apiRequest('PUT', '/settings/warehouse', s)
    return { ok: true }
  } catch (e) {
    return toFailure(e, '')
  }
}
