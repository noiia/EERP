import { pbkdf2Sync } from 'node:crypto'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Lock, LOCKOUT_MS, verifyPassword } from './Lock'

// Same derivation as core/modules/pos/password.go: PBKDF2-SHA256, 32 bytes, base64 salt/hash.
const salt = Buffer.from('0123456789abcdef')
const secret = { salt: salt.toString('base64'), iterations: 1000, hash: pbkdf2Sync('hunter2', salt, 1000, 32, 'sha256').toString('base64') }

describe('verifyPassword', () => {
  it('matches the Go derivation', async () => {
    expect(await verifyPassword('hunter2', secret)).toBe(true)
    expect(await verifyPassword('hunter3', secret)).toBe(false)
    expect(await verifyPassword('hunter2', { ...secret, hash: 'AAAA' })).toBe(false)
  })
})

describe('Lock', () => {
  const onUnlock = vi.fn()
  const onFailed = vi.fn()
  beforeEach(() => {
    sessionStorage.clear()
    onUnlock.mockReset()
    onFailed.mockReset()
  })
  afterEach(() => vi.useRealTimers())

  const input = () => screen.getByLabelText('Password') as HTMLInputElement
  async function attempt(pw: string) {
    fireEvent.change(input(), { target: { value: pw } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Unlock' }))
    })
    // PBKDF2 runs off the main thread: under load it outlasts act's flush. setImmediate isn't faked.
    for (let i = 0; i < 200 && input().value !== ''; i++) await act(() => new Promise<void>((r) => setImmediate(r)))
  }

  it('unlocks on the right password', async () => {
    render(<Lock marketId="m1" secret={secret} onUnlock={onUnlock} onFailed={onFailed} />)
    await attempt('hunter2')
    await waitFor(() => expect(onUnlock).toHaveBeenCalledOnce())
    expect(onFailed).not.toHaveBeenCalled()
  })

  it('shows an error on a wrong password', async () => {
    render(<Lock marketId="m1" secret={secret} onUnlock={onUnlock} onFailed={onFailed} />)
    await attempt('nope')
    expect(await screen.findByText('Wrong password.')).toBeTruthy()
    expect(onFailed).toHaveBeenCalledOnce()
    expect(onUnlock).not.toHaveBeenCalled()
  })

  it('locks input for 30 s after the 5th failure', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    render(<Lock marketId="m1" secret={secret} onUnlock={onUnlock} onFailed={onFailed} />)
    for (let i = 0; i < 5; i++) await attempt('nope')
    expect(onFailed).toHaveBeenCalledTimes(5)
    expect(input().disabled).toBe(true)
    expect(screen.getByText('Too many attempts. Try again in 30 seconds.')).toBeTruthy()
    await act(async () => {
      vi.advanceTimersByTime(LOCKOUT_MS)
    })
    expect(input().disabled).toBe(false)
  })

  it('stays locked after a reload until the time has passed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const first = render(<Lock marketId="m1" secret={secret} onUnlock={onUnlock} onFailed={onFailed} />)
    for (let i = 0; i < 5; i++) await attempt('nope')
    first.unmount()
    render(<Lock marketId="m1" secret={secret} onUnlock={onUnlock} onFailed={onFailed} />)
    expect(input().disabled).toBe(true)
    await act(async () => {
      vi.advanceTimersByTime(LOCKOUT_MS)
    })
    expect(input().disabled).toBe(false)
  })

  it('keeps the failure count across a reload', async () => {
    const first = render(<Lock marketId="m1" secret={secret} onUnlock={onUnlock} onFailed={onFailed} />)
    for (let i = 0; i < 4; i++) await attempt('nope')
    first.unmount()
    render(<Lock marketId="m1" secret={secret} onUnlock={onUnlock} onFailed={onFailed} />)
    await attempt('nope')
    expect(input().disabled).toBe(true)
  })
})
