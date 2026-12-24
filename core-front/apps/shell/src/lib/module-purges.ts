'use server'
import { revalidateTag } from 'next/cache'
import { apiRequest } from '@eerp/core-front/server'

// Server Actions for module data purges (Go: /api/v1/module_purges,
// internal/module/purge.go): the App Store's Delete data button and
// Settings → Developer's pending list.

export interface ModulePurge {
  id: string
  module_name: string
  tables: string[]
  purge_at: string
  requested_at: string
  requested_by_email?: string
  status: 'pending' | 'done' | 'failed' | 'rolled_back'
  error: string
  rows: number
  size_bytes: number
}

// Go names the request time created_at.
type Wire = Omit<ModulePurge, 'requested_at' | 'tables'> & { created_at: string; tables?: string[] | null }

const fromWire = ({ created_at, tables, ...p }: Wire): ModulePurge => ({
  ...p,
  tables: tables ?? [],
  requested_at: created_at,
})

// The module record carries purge/active state, so its cache goes stale too.
const refreshModules = () => revalidateTag('modules', 'max')

export async function schedulePurge(module: string): Promise<ModulePurge> {
  const p = await apiRequest<Wire>('POST', '/module_purges', { module })
  refreshModules()
  return fromWire(p)
}

export async function rollbackPurge(id: string): Promise<ModulePurge> {
  const p = await apiRequest<Wire>('DELETE', `/module_purges/${id}`)
  refreshModules()
  return fromWire(p)
}

export async function listPurges(): Promise<ModulePurge[]> {
  const { data } = await apiRequest<{ data: Wire[] }>('GET', '/module_purges')
  return data.map(fromWire)
}

export async function getPurgeDelay(): Promise<number> {
  const s = await apiRequest<{ delay_days: number }>('GET', '/module_purges/settings')
  return s.delay_days
}

export async function setPurgeDelay(days: number): Promise<number> {
  const s = await apiRequest<{ delay_days: number }>('PUT', '/module_purges/settings', { delay_days: days })
  return s.delay_days
}
