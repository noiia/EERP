import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// Evaluate the worker with a bare fake `self` (no addEventListener) to reach its router.
const src = readFileSync(resolve(__dirname, '../../public/pos-sw.js'), 'utf8')
const self: { location: { search: string }; __route?: (u: string, m: string, h?: Headers) => string } = {
  location: { search: '?v=1.2.3' },
}
new Function('self', src)(self)
const route = self.__route!

describe('pos service worker routing', () => {
  it('never caches the till API', () => expect(route('https://h/api/pos/tickets', 'cors')).toBe('bypass'))
  it('serves static chunks cache-first', () => expect(route('https://h/_next/static/a.js', 'no-cors')).toBe('cache-first'))
  it('serves versioned pictures cache-first', () => expect(route('https://h/api/pictures/x?v=1', 'no-cors')).toBe('cache-first'))
  it('serves pictures stale-while-revalidate', () => expect(route('https://h/api/pictures/x', 'no-cors')).toBe('swr'))
  it('serves till navigations network-first, ignoring the query', () => {
    expect(route('https://h/app/pos/till?market=a', 'navigate')).toBe('network-first')
    expect(route('https://h/app/pos/till?_rsc=1', 'navigate')).toBe('bypass')
    expect(route('https://h/app/pos/till', 'navigate', new Headers({ RSC: '1' }))).toBe('bypass')
    expect(route('https://h/app/other', 'navigate')).toBe('bypass')
  })
})
