import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { ZonesConfig } from '../api/view-fields'
import { RelationOpsProvider, type RelationOps } from './relation-ops'
import { ZONE_PALETTE, ZONE_TEXT } from './zone-palette'
import { toZones, useZones, zoneBand, zoneDay, zoneLanes, zoneLegendItems, zoneTitleColors, type Zone } from './zones'

const cfg: ZonesConfig = { entity: 'project_zone', scopeField: 'project_id', startField: 'date_start', endField: 'date_end', labelField: 'name', colorField: 'color', kindField: 'kind' }
const zone = (id: string, start: [number, number], end: [number, number], extra: Partial<Zone> = {}): Zone => ({
  id,
  name: id,
  start: new Date(2027, start[0], start[1]),
  end: new Date(2027, end[0], end[1]),
  hex: ZONE_PALETTE.sky,
  kind: 'info',
  ...extra,
})

describe('zones', () => {
  it('reads days from dates and timestamps, never shifted by the time zone', () => {
    expect(zoneDay('2027-02-08')).toEqual(new Date(2027, 1, 8))
    expect(zoneDay('2027-02-08T23:30:00-05:00')).toEqual(new Date(2027, 1, 8))
    expect(zoneDay(null)).toBeNull()
  })

  it('turns rows into zones sorted by start, dropping incomplete or reversed ones', () => {
    const zones = toZones(
      [
        { id: 'b', name: 'B', date_start: '2027-05-10', date_end: '2027-05-31', color: 'rose', kind: 'phase' },
        { id: 'a', name: 'A', date_start: '2027-02-08', date_end: '2027-03-08', color: '#FFE0B2', kind: 'nope' },
        { id: 'x', name: 'X', date_start: '2027-02-08', date_end: null },
        { id: 'r', name: 'R', date_start: '2027-02-08', date_end: '2027-02-01' },
      ],
      cfg,
    )
    expect(zones.map((z) => [z.id, z.hex, z.kind])).toEqual([
      ['a', '#ffe0b2', 'info'],
      ['b', ZONE_PALETTE.rose, 'phase'],
    ])
  })

  it('stacks the titles of overlapping zones on separate lanes', () => {
    expect(zoneLanes([zone('a', [1, 1], [1, 10]), zone('b', [1, 5], [1, 20]), zone('c', [1, 11], [1, 12]), zone('d', [2, 1], [2, 2])])).toEqual([0, 1, 0, 0])
  })

  it('keeps zone titles in ZONE_TEXT on the solid pastel in both modes, bands translucent', () => {
    // zoneTitleColors takes no mode: the AA pair is identical in light and dark.
    expect(zoneTitleColors(ZONE_PALETTE.sky)).toEqual({ bgcolor: ZONE_PALETTE.sky, color: ZONE_TEXT })
    expect(zoneBand(zone('a', [1, 1], [1, 2]), false).backgroundColor).toBe('rgba(195, 222, 250, 0.4)')
    expect(zoneBand(zone('a', [1, 1], [1, 2]), true).backgroundColor).toBe('rgba(195, 222, 250, 0.22)')
  })

  it('hatches an unavailability, so it never relies on color alone', () => {
    expect(zoneBand(zone('a', [1, 1], [1, 2]), false).backgroundImage).toBeUndefined()
    expect(zoneBand(zone('a', [1, 1], [1, 2], { kind: 'unavailability' }), true).backgroundImage).toMatch(/repeating-linear-gradient/)
  })

  it('lists a zone once in the legend, whatever its number of ranges', () => {
    const items = zoneLegendItems([zone('a', [1, 1], [1, 2], { name: 'School', kind: 'unavailability' }), zone('b', [4, 10], [4, 31], { name: 'School' })], (s) => s, false)
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ key: 'zone:School', label: 'School', reason: 'Zone: Unavailability', mark: { shape: 'box', outline: ZONE_PALETTE.sky } })
    expect(items[0].mark.pattern).toMatch(/repeating-linear-gradient/)
  })

  it('reads the pinned scope once, and nothing when unpinned or refused', async () => {
    const listPage = vi.fn(async () => ({ records: [{ id: 'a', name: 'A', date_start: '2027-02-08', date_end: '2027-03-08', color: 'mint' }], total: 1 }))
    const ops = { list: vi.fn(), get: vi.fn(), create: vi.fn(), remove: vi.fn(), listPage } as unknown as RelationOps
    const wrapper = ({ children }: { children: ReactNode }) => <RelationOpsProvider ops={ops}>{children}</RelationOpsProvider>
    const { result } = renderHook(() => useZones(cfg, 'p1'), { wrapper })
    await waitFor(() => expect(result.current.zones).toHaveLength(1))
    expect(listPage).toHaveBeenCalledWith('project_zone', expect.objectContaining({ filter: { project_id: 'p1' }, order: 'date_start' }))
    const unpinned = renderHook(() => useZones(cfg, null), { wrapper })
    expect(unpinned.result.current.zones).toEqual([])
    listPage.mockRejectedValueOnce(new Error('403'))
    const refused = renderHook(() => useZones(cfg, 'p2'), { wrapper })
    await waitFor(() => expect(listPage).toHaveBeenCalledTimes(2))
    expect(refused.result.current.zones).toEqual([])
  })
})
