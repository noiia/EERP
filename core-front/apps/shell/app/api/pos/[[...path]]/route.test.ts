// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

const proxyPos = vi.fn()
vi.mock('@eerp/core-front/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@eerp/core-front/server')>()),
  proxyPos: (...args: unknown[]) => proxyPos(...args),
}))

import { DELETE, GET, POST, PUT } from './route'

const ctx = (...path: string[]) => ({ params: Promise.resolve({ path }) })

describe('/api/pos (no path)', () => {
  it('forwards the bare collection, with params.path undefined or empty', async () => {
    proxyPos.mockResolvedValue(new Response('{"data":[]}'))
    await GET(new Request('http://x/api/pos'), { params: Promise.resolve({}) })
    expect(proxyPos).toHaveBeenLastCalledWith('GET', '', undefined)
    await GET(new Request('http://x/api/pos?a=1'), ctx())
    expect(proxyPos).toHaveBeenLastCalledWith('GET', '?a=1', undefined)
  })

  it('rejects a lone . segment', async () => {
    expect((await GET(new Request('http://x/api/pos/.'), ctx('.'))).status).toBe(400)
  })
})

describe('/api/pos/[...path]', () => {
  it('forwards method, path and query', async () => {
    proxyPos.mockResolvedValue(new Response('{"data":[]}', { headers: { 'content-type': 'application/json' } }))
    const res = await GET(new Request('http://x/api/pos/t1/files?folder=f1'), ctx('t1', 'files'))
    expect(proxyPos).toHaveBeenCalledWith('GET', '/t1/files?folder=f1', undefined)
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    await expect(res.json()).resolves.toEqual({ data: [] })
  })

  it('forwards a JSON body and a multipart body', async () => {
    proxyPos.mockResolvedValue(new Response(null, { status: 204 }))
    await POST(
      new Request('http://x/api/pos/direct', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"user_id":"u"}' }),
      ctx('direct'),
    )
    expect(proxyPos).toHaveBeenLastCalledWith('POST', '/direct', { user_id: 'u' })
    const form = new FormData()
    form.append('body', 'hi')
    await POST(new Request('http://x/api/pos/channels/c/messages', { method: 'POST', body: form }), ctx('channels', 'c', 'messages'))
    const sent = proxyPos.mock.calls.at(-1)![2] as FormData
    expect(sent.get('body')).toBe('hi')
  })

  it('forwards a PUT JSON body like any other verb', async () => {
    proxyPos.mockResolvedValue(new Response('{"updated":2}', { headers: { 'content-type': 'application/json' } }))
    const res = await PUT(
      new Request('http://x/api/pos/products/visibility', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"hidden":true,"all":true}' }),
      ctx('products', 'visibility'),
    )
    expect(proxyPos).toHaveBeenCalledWith('PUT', '/products/visibility', { hidden: true, all: true })
    expect(res.status).toBe(200)
  })

  it('rejects .. segments and re-encodes others', async () => {
    proxyPos.mockClear()
    expect((await DELETE(new Request('http://x/api/pos/a'), ctx('a', '..'))).status).toBe(400)
    expect(proxyPos).not.toHaveBeenCalled()
    proxyPos.mockResolvedValue(new Response(null, { status: 204 }))
    await DELETE(new Request('http://x/api/pos/a', { method: 'DELETE' }), ctx('a b'))
    expect(proxyPos).toHaveBeenCalledWith('DELETE', '/a%20b', undefined)
  })

  it('passes content-disposition and status through', async () => {
    proxyPos.mockResolvedValue(
      new Response('bytes', { status: 200, headers: { 'content-disposition': 'attachment; filename="a.pdf"', 'content-type': 'application/pdf', etag: '"v1"' } }),
    )
    const res = await GET(new Request('http://x/api/pos/files/f/download'), ctx('files', 'f', 'download'))
    expect(res.headers.get('Content-Disposition')).toBe('attachment; filename="a.pdf"')
    expect(res.headers.get('Content-Type')).toBe('application/pdf')
    expect(res.headers.get('ETag')).toBe('"v1"')
    proxyPos.mockResolvedValue(new Response('{"error":{"message":"no"}}', { status: 404 }))
    expect((await GET(new Request('http://x/api/pos/zz'), ctx('zz'))).status).toBe(404)
  })
})
