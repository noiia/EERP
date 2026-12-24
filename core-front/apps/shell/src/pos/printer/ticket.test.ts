import { describe, expect, it, vi } from 'vitest'
import type { WireTicket } from '../chain'
import { printHtml, ticketEscPos, ticketText, zReportText, type TicketPrint } from './ticket'
import { connectPrinter, reconnectPrinter } from './transports'

const t: WireTicket = { device_code: 'T01', number: 123, session_id: 's', market_id: 'm', kind: 'sale', cancels_ref: null, issued_at: '2026-03-05T10:07:00', lines: [
  { product_id: 'p', variant_id: null, name: 'Fromage de chèvre fermier affiné au piment d’Espelette en tranche', quantity: 2, unit_ttc: 1200, total_ttc: 2400, tax: 400, rate_bp: 2000 },
  { product_id: 'q', variant_id: null, name: 'Pain', quantity: 1, unit_ttc: 110, total_ttc: 110, tax: 6, rate_bp: 550 }],
  payments: [{ method: 'cash', amount: 3000, card_payment_id: null }], total_ttc: 2510, total_tax: 406, change: 490, grand_total: 2510, prev_hash: 'x', hash: 'abcdef0123456789', signature: '' }
const p: TicketPrint = { company: { name: 'Ferme Dupont', address: '1 rue des Prés 31000 Toulouse', siret: '12345678900012', vat: 'FR12345678901' }, market: 'Marché Saint-Cyprien', footer: 'Merci !', currency: 'EUR', ticket: t, version: '1.2.3' }

describe('ticketText', () => {
  const lines = ticketText({ ...p, reprint: 2 })
  const all = lines.join('\n')
  it('has the mandatory content', () => {
    for (const s of ['Ferme Dupont', '12345678900012', 'FR12345678901', 'Marché Saint-Cyprien', 'T01-000123', '05/03/2026 10:07', 'DUPLICATA n°2', 'EERP 1.2.3', 'abcdef01', 'Merci !', 'Espèces', 'Rendu', '20 %', '5,5 %', '25,10 €', '1 200']) expect(all).toContain(s.replace('1 200', '12,00'))
    expect(all).not.toContain('abcdef012')
  })
  it('computes the VAT breakdown', () => expect(all).toMatch(/20 %\s+20,00 €\s+4,00 €\s+24,00 €/))
  it('keeps every line within 48 characters and wraps long names', () => {
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(48)
    expect(lines.filter((l) => /fromage|piment|tranche/i.test(l)).length).toBeGreaterThan(1)
  })
  it('titles cancels and omits optional parts', () => {
    const c = ticketText({ ...p, footer: undefined, ticket: { ...t, kind: 'cancel', cancels_ref: 'T01-000100', change: 0 } }).join('\n')
    expect(c).toContain('ANNULATION de T01-000100')
    expect(c).not.toContain('DUPLICATA'); expect(c).not.toContain('Rendu')
  })
  it('cuts a word wider than the paper', () => {
    const l = ticketText({ ...p, ticket: { ...t, lines: [{ ...t.lines[0], name: 'x'.repeat(60) }] } })
    expect(Math.max(...l.map((x) => x.length))).toBeLessThanOrEqual(48)
  })
})

