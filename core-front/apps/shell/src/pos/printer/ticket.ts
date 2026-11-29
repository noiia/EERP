import { ticketRef, type WireTicket } from '../chain'
import type { Bootstrap, ZReport } from '../types'
import { EscPos } from './escpos'
import { logoBits, logoDataUrl, type Logo } from './logo'

export interface TicketPrint {
  company: { name: string; address: string; siret: string; vat: string }
  market: string
  header?: string
  footer?: string
  logo?: Logo | null
  currency: string
  ticket: WireTicket
  reprint?: number
  version: string
}

const W = 48

/** The receipt of `ticket` as the market prints it. */
export const receiptOf = (boot: Bootstrap, ticket: WireTicket, version: string, reprint?: number): TicketPrint => ({
  company: boot.company, market: boot.market.name, header: boot.market.header, footer: boot.market.footer,
  logo: boot.logo ?? null, currency: boot.currency, ticket, version, ...(reprint ? { reprint } : {}),
})
const METHODS: Record<string, string> = { cash: 'Espèces', card: 'Carte', check: 'Chèque' }

export function money(cents: number, currency: string): string {
  return new Intl.NumberFormat('fr-FR', { style: 'currency', currency }).format(cents / 100)
    .replace(/[\u202f\u00a0]/g, ' ').replace('\u2212', '-')
}
const pct = (bp: number) => `${String(bp / 100).replace('.', ',')} %`
const p2 = (n: number) => String(n).padStart(2, '0')
export function dateTime(iso: string): string {
  const d = new Date(iso)
  return `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()} ${p2(d.getHours())}:${p2(d.getMinutes())}`
}

const ascii = (s: string) => s.replace(/œ/g, 'oe').replace(/Œ/g, 'OE') // not in CP858; substitute before measuring

function wrap(s: string, width: number): string[] {
  s = ascii(s)
  const out: string[] = []
  let cur = ''
  for (const word of s.split(/\s+/).filter(Boolean)) {
    let w = word
    while (w.length > width) { // a word wider than the paper is cut
      if (cur) { out.push(cur); cur = '' }
      out.push(w.slice(0, width)); w = w.slice(width)
    }
    if (cur && cur.length + 1 + w.length > width) { out.push(cur); cur = '' }
    cur = cur ? `${cur} ${w}` : w
  }
  if (cur) out.push(cur)
  return out
}
const row = (l: string, r: string, width = W) => ascii(l).slice(0, Math.max(0, width - r.length - 1)).padEnd(width - r.length) + r
const center = (s: string) => wrap(s, W).map((l) => ' '.repeat(Math.floor((W - l.length) / 2)) + l)
const rule = '-'.repeat(W)

export function ticketText(p: TicketPrint): string[] {
  const { ticket: t, company: c, currency: cur } = p
  const m = (n: number) => money(n, cur)
  const ref = ticketRef(t.device_code, t.number)
  const out = [...center(c.name), ...center(c.address), ...center(`SIRET ${c.siret}`), ...center(`TVA ${c.vat}`), ...center(p.market), ...(p.header ? center(p.header) : []), rule,
    t.kind === 'cancel' ? `ANNULATION de ${t.cancels_ref ?? ''}` : 'TICKET DE CAISSE']
  if (p.reprint) out.push(`DUPLICATA n°${p.reprint}`)
  out.push(`Ticket ${ref}`, row(dateTime(t.issued_at), `Caisse ${t.device_code}`), rule)
  for (const l of t.lines) {
    out.push(...wrap(l.name, W))
    out.push(row(`  ${l.quantity} x ${m(l.unit_ttc)} (${pct(l.rate_bp)})`, m(l.total_ttc)))
  }
  out.push(rule)
  const byRate = new Map<number, { ttc: number; tax: number }>()
  for (const l of t.lines) {
    const g = byRate.get(l.rate_bp) ?? { ttc: 0, tax: 0 }
    g.ttc += l.total_ttc; g.tax += l.tax; byRate.set(l.rate_bp, g)
  }
  const cols = (a: string, b: string, c2: string, d: string) => {
    const amts = b.padStart(13) + c2.padStart(13) + d.padStart(13)
    return a.slice(0, Math.max(0, W - amts.length)).padEnd(Math.max(0, W - amts.length)) + amts // the label gives way, never an amount
  }
  out.push(cols('Taux', 'HT', 'TVA', 'TTC'))
  for (const [bp, g] of [...byRate].sort((a, b) => a[0] - b[0])) out.push(cols(pct(bp), m(g.ttc - g.tax), m(g.tax), m(g.ttc)))
  out.push(rule, row('TOTAL TTC', m(t.total_ttc)))
  for (const pay of t.payments) out.push(row(METHODS[pay.method] ?? pay.method, m(pay.amount)))
  if (t.change > 0) out.push(row('Rendu', m(t.change)))
  out.push(rule)
  if (p.footer) out.push(...center(p.footer))
  out.push(...center(`EERP ${p.version}`), ...center(`Empreinte ${t.hash.slice(0, 8)}`))
  return out
}

export function zReportText(r: ZReport, currency: string): string[] {
  const m = (n: number) => money(n, currency)
  const out = ['Z - CLÔTURE DE SESSION', `Caisse ${r.device_code}`, `Ouverture ${dateTime(r.opened_at)}`, `Clôture   ${dateTime(r.closed_at)}`, rule,
    row('Tickets', String(r.tickets)), row('Annulations', String(r.cancels)), row('Total TTC', m(r.total_ttc)), rule, 'TVA par taux']
  for (const g of r.by_rate) out.push(row(`${pct(g.rate_bp)}  TVA ${m(g.tax)}`, m(g.ttc)))
  out.push(rule, 'Règlements')
  for (const g of r.by_method) out.push(row(METHODS[g.method] ?? g.method, m(g.amount)))
  out.push(rule, row('Espèces attendues', m(r.expected_cash)), row('Espèces comptées', m(r.closing_count)), row('Écart', m(r.difference)), rule,
    row('Grand total cumulé', m(r.grand_total)))
  return out
}

export const ticketEscPos = (p: TicketPrint): Uint8Array => linesEscPos(ticketText(p), p.logo)
export const printHtml = (p: TicketPrint): void => printLinesHtml(ticketText(p), p.logo)

export function linesEscPos(lines: string[], logo?: Logo | null): Uint8Array {
  const e = new EscPos().init().codepage858()
  if (logo) e.align('center').raster(logo.width, logo.height, logoBits(logo)).line().align('left')
  for (const l of lines) e.line(l)
  return e.line().line().line().cut().bytes()
}

export function printLinesHtml(lines: string[], logo?: Logo | null): void {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
  const f = document.createElement('iframe')
  f.style.cssText = 'position:fixed;width:0;height:0;border:0'
  // 9.5px monospace is ~5.7px a glyph: 48 columns fit the 76 mm printable width
  f.srcdoc = `<!doctype html><meta charset="utf-8"><style>@page{size:80mm auto;margin:0}body{margin:2mm;width:76mm}pre{font:9.5px/1.2 monospace;white-space:pre;margin:0}</style>${logo ? `<img src="${logoDataUrl(logo)}" alt="" style="display:block;margin:0 auto 2mm;max-width:76mm;image-rendering:pixelated">` : ''}<pre>${esc(lines.join('\n'))}</pre>`
  f.onload = () => {
    const w = f.contentWindow!
    w.addEventListener('afterprint', () => f.remove())
    w.focus()
    w.print()
  }
  document.body.appendChild(f)
}
