import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Regression guard for the React #441 storm on every navigation: the gateway
// used to send `X-Forwarded-Host: $host` (port stripped) to Next, so behind
// the gateway on a non-standard port (e.g. https://localhost:8443) Next's
// Server Actions CSRF check saw `x-forwarded-host: localhost` against
// `origin: localhost:8443`, aborted every Server Action with a 500
// ("Invalid Server Actions request") and the client runtime surfaced it as
// React error #441. The forwarded host must preserve the port ($http_host)
// on every location that proxies to the Next upstream.
const nginxConf = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../infra/nginx/nginx.conf'),
  'utf8',
)

/** Each `location ... { ... }` block, brace-matched, with its header. */
function locationBlocks(conf: string): { header: string; body: string }[] {
  const blocks: { header: string; body: string }[] = []
  for (const match of conf.matchAll(/location\s+([^{]*?)\s*\{/g)) {
    let depth = 1
    let i = match.index! + match[0].length
    const start = i
    while (i < conf.length && depth > 0) {
      if (conf[i] === '{') depth += 1
      else if (conf[i] === '}') depth -= 1
      i += 1
    }
    blocks.push({ header: match[1].trim(), body: conf.slice(start, i - 1) })
  }
  return blocks
}

describe('gateway nginx.conf: forwarded host to the Next upstream', () => {
  it('never forwards a port-stripped host to Next, and the catch-all preserves the port', () => {
    const frontendLocations = locationBlocks(nginxConf).filter(({ body }) =>
      body.includes('proxy_pass $frontend_upstream;'),
    )
    expect(frontendLocations.length).toBeGreaterThan(0)
    // A port-stripped $host here is what made Next abort every Server
    // Action behind the gateway on a non-standard port.
    for (const { body } of frontendLocations) {
      expect(body).not.toContain('proxy_set_header X-Forwarded-Host $host;')
    }
    // The catch-all is where page loads and Server Action POSTs land: it
    // must forward the host exactly as the browser sent it, port included.
    const catchAll = frontendLocations.find(({ header }) => header === '/')
    expect(catchAll, 'catch-all Next location present').toBeDefined()
    expect(catchAll?.body).toContain('proxy_set_header X-Forwarded-Host $http_host;')
  })
})