describe('outputs', () => {
  it('ESC/POS ends with a cut', () => expect(Array.from(ticketEscPos(p).slice(-3))).toEqual([0x1d, 0x56, 0])
  )
  it('Z report', () => {
    const z = zReportText({ session_id: 's', device_code: 'T01', opened_at: '2026-03-05T08:00:00', closed_at: '2026-03-05T18:00:00', tickets: 4, total_ttc: 5000, by_rate: [{ rate_bp: 2000, ttc: 5000, tax: 833 }], by_method: [{ method: 'card', amount: 5000 }], cancels: 1, expected_cash: 10000, closing_count: 9900, difference: -100, grand_total: 7000 }, 'EUR').join('\n')
    for (const s of ['Z - CLÔTURE', 'Carte', '50,00 €', '-1,00 €', '20 %', 'Tickets']) expect(z).toContain(s)
  })
  it('printHtml prints once loaded and cleans up after printing', () => {
    const print = vi.fn(); let after: () => void = () => {}
    const spy = vi.spyOn(HTMLIFrameElement.prototype, 'contentWindow', 'get').mockReturnValue({ focus() {}, print, addEventListener: (_: string, f: () => void) => { after = f } } as unknown as Window)
    printHtml(p)
    const f = document.querySelector('iframe')!
    expect(f.srcdoc).toContain('white-space:pre')
    f.onload!(new Event('load'))
    expect(print).toHaveBeenCalled()
    after(); expect(document.querySelector('iframe')).toBeNull(); spy.mockRestore()
  })
  it('substitutes oe before wrapping and keeps rows within 48 columns', () => {
    const big = { ...t, lines: [{ ...t.lines[0], name: 'œ'.repeat(30), unit_ttc: 1234567, total_ttc: 2469134, tax: 411522 }], total_ttc: 2469134 }
    const l = ticketText({ ...p, ticket: big })
    expect(l.join('\n')).toContain('oe'.repeat(24)); expect(l.join('\n')).not.toContain('œ')
    expect(Math.max(...l.map((x) => x.length))).toBeLessThanOrEqual(48)
    expect(l.join('\n')).toContain('24 691,34 €')
  })
  it('lays out a cancel ticket with negative lines and VAT', () => {
    const c = ticketText({ ...p, ticket: { ...t, kind: 'cancel', cancels_ref: 'T01-000100', change: 0,
      lines: [{ ...t.lines[0], quantity: -1, unit_ttc: 1200, total_ttc: -1200, tax: -200 }], payments: [{ method: 'card', amount: -1200, card_payment_id: null }], total_ttc: -1200, total_tax: -200 } })
    const s = c.join('\n')
    expect(s).toContain('ANNULATION de T01-000100'); expect(s).toMatch(/20 %\s+-10,00 €\s+-2,00 €\s+-12,00 €/)
    expect(s).toMatch(/TOTAL TTC\s+-12,00 €/); expect(s).toMatch(/Carte\s+-12,00 €/)
    expect(Math.max(...c.map((x) => x.length))).toBeLessThanOrEqual(48)
  })
})

