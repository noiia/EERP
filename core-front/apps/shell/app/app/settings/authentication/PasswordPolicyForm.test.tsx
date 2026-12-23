import { beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const savePasswordPolicy = vi.hoisted(() => vi.fn())
vi.mock('@/lib/auth-settings', () => ({ savePasswordPolicy }))

import PasswordPolicyForm from './PasswordPolicyForm'

const initial = {
  min_length: 12,
  require_upper: true,
  require_lower: true,
  require_digit: true,
  require_special: true,
}

beforeEach(() => savePasswordPolicy.mockReset())

it('saves the edited policy', async () => {
  savePasswordPolicy.mockResolvedValue({ ok: true })
  render(<PasswordPolicyForm initial={initial} />)
  fireEvent.change(screen.getByLabelText('Minimum length'), { target: { value: '9' } })
  fireEvent.click(screen.getByLabelText('A special character'))
  fireEvent.click(screen.getByRole('button', { name: 'Save password policy' }))
  await waitFor(() =>
    expect(savePasswordPolicy).toHaveBeenCalledWith({
      ...initial,
      min_length: 9,
      require_special: false,
    }),
  )
  expect(await screen.findByText('Saved.')).toBeInTheDocument()
})

it('shows the server error', async () => {
  savePasswordPolicy.mockResolvedValue({
    ok: false,
    message: 'Minimum length must be between 8 and 72.',
  })
  render(<PasswordPolicyForm initial={initial} />)
  fireEvent.click(screen.getByRole('button', { name: 'Save password policy' }))
  expect(await screen.findByText('Minimum length must be between 8 and 72.')).toBeInTheDocument()
})

it('uses the shared 720px settings column and lets long hints wrap', () => {
  render(<PasswordPolicyForm initial={initial} />)
  const root = screen.getByLabelText('Minimum length').closest('.MuiStack-root')
  expect(root).toHaveStyle({ maxWidth: '720px', width: '100%' })
  // jsdom resolves the 70ch cap to px, so assert the wrap behavior here.
  expect(screen.getByText(/Applies when a password is set/)).toHaveStyle({
    overflowWrap: 'anywhere',
  })
})

it('returns keyboard focus to the minimum length field on a failed save', async () => {
  savePasswordPolicy.mockResolvedValue({
    ok: false,
    message: 'Minimum length must be between 8 and 72.',
  })
  render(<PasswordPolicyForm initial={initial} />)
  fireEvent.click(screen.getByRole('button', { name: 'Save password policy' }))
  expect(await screen.findByText('Minimum length must be between 8 and 72.')).toBeInTheDocument()
  expect(document.activeElement).toBe(screen.getByLabelText('Minimum length'))
})
