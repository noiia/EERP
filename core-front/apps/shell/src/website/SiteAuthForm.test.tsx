import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const pushMock = vi.fn()
const refreshMock = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: pushMock, refresh: refreshMock }) }))
vi.mock('@/lib/password-policy-actions', () => ({
  getPasswordPolicy: async () => ({ min_length: 10, require_upper: true, require_lower: true, require_digit: true, require_special: false }),
}))

import { ThemeProvider, createTheme } from '@mui/material/styles'
import { buildAppTheme, DEFAULT_PALETTE, erpColors } from '@eerp/core-front'
import { SiteAuthForm } from './SiteAuthForm'
import { SiteTheme } from './SiteTheme'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

function fill(fields: Record<string, string>) {
  for (const [label, value] of Object.entries(fields)) {
    fireEvent.change(screen.getByLabelText(new RegExp(label, 'i')), { target: { value } })
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  pushMock.mockClear()
  refreshMock.mockClear()
})

describe('SiteAuthForm', () => {
  it('login POSTs /api/site-auth/login and navigates to /account', async () => {
    const f = vi.fn(async () => json(200, { identity: {} }))
    vi.stubGlobal('fetch', f)
    render(<SiteAuthForm mode="login" />)
    fill({ email: 'v@x.fr', password: 'secret123' })
    fireEvent.click(screen.getByRole('button', { name: /log in/i }))

    await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/account'))
    expect(refreshMock).toHaveBeenCalled()
    expect(f).toHaveBeenCalledWith('/api/site-auth/login', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ email: 'v@x.fr', password: 'secret123' }),
    }))
  })

  it.each([
    ['/\t/evil.com', '/account'],
    ['/\n/evil.com', '/account'],
    ['//evil.com', '/account'],
    ['/\\evil.com', '/account'],
    ['https://evil.com', '/account'],
    ['/app/crm', '/account'],
    ['/app', '/account'],
    ['/./app/crm', '/account'],
    ['/../app/crm', '/account'],
    ['/products/../app', '/account'],
    ['/a.b/c', '/a.b/c'],
    ['/account', '/account'],
    ['/products', '/products'],
  ])('login ?next=%j goes to %s (same-site, never the ERP)', async (next, want) => {
    vi.stubGlobal('fetch', vi.fn(async () => json(200, {})))
    render(<SiteAuthForm mode="login" next={next} />)
    fill({ email: 'v@x.fr', password: 'secret123' })
    fireEvent.click(screen.getByRole('button', { name: /log in/i }))
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith(want))
  })

  it('a 401 shows the invalid-credentials message and stays put', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(401, { error: { message: 'invalid credentials' } })))
    render(<SiteAuthForm mode="login" />)
    fill({ email: 'v@x.fr', password: 'wrongpass' })
    fireEvent.click(screen.getByRole('button', { name: /log in/i }))

    expect(await screen.findByText('Invalid email or password.')).toBeTruthy()
    expect(pushMock).not.toHaveBeenCalled()
  })

  it('a public banner under a nested SiteTheme does not take ERP colors from the outer theme', async () => {
    const site = createTheme({ palette: { mode: 'light' } })
    vi.stubGlobal('fetch', vi.fn(async () => json(401, { error: { message: 'invalid credentials' } })))
    render(
      <ThemeProvider theme={buildAppTheme(DEFAULT_PALETTE, 'light')}>
        <SiteTheme>
          <SiteAuthForm mode="login" />
        </SiteTheme>
      </ThemeProvider>,
    )
    fill({ email: 'v@x.fr', password: 'wrongpass' })
    fireEvent.click(screen.getByRole('button', { name: /log in/i }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Invalid email or password.')
    // The site theme's own error color, not the inherited ERP error pair.
    expect(alert).toHaveStyle({ backgroundColor: site.palette.error.main })
    expect(alert).not.toHaveStyle({ backgroundColor: erpColors.light['error-bg'] })
  })

  it('the login/signup cross-links keep a safe next', () => {
    const { unmount } = render(<SiteAuthForm mode="login" next="/book" />)
    expect(screen.getByRole('link', { name: /sign up/i }).getAttribute('href')).toBe('/signup?next=%2Fbook')
    unmount()
    render(<SiteAuthForm mode="signup" next="/app/crm" />)
    expect(screen.getByRole('link', { name: /log in/i }).getAttribute('href')).toBe('/login')
  })

  it('signup refuses a password breaking the site rules without posting', async () => {
    const f = vi.fn()
    vi.stubGlobal('fetch', f)
    render(<SiteAuthForm mode="signup" />)
    fill({ name: 'Ada', email: 'v@x.fr', password: 'short' })
    fireEvent.click(screen.getByRole('button', { name: /sign up/i }))

    expect(await screen.findByText('The password does not meet the rules below.')).toBeTruthy()
    expect(f).not.toHaveBeenCalled()
  })

  it('signup POSTs name/email/password to /api/site-auth/signup', async () => {
    const f = vi.fn(async () => json(200, {}))
    vi.stubGlobal('fetch', f)
    render(<SiteAuthForm mode="signup" />)
    fill({ name: 'Ada', email: 'v@x.fr', password: 'Longenough-1' })
    fireEvent.click(screen.getByRole('button', { name: /sign up/i }))

    await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/account'))
    expect(f).toHaveBeenCalledWith('/api/site-auth/signup', expect.objectContaining({
      body: JSON.stringify({ email: 'v@x.fr', password: 'Longenough-1', name: 'Ada' }),
    }))
  })

  it('signup shows the site rules live, from the workspace policy', async () => {
    render(<SiteAuthForm mode="signup" />)
    fill({ password: 'abc' })
    expect(await screen.findByText('At least 10 characters')).toBeTruthy()
    expect(screen.queryByText('A special character')).toBeNull()
  })

  it('signup explains a 422 from the server as the rules', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(422, { error: { code: 'VALIDATION_ERROR', fields: ['password'], rules: ['digit'] } })))
    render(<SiteAuthForm mode="signup" />)
    fill({ name: 'Ada', email: 'v@x.fr', password: 'Longenough-1' })
    fireEvent.click(screen.getByRole('button', { name: /sign up|create/i }))
    expect(await screen.findByText('The password does not meet the rules below.')).toBeTruthy()
  })
})
