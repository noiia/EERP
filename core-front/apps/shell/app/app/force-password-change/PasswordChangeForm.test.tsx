import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => router }))
const changeMyPassword = vi.hoisted(() => vi.fn())
vi.mock('@/lib/force-password-change', () => ({ changeMyPassword }))

import PasswordChangeForm from './PasswordChangeForm'
import type { SelfUserProfile } from '@/lib/force-password-change'

const profile = { id: 'u1', email: 'admin@eerp.local' } as SelfUserProfile

function fill(password: string, confirm: string) {
  fireEvent.change(screen.getByLabelText(/^New password/), { target: { value: password } })
  fireEvent.change(screen.getByLabelText(/^Confirm new password/), { target: { value: confirm } })
  fireEvent.click(screen.getByRole('button', { name: 'Save and continue' }))
}

beforeEach(() => {
  router.push.mockReset()
  router.refresh.mockReset()
  changeMyPassword.mockReset()
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(null, { status: 200 })),
  )
})

describe('PasswordChangeForm', () => {
  it('disables the form when the profile could not be loaded', () => {
    render(<PasswordChangeForm profile={null} />)
    expect(screen.getByRole('button', { name: 'Save and continue' })).toBeDisabled()
    expect(screen.getByText(/Could not load your profile/)).toBeInTheDocument()
  })

  it.each([
    [
      'a password that breaks the workspace rules',
      'longenough1',
      'longenough1',
      'The password does not meet the rules below.',
    ],
    ['mismatched confirmation', 'Correct-Horse9', 'Correct-Horse8', 'Passwords do not match.'],
  ])('rejects %s without calling the server', async (_, password, confirm, message) => {
    render(<PasswordChangeForm profile={profile} />)
    fill(password, confirm)
    expect(await screen.findByText(message)).toBeInTheDocument()
    expect(changeMyPassword).not.toHaveBeenCalled()
  })

  it('shows the server error and stays on the page when the change fails', async () => {
    changeMyPassword.mockResolvedValue({ ok: false, message: 'Password too weak' })
    render(<PasswordChangeForm profile={profile} />)
    fill('Correct-Horse9', 'Correct-Horse9')
    expect(await screen.findByText('Password too weak')).toBeInTheDocument()
    expect(router.push).not.toHaveBeenCalled()
  })

  it('changes the password, refreshes the session and goes home', async () => {
    changeMyPassword.mockResolvedValue({ ok: true })
    render(<PasswordChangeForm profile={profile} />)
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: 'me@x.test' } })
    fill('Correct-Horse9', 'Correct-Horse9')
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/app'))
    expect(changeMyPassword).toHaveBeenCalledWith(profile, 'Correct-Horse9', 'me@x.test')
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('refresh'), { method: 'POST' })
    expect(router.refresh).toHaveBeenCalled()
  })

  it('ticks the workspace rules live while typing', async () => {
    render(<PasswordChangeForm profile={profile} />)
    fireEvent.change(screen.getByLabelText(/^New password/), { target: { value: 'abc' } })
    expect(screen.getByText('At least 12 characters').closest('li')).toHaveAttribute(
      'data-met',
      'false',
    )
    expect(screen.getByText('A lowercase letter').closest('li')).toHaveAttribute('data-met', 'true')
  })
})

describe('PasswordChangeForm reveal', () => {
  it('reveals and re-masks both password fields, keeping new-password autocomplete', () => {
    render(<PasswordChangeForm profile={profile} />)
    const fields = [
      screen.getByLabelText(/^New password/) as HTMLInputElement,
      screen.getByLabelText(/^Confirm new password/) as HTMLInputElement,
    ]
    for (const field of fields) {
      expect(field.type).toBe('password')
      expect(field.autocomplete).toBe('new-password')
    }
    const toggles = screen.getAllByRole('button', { name: 'Show password' })
    expect(toggles).toHaveLength(2)
    fireEvent.click(toggles[0])
    expect(fields[0].type).toBe('text')
    expect(fields[1].type).toBe('password')
    fireEvent.click(screen.getAllByRole('button', { name: 'Hide password' })[0])
    expect(fields[0].type).toBe('password')
  })

  it('disables the fields, not only the submit, when the profile is missing', () => {
    render(<PasswordChangeForm profile={null} />)
    expect(screen.getByLabelText(/^Email/)).toBeDisabled()
    expect(screen.getByLabelText(/^New password/)).toBeDisabled()
    expect(screen.getByLabelText(/^Confirm new password/)).toBeDisabled()
  })
})

describe('PasswordChangeForm wizard', () => {
  it('explains why and shows the strength bar while typing', () => {
    render(<PasswordChangeForm profile={{ email: 'a@x.io' } as SelfUserProfile} />)
    expect(screen.getByText(/does not meet the workspace's password rules/)).toBeInTheDocument()
    expect(screen.queryByRole('meter')).toBeNull()
    fireEvent.change(screen.getByLabelText(/^New password/), {
      target: { value: 'Correct horse 9!' },
    })
    expect(screen.getByRole('meter', { name: 'Password strength' })).toHaveAttribute(
      'aria-valuenow',
      '4',
    )
  })
})
