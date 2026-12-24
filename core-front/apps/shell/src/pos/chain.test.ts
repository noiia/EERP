// @vitest-environment node
import { describe, expect, it } from 'vitest'
import vectors from '../../../../../core/modules/pos/testdata/chain_vectors.json'
import { canonicalEvent, canonicalTicket, chainHash, generateDeviceKey, genesis, signHash, ticketRef, type WireEvent, type WireTicket } from './chain'

describe('chain vectors (Go parity)', () => {
  it.each(vectors.tickets.map((v, i) => [i, v] as const))('ticket %i', async (_i, v) => {
    const c = canonicalTicket(v.ticket as WireTicket)
    expect(c).toBe(v.canonical)
    expect(await chainHash(c, v.prev)).toBe(v.hash)
  })
  it.each(vectors.events.map((v, i) => [i, v] as const))('event %i', async (_i, v) => {
    const c = canonicalEvent(v.event as WireEvent)
    expect(c).toBe(v.canonical)
    expect(await chainHash(c, v.prev)).toBe(v.hash)
  })
  it('lone surrogates become U+FFFD like Go', () => {
    const t = structuredClone(vectors.tickets[0].ticket) as WireTicket
    t.lines[0].name = 'a\ud800b'
    expect(canonicalTicket(t)).toContain('a�b')
  })
  it('genesis matches Go', async () => {
    expect(await genesis('00000000-0000-0000-0000-000000000001')).toBe(
      '409097d6b309d34bb0eaab5c28edf0a1765d904aac0a89c17a4e1b6adc094454')
  })
})

describe('signatures', () => {
  const b64ToBytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
  const hexBytes = (h: string) => Uint8Array.from(h.match(/../g)!, (x) => parseInt(x, 16))
  it('verifies the WebCrypto vector', async () => {
    const s = vectors.signatures[0]
    const pub = await crypto.subtle.importKey('spki', b64ToBytes(s.public_key), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
    expect(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, b64ToBytes(s.signature), hexBytes(s.hash))).toBe(true)
  })
  it('sign round trip with a non-extractable key', async () => {
    const { key, publicKeyB64 } = await generateDeviceKey()
    expect(key.privateKey.extractable).toBe(false)
    const hash = await chainHash('x', 'y')
    const sig = await signHash(key.privateKey, hash)
    expect(b64ToBytes(sig)).toHaveLength(64)
    const pub = await crypto.subtle.importKey('spki', b64ToBytes(publicKeyB64), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
    expect(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, b64ToBytes(sig), hexBytes(hash))).toBe(true)
  })
})

it('ticketRef pads to 6', () => {
  expect(ticketRef('T01', 123)).toBe('T01-000123')
})
