import { describe, expect, it } from 'vitest'
import { EscPos } from './escpos'

const hx = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ')
describe('EscPos', () => {
  it('encodes control sequences', () => {
    expect(hx(new EscPos().init().bytes())).toBe('1b 40')
    expect(hx(new EscPos().cut().bytes())).toBe('1d 56 00')
    expect(hx(new EscPos().bold(true).bold(false).bytes())).toBe('1b 45 01 1b 45 00')
    expect(hx(new EscPos().codepage858().bytes())).toBe('1b 74 13')
    expect(hx(new EscPos().align('center').align('right').bytes())).toBe('1b 61 01 1b 61 02')
    expect(hx(new EscPos().size(2, 2).bytes())).toBe('1d 21 11')
    expect(hx(new EscPos().line('a').bytes())).toBe('61 0a')
  })
  it('maps CP858 characters', () => {
    expect(hx(new EscPos().text('€').bytes())).toBe('d5')
    expect(hx(new EscPos().text('éèêëàâçôûùîï°ÀÉ').bytes())).toBe('82 8a 88 89 85 83 87 93 96 97 8c 8b f8 b7 90')
    expect(new EscPos().text('œŒ’ ').bytes()).toEqual(new EscPos().text("oeOE' ").bytes())
    expect(hx(new EscPos().text('漢').bytes())).toBe('3f')
  })
})
