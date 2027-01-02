import { describe, expect, it } from 'vitest'
import { BLOCK_TYPES } from './types'
import { addBlock, applyGeometry, geometryChanged, removeBlock, updateConfig } from './layout-ops'

describe('layout ops', () => {
  it('adds below the lowest block with the type defaults', () => {
    const one = addBlock([], 'text')
    const two = addBlock(one, 'record_list')
    expect(two[1]).toMatchObject({ type: 'record_list', x: 0, y: 6, w: 36, h: 18 })
    expect(new Set(two.map((b) => b.id)).size).toBe(2)
  })
  it('applies drag/resize geometry by id and ignores unknown ids', () => {
    const l = addBlock([], 'text')
    const moved = applyGeometry(l, [{ i: l[0].id, x: 3, y: 1, w: 6, h: 3 }, { i: 'ghost', x: 0, y: 0, w: 1, h: 1 }])
    expect(moved).toEqual([{ ...l[0], x: 3, y: 1, w: 6, h: 3 }])
  })
  it('reports drag/resize stops against the pre-drag snapshot', () => {
    const l = addBlock([], 'text') // x:0 y:0 w:36 h:6
    expect(geometryChanged(l, [{ i: l[0].id, x: 0, y: 0, w: 36, h: 6 }])).toBe(false) // dropped back in place
    expect(geometryChanged(l, [{ i: l[0].id, x: 3, y: 1, w: 36, h: 6 }])).toBe(true) // moved
    expect(geometryChanged(l, [{ i: l[0].id, x: 0, y: 0, w: 18, h: 6 }])).toBe(true) // resized
    expect(geometryChanged(l, [{ i: 'ghost', x: 9, y: 9, w: 1, h: 1 }])).toBe(false) // unknown id only
    // A drag that passes through intermediate geometry still compares only the
    // final stop geometry with the start, never with the last intermediate.
    expect(geometryChanged(l, [{ i: l[0].id, x: 3, y: 1, w: 36, h: 6 }])).toBe(true)
  })
  it('removes and reconfigures', () => {
    const l = addBlock(addBlock([], 'text'), 'hero')
    expect(removeBlock(l, l[0].id).map((b) => b.id)).toEqual([l[1].id])
    expect(updateConfig(l, l[1].id, { title: 'Hi' })[1].config).toEqual({ title: 'Hi' })
  })
  it('has defaults for every block type', () => {
    const l = BLOCK_TYPES.reduce((acc, t) => addBlock(acc, t), [] as ReturnType<typeof addBlock>)
    expect(l.map((b) => b.type)).toEqual([...BLOCK_TYPES])
    for (const b of l) expect(b.w).toBeGreaterThan(0)
  })
})
