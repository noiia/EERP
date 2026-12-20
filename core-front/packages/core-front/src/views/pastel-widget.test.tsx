import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { TextPastelWidget } from './pastel-widget'

const field = { name: 'color', label: 'Color', type: 'text' as const, widget: 'pastel' }

describe('TextPastelWidget', () => {
  it('picks a pastel swatch by its token, marking the current one', () => {
    const onChange = vi.fn()
    render(<TextPastelWidget field={field} value="sky" onChange={onChange} />)
    expect(screen.getByRole('radio', { name: 'Sky' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getAllByRole('radio')).toHaveLength(10)
    fireEvent.click(screen.getByRole('radio', { name: 'Mint' }))
    expect(onChange).toHaveBeenCalledWith('mint')
  })

  it('takes a light custom color, refuses a dark one', () => {
    const onChange = vi.fn()
    render(<TextPastelWidget field={field} value="sky" onChange={onChange} />)
    const input = screen.getByLabelText('Custom color')
    fireEvent.change(input, { target: { value: '#202060' } })
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByText('Use a light #rrggbb color: dark text must stay readable on it')).toBeInTheDocument()
    fireEvent.change(input, { target: { value: '#FFE0B2' } })
    expect(onChange).toHaveBeenCalledWith('#ffe0b2')
  })

  it('shows a stored custom color in the field, and nothing clickable when disabled', () => {
    render(<TextPastelWidget field={field} value="#ffe0b2" onChange={vi.fn()} disabled />)
    expect(screen.getByLabelText('Custom color')).toHaveValue('#ffe0b2')
    expect(screen.getByRole('radio', { name: 'Rose' })).toBeDisabled()
  })
})
