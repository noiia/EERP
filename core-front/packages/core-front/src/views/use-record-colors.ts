'use client'
import { useCallback, useEffect, useState } from 'react'
import { moduleRegistry } from '../registry'
import { isHex6Color } from './color-tags'
import type { FieldDescriptor, ViewDescriptor } from './descriptor'
import { useRelationOps, type RelationRecord } from './relation-ops'
import { cachedColors, useRecordColorsStore } from './record-colors-store'
import { junctionColumns } from './relation-widgets'

// The colors of the records on screen, through a color-tags many2many field
// (ViewModeDefaults.colorTagsField): junction rows `in[<own>]=<ids>` by chunks
// of COLOR_CHUNK ids, each paged until a short page, sorted by creation (the
// stripe order), then the related records `in[id]=` by chunks. Keyed on the
// sorted id set, so moving or reordering records never refetches. The last
// colors read are kept for the session (record-colors-store.ts) and drawn at
// once on the next display while this read refreshes them.

const COLOR_CHUNK = 100

/** The many2many field `name` of the descriptor, else of the entity's form
 * descriptor (a list rarely declares a relation it can't show as a column). */
export function colorTagsFieldOf(
  descriptor: ViewDescriptor,
  name: string | undefined,
): FieldDescriptor | null {
  if (!name) return null
  const field =
    descriptor.fields.find((f) => f.name === name) ??
    moduleRegistry.formDescriptorFor(descriptor.entity)?.fields.find((f) => f.name === name)
  return field?.relation?.kind === 'many2many' && field.relation.via ? field : null
}

function chunks<V>(values: V[]): V[][] {
  const out: V[][] = []
  for (let i = 0; i < values.length; i += COLOR_CHUNK) out.push(values.slice(i, i + COLOR_CHUNK))
  return out
}

export function useRecordColors(entity: string, field: FieldDescriptor | null, ids: string[]) {
  const ops = useRelationOps()
  const [colors, setColors] = useState<Map<string, string[]>>(() => new Map())
  // Each color's group name (color → label), for the diagram legends; empty until read.
  const [groups, setGroups] = useState<Map<string, string>>(() => new Map())
  const [version, setVersion] = useState(0)
  // The id set (and reload) the colors were last settled for: an export waits until it matches.
  const [settled, setSettled] = useState<string | null>(null)
  const reload = useCallback(() => setVersion((v) => v + 1), [])

  const rel = field?.relation
  const colorField =
    typeof field?.widgetOptions?.colorField === 'string' ? field.widgetOptions.colorField : 'color'
  const cols = rel ? junctionColumns(rel, entity) : null
  const configKey =
    rel?.via && cols
      ? [rel.entity, rel.via, cols.own, cols.related, colorField, rel.labelField ?? 'name'].join('\u0000')
      : null
  const idsKey = [...ids].sort().join(',')
  const readKey = `${configKey}|${idsKey}|${version}`

  useEffect(() => {
    if (!ops || configKey == null || idsKey === '') {
      setColors(new Map())
      setGroups(new Map())
      setSettled(readKey)
      return
    }
    setColors(cachedColors(configKey, idsKey.split(',')))
    const [related, via, own, link, colorKey, labelKey] = configKey.split('\u0000')
    let cancelled = false
    const load = async () => {
      const junctions: RelationRecord[] = []
      for (const chunk of chunks(idsKey.split(','))) {
        for (let page = 1; ; page++) {
          const rows = await ops.list(via, {
            in: { [own]: chunk },
            order: 'created_at',
            page,
            pageSize: COLOR_CHUNK,
          })
          junctions.push(...rows)
          if (rows.length < COLOR_CHUNK) break
        }
      }
      const relatedIds = [
        ...new Set(junctions.map((j) => j[link]).filter((v): v is string => typeof v === 'string')),
      ]
      const byId = new Map<string, unknown>()
      const names = new Map<string, string>()
      for (const chunk of chunks(relatedIds)) {
        for (const r of await ops.list(related, { in: { id: chunk }, pageSize: COLOR_CHUNK })) {
          const c = r[colorKey]
          byId.set(r.id, c)
          if (isHex6Color(c) && !names.has(c)) names.set(c, String(r[labelKey] ?? ''))
        }
      }
      const out = new Map<string, string[]>()
      for (const j of junctions) {
        const color = byId.get(String(j[link]))
        if (!isHex6Color(color)) continue
        const key = String(j[own])
        out.set(key, [...(out.get(key) ?? []), color])
      }
      return { out, names }
    }
    void load()
      .then(({ out, names }) => {
        useRecordColorsStore.getState().put(configKey, idsKey.split(','), out)
        if (!cancelled) {
          setColors(out)
          setGroups(names)
          setSettled(readKey)
        }
      })
      // Decoration only: a refused read (no right on the junction) keeps what was cached.
      .catch(() => {
        if (!cancelled) setSettled(readKey)
      })
    return () => {
      cancelled = true
    }
  }, [ops, configKey, idsKey, version])

  /** True once the colors of exactly these ids were read (or refused, or there is nothing to read). */
  const ready = settled === readKey
  return { colors, groups, reload, ready }
}
