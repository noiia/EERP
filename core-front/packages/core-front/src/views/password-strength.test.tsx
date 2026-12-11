import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { passwordStrength, PasswordStrengthBar } from './password-policy'

describe('passwordStrength', () => {
  it.each([
    ['', 0],
    ['abc', 1],
    ['abcdefgh', 1],
    ['abcdefghijklmnop', 2],
    ['Abcdefgh1!', 2],
    ['Abcdefghij1!', 3],
    ['Correct horse 9!', 4],
  ])('%j scores %i', (pw, want) => {
    expect(passwordStrength(pw)).toBe(want)
  })
})

describe('PasswordStrengthBar', () => {
  it('names the level and exposes it as a meter', () => {
    render(<PasswordStrengthBar password="Abcdefghij1!" />)
    const meter = screen.getByRole('meter', { name: 'Password strength' })
    expect(meter).toHaveAttribute('aria-valuenow', '3')
    expect(screen.getByText('Good')).toBeInTheDocument()
  })
  it('renders nothing for an empty password', () => {
    const { container } = render(<PasswordStrengthBar password="" />)
    expect(container).toBeEmptyDOMElement()
  })
})
