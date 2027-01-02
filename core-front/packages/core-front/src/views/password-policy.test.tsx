import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import {
  DEFAULT_PASSWORD_POLICY,
  failedPasswordRules,
  PasswordPolicyOpsProvider,
  PasswordRules,
  PasswordStrengthBar,
  type PasswordPolicy,
} from './password-policy'
import { fieldWidget } from './widgets'
import rawVectors from '../../../../../core/internal/auth/testdata/password_policy_vectors.json'

// Same vectors as core/internal/auth's TestPasswordPolicyVectors: the live
// checklist and the server must agree.
const vectors = rawVectors as {
  name: string
  policy: PasswordPolicy
  password: string
  failed: string[]
}[]

describe('failedPasswordRules', () => {
  it.each(vectors.map((v) => [v.name, v] as const))('%s', (_, v) => {
    expect(failedPasswordRules(v.policy, v.password)).toEqual(v.failed)
  })
})

describe('PasswordRules', () => {
  it('lists every required rule and marks the met ones', () => {
    render(<PasswordRules policy={DEFAULT_PASSWORD_POLICY} password="abc" />)
    expect(screen.getByText('At least 12 characters').closest('li')).toHaveAttribute(
      'data-met',
      'false',
    )
    expect(screen.getByText('A lowercase letter').closest('li')).toHaveAttribute('data-met', 'true')
    expect(screen.getByText('An uppercase letter').closest('li')).toHaveAttribute(
      'data-met',
      'false',
    )
    expect(screen.getByText('A digit')).toBeInTheDocument()
    expect(screen.getByText('A special character')).toBeInTheDocument()
  })

  it('leaves out rules the policy does not require', () => {
    render(
      <PasswordRules
        policy={{ ...DEFAULT_PASSWORD_POLICY, require_special: false, min_length: 8 }}
        password=""
      />,
    )
    expect(screen.queryByText('A special character')).toBeNull()
    expect(screen.getByText('At least 8 characters')).toBeInTheDocument()
  })

  it('announces met and unmet status in text, not by icon or color alone', () => {
    render(<PasswordRules policy={DEFAULT_PASSWORD_POLICY} password="abc" />)
    const met = screen.getByText('A lowercase letter').closest('li')!
    expect(met).toHaveTextContent('Met')
    const unmet = screen.getByText('An uppercase letter').closest('li')!
    expect(unmet).toHaveTextContent('Not met')
    expect(unmet.querySelector('svg')).toHaveClass('fa-xmark')
    expect(met.querySelector('svg')).toHaveClass('fa-check')
  })

  it('names the strength level on the meter', () => {
    render(<PasswordStrengthBar password="Correct-Horse9!extra" />)
    const meter = screen.getByRole('meter', { name: 'Password strength' })
    expect(meter).toHaveAttribute('aria-valuenow', '4')
    expect(meter).toHaveAttribute('aria-valuetext', 'Strong')
  })

  it('shows the byte limit only once it is passed', async () => {
    const { rerender } = render(<PasswordRules policy={DEFAULT_PASSWORD_POLICY} password="Aa1!" />)
    expect(screen.queryByText('At most 72 bytes')).toBeNull()
    rerender(<PasswordRules policy={DEFAULT_PASSWORD_POLICY} password={'Aa1!' + 'a'.repeat(70)} />)
    await waitFor(() =>
      expect(screen.getByText('At most 72 bytes').closest('li')).toHaveAttribute(
        'data-met',
        'false',
      ),
    )
  })
})

describe('password widget', () => {
  const field = { name: 'password', label: 'Password', type: 'text', widget: 'password' } as const

  it('shows the workspace rules under the field once something is typed', async () => {
    const Widget = fieldWidget(field as never)
    const get = vi.fn(async () => ({ ...DEFAULT_PASSWORD_POLICY, min_length: 9 }))
    const { rerender } = render(
      <PasswordPolicyOpsProvider ops={{ get }}>
        <Widget field={field as never} value="" onChange={() => {}} />
      </PasswordPolicyOpsProvider>,
    )
    expect(screen.queryByRole('list', { name: 'Password rules' })).toBeNull()
    rerender(
      <PasswordPolicyOpsProvider ops={{ get }}>
        <Widget field={field as never} value="abc" onChange={() => {}} />
      </PasswordPolicyOpsProvider>,
    )
    await waitFor(() => expect(screen.getByText('At least 9 characters')).toBeInTheDocument())
  })

  it('shows no rules without a provider', () => {
    const Widget = fieldWidget(field as never)
    render(<Widget field={field as never} value="abc" onChange={() => {}} />)
    expect(screen.queryByRole('list', { name: 'Password rules' })).toBeNull()
  })
})
