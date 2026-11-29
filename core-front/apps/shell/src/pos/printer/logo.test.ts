import { describe, expect, it } from 'vitest'
import { EscPos } from './escpos'
import { logoBits, toMono } from './logo'
import { linesEscPos } from './ticket'

const px = (...p: [number, number, number, number][]) => Uint8ClampedArray.from(p.flat())

describe('logo', () => {
  it('prints dark opaque pixels and leaves light or transparent ones blank', () => {
    // 9 px wide: two bytes per row, the 9th pixel in the second byte's high bit.
    const row = px([0, 0, 0, 255], [255, 255, 255, 255], [0, 0, 0, 0], [40, 40, 40, 255], [200, 200, 200, 255], [0, 0, 0, 255], [0, 0, 0, 255], [0, 0, 0, 255], [10, 10, 10, 255])
    expect(Array.from(toMono(row, 9, 1))).toEqual([0b10010111, 0b10000000])
  })

  it('encodes a raster and puts it before the lines', () => {
    const bits = Uint8Array.from([0xff, 0x00])
    expect(Array.from(new EscPos().raster(9, 1, bits).bytes())).toEqual([0x1d, 0x76, 0x30, 0, 2, 0, 1, 0, 0xff, 0x00])
    const logo = { key: 'k', width: 8, height: 1, bits: btoa('ÿ') }
    expect(Array.from(logoBits(logo))).toEqual([0xff])
    const out = Array.from(linesEscPos(['x'], logo))
    const at = out.findIndex((b, i) => b === 0x1d && out[i + 1] === 0x76)
    expect(at).toBeGreaterThan(0)
    expect(out.indexOf('x'.charCodeAt(0), at)).toBeGreaterThan(at)
    expect(Array.from(linesEscPos(['x'])).some((b, i, a) => b === 0x1d && a[i + 1] === 0x76)).toBe(false)
  })
})
