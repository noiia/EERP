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
