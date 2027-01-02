import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { isDiagramSender, useDiagramBridge } from './bridge'

afterEach(() => {
  document.body.innerHTML = ''
})
describe('Office diagram message boundary', () => {
  it('requires the plugin frame to belong to the current editor and origin', () => {
    const editor = document.createElement('iframe')
    const other = document.createElement('iframe')
    document.body.append(editor, other)
    const plugin = editor.contentDocument!.createElement('iframe')
    editor.contentDocument!.body.append(plugin)
    // jsdom does not navigate nested frames; supply the URL read by the guard.
    const sender = {
      frameElement: plugin,
      location: { pathname: '/euro-office/sdkjs-plugins/erp-diagrams/index.html' },
    }
    const event = { origin: window.location.origin, source: sender } as unknown as MessageEvent
    expect(isDiagramSender(event, editor)).toBe(true)
    expect(isDiagramSender(event, other)).toBe(false)
    expect(
      isDiagramSender({ ...event, origin: 'https://foreign.example' } as MessageEvent, editor),
    ).toBe(false)
    expect(isDiagramSender({ ...event, source: window } as MessageEvent, editor)).toBe(false)
    expect(isDiagramSender(event, null)).toBe(false)
    sender.location.pathname = '/app/another-page'
    expect(isDiagramSender(event, editor)).toBe(false)
  })

  it('forwards an insert payload verbatim and ignores a second open request', async () => {
    const host = document.createElement('div')
    const editor = document.createElement('iframe')
    host.append(editor)
    document.body.append(host)
    const plugin = editor.contentDocument!.createElement('iframe')
    editor.contentDocument!.body.append(plugin)
    const sender = {
      frameElement: plugin,
      location: { pathname: '/sdkjs-plugins/erp-diagrams/index.html' },
      postMessage: vi.fn(),
    }
    const hostRef = { current: host }
    const { result } = renderHook(() => useDiagramBridge(hostRef, true, 'session-1'))
    const send = (data: Record<string, unknown>) => {
      const event = new Event('message') as MessageEvent
      Object.defineProperty(event, 'origin', { value: window.location.origin })
      Object.defineProperty(event, 'source', { value: sender })
      Object.defineProperty(event, 'data', { value: data })
      act(() => window.dispatchEvent(event))
    }
    const requestId = '11111111-2222-4333-8444-555555555555'
    const initial = JSON.stringify({ version: 1, title: '  Planning  ' })
    send({
      channel: 'eerp-office-diagrams-v1',
      type: 'open',
      requestId,
      data: initial,
      editing: true,
    })
    expect(result.current.request).toMatchObject({ id: requestId, initial, editing: true })
    expect(sender.postMessage).toHaveBeenCalledWith(
      { channel: 'eerp-office-diagrams-v1', type: 'ready', requestId },
      window.location.origin,
    )
    // A duplicate open while one is pending must not replace the selection.
    send({
      channel: 'eerp-office-diagrams-v1',
      type: 'open',
      requestId: '22222222-3333-4444-8555-666666666666',
      data: 'other',
      editing: false,
    })
    expect(result.current.request?.id).toBe(requestId)
    const payload = { image: 'data:image/png;base64,AA', width: 100, height: 50, data: initial }
    const inserted = act(() => result.current.insert(payload))
    expect(sender.postMessage).toHaveBeenCalledWith(
      { channel: 'eerp-office-diagrams-v1', type: 'insert', requestId, ...payload },
      window.location.origin,
    )
    send({ channel: 'eerp-office-diagrams-v1', type: 'inserted', requestId })
    await inserted
    expect(result.current.request).toBeNull()
  })

  it('cancels a pending request when the picker is closed', async () => {
    const host = document.createElement('div')
    const editor = document.createElement('iframe')
    host.append(editor)
    document.body.append(host)
    const plugin = editor.contentDocument!.createElement('iframe')
    editor.contentDocument!.body.append(plugin)
    const sender = {
      frameElement: plugin,
      location: { pathname: '/sdkjs-plugins/erp-diagrams/index.html' },
      postMessage: vi.fn(),
    }
    const hostRef = { current: host }
    const { result } = renderHook(() => useDiagramBridge(hostRef, true, 'session-1'))
    const requestId = '11111111-2222-4333-8444-555555555555'
    const event = new Event('message') as MessageEvent
    Object.defineProperty(event, 'origin', { value: window.location.origin })
    Object.defineProperty(event, 'source', { value: sender })
    Object.defineProperty(event, 'data', {
      value: {
        channel: 'eerp-office-diagrams-v1',
        type: 'open',
        requestId,
        data: 'x',
        editing: false,
      },
    })
    act(() => window.dispatchEvent(event))
    expect(result.current.request?.id).toBe(requestId)
    act(() => result.current.close())
    expect(result.current.request).toBeNull()
    expect(sender.postMessage).toHaveBeenCalledWith(
      { channel: 'eerp-office-diagrams-v1', type: 'cancel', requestId },
      window.location.origin,
    )
  })
})
