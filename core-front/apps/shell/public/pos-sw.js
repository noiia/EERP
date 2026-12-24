// Offline till shell. Plain JS (no build step). Registered by Till.tsx as /pos-sw.js?v=<build>,
// scope /app/pos/ (allowed by the Service-Worker-Allowed header in next.config.mjs).
// RSC / client-side navigations (RSC header or ?_rsc=) are not cached: offline they fail
// cleanly and the till's own offline logic keeps working on the already-loaded page;
// a reload falls back to the cached full HTML page.

/** Which strategy serves a request: 'network-first' | 'cache-first' | 'swr' | 'bypass'. */
function route(url, mode, headers) {
  const u = new URL(url, 'https://x.invalid')
  const p = u.pathname
  if (p.startsWith('/api/pos/')) return 'bypass'
  if (p.startsWith('/_next/static/')) return 'cache-first'
  // A versioned picture never changes: revalidating each one on every display trips the gateway's limits.
  if (p.startsWith('/api/pictures/')) return u.searchParams.has('v') ? 'cache-first' : 'swr'
  const rsc = u.searchParams.has('_rsc') || (headers && headers.get && headers.get('RSC'))
  if (mode === 'navigate' && !rsc && (p === '/app/pos/till' || p.startsWith('/app/pos/till/'))) return 'network-first'
  return 'bypass'
}

const version = new URLSearchParams(self.location ? self.location.search : '').get('v') || 'dev'
const CACHE = 'eerp-pos-v' + version
self.__route = route

// The till page renders the market from ?market=, so the key keeps the query.
const keyOf = (req) => req.url
// Only a page that names a market is cached: never the "Pick a market first" page.
const cacheable = (req) => new URL(req.url).searchParams.has('market')
// Limits: only chunks fetched online get cached; caches survive logout (fine on a dedicated till).

if (self.addEventListener) {
  self.addEventListener('install', () => self.skipWaiting())
  self.addEventListener('activate', (e) =>
    e.waitUntil(
      caches
        .keys()
        .then((ks) => Promise.all(ks.filter((k) => k.startsWith('eerp-pos-v') && k !== CACHE).map((k) => caches.delete(k))))
        .then(() => self.clients.claim()),
    ),
  )
  self.addEventListener('fetch', (e) => {
    const r = e.request
    if (r.method !== 'GET') return
    const s = route(r.url, r.mode, r.headers)
    if (s === 'bypass') return
    e.respondWith(
      caches.open(CACHE).then(async (c) => {
        const key = s === 'network-first' ? keyOf(r) : r
        if (s === 'cache-first') {
          const hit = await c.match(key)
          if (hit) return hit
        }
        const net = fetch(r).then((res) => {
          if (res.ok && (s !== 'network-first' || cacheable(r))) {
            const copy = res.clone()
            const picture = new URL(r.url).pathname.startsWith('/api/pictures/')
            // One version per picture: drop the earlier ones first.
            e.waitUntil((picture ? c.delete(key, { ignoreSearch: true }) : Promise.resolve()).then(() => c.put(key, copy)).catch(() => {}))
          }
          return res
        })
        if (s === 'swr') {
          const hit = await c.match(key)
          if (hit) { net.catch(() => {}); return hit }
          return net
        }
        if (s === 'network-first') return net.catch(async () => (await c.match(key)) || Response.error())
        return net
      }),
    )
  })
}
