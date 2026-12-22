// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

const stream = vi.hoisted(() => ({ fn: (async () => new Response()) as (id: string, download: boolean) => Promise<Response> }))
vi.mock('@eerp/core-front/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@eerp/core-front/server')>()),
  streamReportOutput: (id: string, download: boolean) => stream.fn(id, download),
}))

import { ApiError } from '@eerp/core-front/server'
import { GET } from './route'

const ctx = { params: Promise.resolve({ id: 'o1' }) }

describe('GET /api/reports/outputs/:id', () => {
  it('relays the PDF with its disposition, inline or as a download', async () => {
    const calls: [string, boolean][] = []
    stream.fn = async (id, download) => {
      calls.push([id, download])
      return new Response('%PDF', {
        headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': download ? 'attachment' : 'inline' },
      })
    }
    const inline = await GET(new Request('http://x/api/reports/outputs/o1'), ctx)
    expect(await inline.text()).toBe('%PDF')
    expect(inline.headers.get('content-disposition')).toBe('inline')
    expect(inline.headers.get('cache-control')).toBe('private, no-store')
    const saved = await GET(new Request('http://x/api/reports/outputs/o1?download=1'), ctx)
    expect(saved.headers.get('content-disposition')).toBe('attachment')
    expect(calls).toEqual([['o1', false], ['o1', true]])
  })

  it("passes Go's refusal through", async () => {
    stream.fn = async () => {
      throw new ApiError({ status: 403, code: 'FORBIDDEN', message: 'Insufficient permissions.' })
    }
    const res = await GET(new Request('http://x/api/reports/outputs/o1'), ctx)
    expect(res.status).toBe(403)
  })
})
