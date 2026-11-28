// Till-side twin of core/modules/pos/chain.go. The server rejects any ticket whose
// canonical bytes differ, so keep this in step with the Go file and its vectors.

export interface WireLine { product_id: string; variant_id: string | null; name: string; quantity: number; unit_ttc: number; total_ttc: number; tax: number; rate_bp: number }
export interface WirePayment { method: 'cash' | 'card' | 'check'; amount: number; card_payment_id: string | null }
export interface WireTicket { device_code: string; number: number; session_id: string; market_id: string; kind: 'sale' | 'cancel'; cancels_ref: string | null; issued_at: string; lines: WireLine[]; payments: WirePayment[]; total_ttc: number; total_tax: number; change: number; grand_total: number; prev_hash: string; hash: string; signature: string }
export interface WireEvent { device_code: string; seq: number; kind: string; at: string; payload: string; prev_hash: string; hash: string; signature: string }

type Item = string | number | null | Item[]

// Needs String.prototype.toWellFormed: Chrome/Edge 111+.
// Go's JSON decode turns lone surrogates into U+FFFD and its encoder always escapes
// U+2028/U+2029; JSON.stringify does neither on its own.
const wf = (s: string | null | undefined): string | null => (s == null ? null : (s as string & { toWellFormed(): string }).toWellFormed()) // lib is below es2024
const encode = (v: Item[]): string =>
  JSON.stringify(v).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029')

export function canonicalTicket(t: WireTicket): string {
  const lines = t.lines.map((l) => [wf(l.product_id), wf(l.variant_id), wf(l.name), l.quantity, l.unit_ttc, l.total_ttc, l.tax, l.rate_bp])
  const pays = t.payments.map((p) => [wf(p.method), p.amount, wf(p.card_payment_id)])
  return encode([1, wf(t.device_code), t.number, wf(t.session_id), wf(t.market_id), wf(t.kind), wf(t.cancels_ref), wf(t.issued_at),
    lines, pays, t.total_ttc, t.total_tax, t.change, t.grand_total, wf(t.prev_hash)])
}

export function canonicalEvent(e: WireEvent): string {
  return encode([1, wf(e.device_code), e.seq, wf(e.kind), wf(e.at), wf(e.payload), wf(e.prev_hash)])
}

const hex = (b: ArrayBuffer | Uint8Array): string =>
  Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('')
const b64 = (b: ArrayBuffer): string => btoa(String.fromCharCode(...new Uint8Array(b)))
const sha256 = (s: string) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))

/** hex(sha256(canonical || prev)) */
export async function chainHash(canonical: string, prev: string): Promise<string> {
  return hex(await sha256(canonical + prev))
}

/** First prev hash of a device's ticket and event chains. */
export async function genesis(deviceId: string): Promise<string> {
  return hex(await sha256('eerp-pos-genesis:' + deviceId))
}

export async function generateDeviceKey(): Promise<{ key: CryptoKeyPair; publicKeyB64: string }> {
  const key = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])
  return { key, publicKeyB64: b64(await crypto.subtle.exportKey('spki', key.publicKey)) }
}

/** Signs the 32 hash bytes (WebCrypto digests them again, as the server expects); raw r||s, base64. */
export async function signHash(priv: CryptoKey, hashHex: string): Promise<string> {
  const bytes = Uint8Array.from(hashHex.match(/../g)!, (h) => parseInt(h, 16))
  return b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, priv, bytes))
}

export function ticketRef(code: string, n: number): string {
  return `${code}-${String(n).padStart(6, '0')}`
}