const setNav = (o: Record<string, unknown>) => { for (const k of ['usb', 'serial', 'bluetooth']) delete (navigator as any)[k]; Object.assign(navigator, o) } // eslint-disable-line @typescript-eslint/no-explicit-any
describe('transports', () => {
  it('rejects a missing API', async () => {
    setNav({})
    await expect(connectPrinter('usb')).rejects.toThrow('This browser cannot reach a usb printer')
    await expect(reconnectPrinter({ kind: 'serial' })).rejects.toThrow('serial printer')
    await expect(connectPrinter('bluetooth')).rejects.toThrow('bluetooth printer')
  })
  const usbDev = () => ({ vendorId: 1, productId: 2, configuration: { interfaces: [{ interfaceNumber: 0, alternates: [{ endpoints: [{ direction: 'in', type: 'bulk' }] }] }, { interfaceNumber: 1, alternates: [{ endpoints: [{ direction: 'out', type: 'bulk', endpointNumber: 3 }] }] }] },
    open: vi.fn(), selectConfiguration: vi.fn(), claimInterface: vi.fn(), transferOut: vi.fn().mockResolvedValue({ status: 'ok' }) })
  it('USB: claims the interface with a bulk OUT endpoint and writes', async () => {
    const d = usbDev()
    setNav({ usb: { requestDevice: vi.fn().mockResolvedValue(d), getDevices: vi.fn().mockResolvedValue([d]) } })
    const tr = await connectPrinter('usb')
    expect(d.claimInterface).toHaveBeenCalledWith(1)
    await tr.write(new Uint8Array([1]))
    expect(d.transferOut).toHaveBeenCalledWith(3, new Uint8Array([1]))
    expect(tr.saved).toEqual({ kind: 'usb', usbVendorId: 1, usbProductId: 2 })
    expect(await reconnectPrinter(tr.saved)).not.toBeNull()
    expect(await reconnectPrinter({ kind: 'usb', usbVendorId: 9 })).toBeNull()
  })
  it('USB: selects a configuration and fails without a bulk OUT endpoint', async () => {
    const d = { ...usbDev(), configuration: null as unknown, selectConfiguration: vi.fn() }
    d.selectConfiguration.mockImplementation(async () => { d.configuration = { interfaces: [] } })
    setNav({ usb: { requestDevice: vi.fn().mockResolvedValue(d) } })
    await expect(connectPrinter('usb')).rejects.toThrow('No bulk OUT')
    expect(d.selectConfiguration).toHaveBeenCalledWith(1)
  })
  it('Serial: opens at the baud rate and writes', async () => {
    const write = vi.fn(); const release = vi.fn()
    const port = { open: vi.fn(), writable: null as unknown, getInfo: () => ({ usbVendorId: 5, usbProductId: 6 }) }
    setNav({ serial: { requestPort: vi.fn().mockResolvedValue(port), getPorts: vi.fn().mockResolvedValue([port]) } })
    port.open.mockImplementation(async () => { port.writable = { getWriter: () => ({ write, releaseLock: release }) } })
    const tr = await connectPrinter('serial', 19200)
    expect(port.open).toHaveBeenCalledWith({ baudRate: 19200 })
    await tr.write(new Uint8Array([2])); expect(write).toHaveBeenCalled()
    expect(release).toHaveBeenCalled()
    expect(await reconnectPrinter({ kind: 'serial', usbVendorId: 5, usbProductId: 6 })).not.toBeNull()
    expect(await reconnectPrinter({ kind: 'serial', usbVendorId: 7 })).toBeNull()
  })
  it('Serial: two transports on one open port both print', async () => {
    const write = vi.fn(); let locked = false
    const port = { open: vi.fn(), writable: null as unknown, getInfo: () => ({}) }
    port.open.mockImplementation(async () => { port.writable = { getWriter: () => { if (locked) throw new Error('locked'); locked = true; return { write, releaseLock: () => { locked = false } } } } })
    setNav({ serial: { requestPort: vi.fn().mockResolvedValue(port), getPorts: vi.fn().mockResolvedValue([port]) } })
    const a = await connectPrinter('serial'); const b = (await reconnectPrinter({ kind: 'serial' }))!
    await a.write(new Uint8Array([1])); await b.write(new Uint8Array([2]))
    expect(port.open).toHaveBeenCalledTimes(1); expect(write).toHaveBeenCalledTimes(2)
  })
  it('USB: prefers the printer class and rejects a failed transfer', async () => {
    const d = usbDev()
    d.configuration.interfaces = [{ interfaceNumber: 5, alternates: [{ interfaceClass: 255, endpoints: [{ direction: 'out', type: 'bulk', endpointNumber: 1 }] }] },
      { interfaceNumber: 6, alternates: [{ interfaceClass: 7, endpoints: [{ direction: 'out', type: 'bulk', endpointNumber: 2 }] }] }] as never
    d.transferOut.mockResolvedValue({ status: 'stall' })
    setNav({ usb: { requestDevice: vi.fn().mockResolvedValue(d) } })
    const tr = await connectPrinter('usb')
    expect(d.claimInterface).toHaveBeenCalledWith(6)
    await expect(tr.write(new Uint8Array([1]))).rejects.toThrow('stall')
  })
  it('Bluetooth: reconnects a dropped GATT link before writing', async () => {
    const wv = vi.fn()
    const gatt = { connected: false, connect: vi.fn(async () => { gatt.connected = true; return gatt }), getPrimaryServices: async () => [{ getCharacteristics: async () => [{ properties: { writeWithoutResponse: true }, writeValueWithoutResponse: wv }] }] }
    setNav({ bluetooth: { requestDevice: vi.fn().mockResolvedValue({ id: 'b', gatt }) } })
    const tr = await connectPrinter('bluetooth')
    gatt.connected = false
    await tr.write(new Uint8Array(1))
    expect(gatt.connect).toHaveBeenCalledTimes(2); expect(wv).toHaveBeenCalled()
  })
  it('Bluetooth: one reconnect attempt, then the write fails', async () => {
    const gatt = { connected: true, connect: vi.fn(async () => gatt), getPrimaryServices: async () => [{ getCharacteristics: async () => [{ properties: { write: true }, writeValue: vi.fn() }] }] }
    setNav({ bluetooth: { requestDevice: vi.fn().mockResolvedValue({ id: 'b', gatt }) } })
    const tr = await connectPrinter('bluetooth')
    gatt.connected = false
    await expect(tr.write(new Uint8Array(1))).rejects.toThrow('disconnected')
    expect(gatt.connect).toHaveBeenCalledTimes(1)
  })
  it('serializes writes and survives a failed one', async () => {
    let active = 0, max = 0
    const d = { ...usbDev(), transferOut: vi.fn(async () => { max = Math.max(max, ++active); await new Promise((r) => setTimeout(r, 5)); active--; return { status: d.transferOut.mock.calls.length === 1 ? 'stall' : 'ok' } }) }
    setNav({ usb: { requestDevice: vi.fn().mockResolvedValue(d) } })
    const tr = await connectPrinter('usb')
    const r = await Promise.allSettled([tr.write(new Uint8Array(1)), tr.write(new Uint8Array(1)), tr.write(new Uint8Array(1))])
    expect(r.map((x) => x.status)).toEqual(['rejected', 'fulfilled', 'fulfilled']); expect(max).toBe(1)
  })
  const btDev = (props: Record<string, boolean>, w: unknown) => {
    const gatt = { connected: true, connect: async () => gatt, getPrimaryServices: async () => [{ getCharacteristics: async () => [{ properties: { read: true } }, { properties: props, ...(w as object) }] }] }
    return { id: 'bt1', gatt }
  }
  it('Bluetooth: writes in chunks of at most 180 bytes', async () => {
    const writeValueWithoutResponse = vi.fn()
    const d = btDev({ writeWithoutResponse: true }, { writeValueWithoutResponse })
    const rd = vi.fn().mockResolvedValue(d)
    setNav({ bluetooth: { requestDevice: rd, getDevices: vi.fn().mockResolvedValue([d]) } })
    const tr = await connectPrinter('bluetooth')
    expect(rd.mock.calls[0][0].optionalServices).toContain('e7810a71-73ae-499d-8c15-faa9aef0c3f2')
    await tr.write(new Uint8Array(400))
    expect(writeValueWithoutResponse.mock.calls.map((c) => c[0].length)).toEqual([180, 180, 40])
    expect(await reconnectPrinter({ kind: 'bluetooth', bluetoothId: 'bt1' })).not.toBeNull()
    expect(await reconnectPrinter({ kind: 'bluetooth', bluetoothId: 'zz' })).toBeNull()
  })
  it('Bluetooth: falls back to writeValue; fails without a writable characteristic', async () => {
    const writeValue = vi.fn()
    setNav({ bluetooth: { requestDevice: vi.fn().mockResolvedValue(btDev({ write: true }, { writeValue })) } })
    await (await connectPrinter('bluetooth')).write(new Uint8Array(1)); expect(writeValue).toHaveBeenCalled()
    setNav({ bluetooth: { requestDevice: vi.fn().mockResolvedValue(btDev({}, {})) } })
    await expect(connectPrinter('bluetooth')).rejects.toThrow('No writable')
    setNav({ bluetooth: {} })
    expect(await reconnectPrinter({ kind: 'bluetooth', bluetoothId: 'x' })).toBeNull()
  })
})
