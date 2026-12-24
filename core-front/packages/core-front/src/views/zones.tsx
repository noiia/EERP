'use client'

// Project zones (ADR-050): named date ranges of the pinned scope, read once per pinned id and drawn as
// pastel bands behind the Gantt (timeline and roadmap) and as regions around the PERT boxes they overlap.

import { alpha } from '@mui/material/styles'
import { useEffect, useState } from 'react'
import type { ZonesConfig } from '../api/view-fields'
import type { LegendItem } from './legend/legend'
import { useRelationOps } from './relation-ops'
import { useUiStore } from './ui-store'
import { ZONE_TEXT, zoneHex } from './zone-palette'

export type ZoneKind = 'info' | 'phase' | 'unavailability'

/** One zone row: its first and last day (local midnight, the last one included). */
export interface Zone {
  id: string
  name: string
  start: Date
  end: Date
  hex: string
  kind: ZoneKind
}

const KINDS: ZoneKind[] = ['info', 'phase', 'unavailability']
const KIND_LABEL: Record<ZoneKind, string> = { info: 'Information', phase: 'Phase', unavailability: 'Unavailability' }

/** The date prefix of a value, as a local day: a zone's range is days, whatever the time zone. */
export function zoneDay(raw: unknown): Date | null {
  const m = typeof raw === 'string' ? /^(\d{4})-(\d{2})-(\d{2})/.exec(raw) : null
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null
}

/** Zone rows from records; rows without both days, or ending before they start, are left out. */
export function toZones(records: Record<string, unknown>[], cfg: ZonesConfig): Zone[] {
  const out: Zone[] = []
  for (const r of records) {
    const start = zoneDay(r[cfg.startField])
    const end = zoneDay(r[cfg.endField])
    if (!start || !end || end < start) continue
    const kind = cfg.kindField && KINDS.includes(r[cfg.kindField] as ZoneKind) ? (r[cfg.kindField] as ZoneKind) : 'info'
    out.push({ id: String(r.id), name: String(r[cfg.labelField] ?? ''), start, end, hex: zoneHex(r[cfg.colorField]), kind })
  }
  return out.sort((a, b) => a.start.getTime() - b.start.getTime() || a.end.getTime() - b.end.getTime())
}

/**
 * The pinned scope's zones (`pin` = the scope id, null = not pinned: none), and whether the user hid them.
 * Decoration like the milestones: a refused read draws no zone.
 */
export function useZones(cfg: ZonesConfig | undefined, pin: string | null): { zones: Zone[]; hidden: boolean } {
  const relationOps = useRelationOps()
  const hidden = useUiStore((s) => s.zonesHidden)
  const key = cfg && pin && relationOps?.listPage ? JSON.stringify(cfg) : null
  const [zones, setZones] = useState<Zone[]>([])
  useEffect(() => {
    if (key == null || !pin || !relationOps?.listPage) {
      setZones([])
      return
    }
    const c = JSON.parse(key) as ZonesConfig
    let cancelled = false
    relationOps
      .listPage(c.entity, { filter: { [c.scopeField]: pin }, order: c.startField, pageSize: 200 })
      .then((page) => {
        if (!cancelled) setZones(toZones(page.records as Record<string, unknown>[], c))
      })
      .catch(() => {
        if (!cancelled) setZones([])
      })
    return () => {
      cancelled = true
    }
  }, [key, pin])
  return { zones, hidden }
}

/**
 * Each zone's lane: 0 unless it overlaps an earlier zone still running, so overlapping zones' titles
 * stack instead of covering each other (their bands simply blend).
 */
export function zoneLanes(zones: Zone[]): number[] {
  const laneEnds: number[] = [] // the last day each lane is busy until
  return zones.map((z) => {
    let lane = laneEnds.findIndex((end) => end < z.start.getTime())
    if (lane < 0) lane = laneEnds.length
    laneEnds[lane] = z.end.getTime()
    return lane
  })
}

/** The band's fill: the pastel, translucent; an unavailability is hatched too, so it never relies on color alone. */
export function zoneBand(z: Pick<Zone, 'hex' | 'kind'>, dark: boolean): { backgroundColor: string; backgroundImage?: string } {
  const backgroundColor = alpha(z.hex, dark ? 0.22 : 0.4)
  if (z.kind !== 'unavailability') return { backgroundColor }
  const stripe = alpha(z.hex, dark ? 0.45 : 0.85)
  return { backgroundColor, backgroundImage: `repeating-linear-gradient(135deg, ${stripe} 0 2px, transparent 2px 8px)` }
}

/** The title chip's colors: dark text on the solid pastel, readable at AA in both modes. */
export const zoneTitleColors = (hex: string) => ({ bgcolor: hex, color: ZONE_TEXT })

/** The legend's zone rows: one per name (two ranges of one zone are one entry), its kind as the reason. */
export function zoneLegendItems(zones: Zone[], t: (s: string) => string, dark: boolean): LegendItem[] {
  const seen = new Map<string, LegendItem>()
  for (const z of zones) {
    if (seen.has(z.name)) continue
    seen.set(z.name, {
      key: `zone:${z.name}`,
      label: z.name,
      reason: `${t('Zone')}: ${t(KIND_LABEL[z.kind])}`,
      mark: { shape: 'box', color: zoneBand(z, dark).backgroundColor, pattern: zoneBand(z, dark).backgroundImage, outline: z.hex },
    })
  }
  return [...seen.values()]
}
