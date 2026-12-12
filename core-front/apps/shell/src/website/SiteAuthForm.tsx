'use client'
import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import Button from '@mui/material/Button'
import Link from '@mui/material/Link'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { failedPasswordRules, PasswordRules, usePasswordPolicy, useT, ViewBanner } from '@eerp/core-front'
import { getPasswordPolicy } from '@/lib/password-policy-actions'
import { safeNext } from './urls'

const withNext = (page: string, next?: string) => (next && safeNext(next, '') ? `${page}?next=${encodeURIComponent(next)}` : page)

/** Website visitor login/signup, posting to the /api/site-auth BFF routes (ADR-024). */
export function SiteAuthForm({ mode, next }: { mode: 'login' | 'signup'; next?: string }) {
  const t = useT()
  const router = useRouter()
  const [form, setForm] = useState({ name: '', email: '', password: '' })
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  // The site's password rules (#114), shown live on signup.
  const policy = usePasswordPolicy(mode === 'signup' ? getPasswordPolicy : undefined)
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }))

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setError(null)
    if (mode === 'signup' && failedPasswordRules(policy, form.password).length > 0) {
      return setError(t('The password does not meet the rules below.'))
    }
    setPending(true)
    const body = mode === 'login'
      ? { email: form.email, password: form.password }
      : { email: form.email, password: form.password, name: form.name }
    const res = await fetch(`/api/site-auth/${mode}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => null)
    if (!res?.ok) {
      setPending(false)
      // Go's messages are English: map the statuses a visitor can hit to translated text.
      const status = res?.status
      return setError(
        status === 401 ? t('Invalid email or password.')
          : status === 409 ? t('This email cannot be used.')
            : status === 422 ? t('The password does not meet the rules below.')
            : status === 429 ? t('Too many attempts. Please try again later.')
              : status === 400 ? t('Please check the form.')
                : t('Something went wrong. Please try again.'),
      )
    }
    router.push(safeNext(next))
    // The session cookie was just set: re-fetch the server tree so the site header
    // (rendered by the server layout) picks it up.
    router.refresh()
  }

  const login = mode === 'login'
  return (
    <Stack component="form" spacing={2} onSubmit={onSubmit}>
      <Typography variant="h2" component="h1">{login ? t('Log in') : t('Sign up')}</Typography>
      {error && <ViewBanner status="error">{error}</ViewBanner>}
      {!login && (
        <TextField id="site-name" label={t('Name')} autoComplete="name" value={form.name} onChange={set('name')} required />
      )}
      <TextField id="site-email" label={t('Email')} type="email" autoComplete="email" value={form.email} onChange={set('email')} required />
      <TextField
        id="site-password"
        label={t('Password')}
        type="password"
        autoComplete={login ? 'current-password' : 'new-password'}
        value={form.password}
        onChange={set('password')}
        required
      />
      {!login && form.password !== '' && <PasswordRules policy={policy} password={form.password} />}
      <Button type="submit" variant="contained" disabled={pending}>{login ? t('Log in') : t('Sign up')}</Button>
      {/* Switching between login and signup keeps where the visitor was headed. */}
      {login
        ? <Link href={withNext('/signup', next)}>{t('No account yet? Sign up')}</Link>
        : <Link href={withNext('/login', next)}>{t('Already have an account? Log in')}</Link>}
    </Stack>
  )
}
