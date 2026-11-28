'use client'
import { useEffect, useRef, useState } from 'react'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { ErrorAlert, T, useT } from '@eerp/core-front'
import type { Bootstrap } from '../types'

export const MAX_FAILURES = 5
export const LOCKOUT_MS = 30_000

const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

/** Re-derives the market password hash offline: PBKDF2-SHA256, 32 bytes (core/modules/pos/password.go). */
export async function verifyPassword(pw: string, secret: Bootstrap['secret']): Promise<boolean> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: b64(secret.salt), iterations: secret.iterations },
    key,
    256,
  )
  const got = new Uint8Array(bits)
  const want = b64(secret.hash)
  if (got.length !== want.length) return false
  let diff = 0
  for (let i = 0; i < got.length; i++) diff |= got[i]! ^ want[i]!
  return diff === 0
}

/** Store-agnostic password gate: the till supplies the secret and logs `onFailed`. */
export function Lock({ secret, onUnlock, onFailed }: { secret: Bootstrap['secret']; onUnlock: () => void; onFailed: () => void }) {
  const t = useT()
  const [pw, setPw] = useState('')
  const [wrong, setWrong] = useState(false)
  const [locked, setLocked] = useState(false)
  const failures = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  async function submit() {
    if (locked || !pw) return
    if (await verifyPassword(pw, secret)) {
      failures.current = 0
      setPw('')
      onUnlock()
      return
    }
    onFailed()
    setPw('')
    setWrong(true)
    if (++failures.current >= MAX_FAILURES) {
      failures.current = 0
      setLocked(true)
      timer.current = setTimeout(() => setLocked(false), LOCKOUT_MS)
    }
  }

  const error = locked
    ? { code: 'LOCKED', message: t('Too many attempts. Try again in 30 seconds.') }
    : wrong
      ? { code: 'WRONG_PASSWORD', message: t('Wrong password.') }
      : null

  return (
    <Box sx={{ minHeight: '100dvh', display: 'grid', placeItems: 'center', p: 2 }}>
      <Stack
        component="form"
        spacing={2}
        sx={{ width: '100%', maxWidth: 420 }}
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <Typography variant="h4" component="h1"><T text="Till locked" /></Typography>
        <TextField
          type="password"
          label={t('Password')}
          value={pw}
          disabled={locked}
          autoFocus
          autoComplete="off"
          onChange={(e) => {
            setPw(e.target.value)
            setWrong(false)
          }}
          slotProps={{ htmlInput: { inputMode: 'text', style: { fontSize: 28, height: 56, boxSizing: 'border-box' } } }}
        />
        <ErrorAlert error={error} />
        <Button type="submit" variant="contained" size="large" disabled={locked || !pw} sx={{ minHeight: 56, fontSize: 20 }}>
          <T text="Unlock" />
        </Button>
      </Stack>
    </Box>
  )
}
