// Minimal ESC/POS encoder, CP858 (Epson code page 19) for French text and the euro sign.
const CP858: Record<string, number> = { '€': 0xd5, '°': 0xf8, '«': 0xae, '»': 0xaf, '£': 0x9c }
'Çüéâäàåçêëèïîì'.split('').forEach((c, i) => (CP858[c] = 0x80 + i))
'ÄÅÉæÆôöòûùÿÖÜ'.split('').forEach((c, i) => (CP858[c] = 0x8e + i))
const EXTRA: Record<string, string> = { œ: 'oe', Œ: 'OE', '’': "'", '‘': "'", ' ': ' ', ' ': ' ' }
Object.assign(CP858, { À: 0xb7, Â: 0xb6, È: 0xd4, Ê: 0xd2, Ë: 0xd3, Î: 0xd7, Ï: 0xd8, Ô: 0xe2, Ù: 0xeb, Û: 0xea })

export class EscPos {
  private out: number[] = []
  private raw(...b: number[]): this { this.out.push(...b); return this }
  init(): this { return this.raw(0x1b, 0x40) }
  codepage858(): this { return this.raw(0x1b, 0x74, 19) }
  align(a: 'left' | 'center' | 'right'): this { return this.raw(0x1b, 0x61, { left: 0, center: 1, right: 2 }[a]) }
  bold(on: boolean): this { return this.raw(0x1b, 0x45, on ? 1 : 0) }
  size(w: 1 | 2, h: 1 | 2): this { return this.raw(0x1d, 0x21, ((w - 1) << 4) | (h - 1)) }
  text(s: string): this {
    for (const ch of s) {
      const c = ch.codePointAt(0)!
      if (c < 0x80) this.out.push(c)
      else if (EXTRA[ch]) this.text(EXTRA[ch])
      else this.out.push(CP858[ch] ?? 0x3f)
    }
    return this
  }
  line(s = ''): this { return this.text(s).raw(0x0a) }
  /** GS v 0: a 1-bit raster, rows of ceil(width / 8) bytes, MSB first, 1 = black. */
  raster(width: number, height: number, bits: Uint8Array): this {
    const w = Math.ceil(width / 8)
    this.raw(0x1d, 0x76, 0x30, 0, w & 0xff, w >> 8, height & 0xff, height >> 8)
    for (const b of bits) this.out.push(b)
    return this
  }
  cut(): this { return this.raw(0x1d, 0x56, 0x00) }
  bytes(): Uint8Array { return Uint8Array.from(this.out) }
}
