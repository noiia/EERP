import { fireEvent, render, screen } from '@testing-library/react'
import { ThemeProvider } from '@mui/material/styles'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_PALETTE } from './palette'
import { buildAppTheme } from './theme'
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

  it('pairs the selected swatch with a check and a label, and keeps every swatch bordered in dark text', () => {
    render(<TextPastelWidget field={field} value="sky" onChange={vi.fn()} />)
    const selected = screen.getByRole('radio', { name: 'Sky' })
    expect(selected).toHaveTextContent('✓')
    expect(screen.getByRole('radio', { name: 'Mint' })).not.toHaveTextContent('✓')
    // ZONE_TEXT on every pastel is >= 11:1 in both modes; the theme divider
    // (~1.05:1) and dark-mode ink (~1.3:1) leave the boundary invisible.
    for (const radio of screen.getAllByRole('radio')) {
      expect(getComputedStyle(radio).borderColor).toBe('rgb(31, 31, 31)') // ZONE_TEXT
    }
    expect(getComputedStyle(selected).borderWidth).toBe('2px')
    expect(getComputedStyle(screen.getByRole('radio', { name: 'Mint' })).borderWidth).toBe('1px')
  })

  it('saves a custom color identically in light and dark mode', () => {
    for (const mode of ['light', 'dark'] as const) {
      const onChange = vi.fn()
      const view = render(
        <ThemeProvider theme={buildAppTheme(DEFAULT_PALETTE, mode)}>
          <TextPastelWidget field={field} value="sky" onChange={onChange} />
        </ThemeProvider>,
      )
      fireEvent.change(screen.getByLabelText('Custom color'), { target: { value: '#FFE0B2' } })
      expect(onChange).toHaveBeenCalledWith('#ffe0b2')
      view.unmount()
    }
  })

  it('clears the custom color when a token is picked after typing one', () => {
    const onChange = vi.fn()
    render(<TextPastelWidget field={field} value="sky" onChange={onChange} />)
    fireEvent.change(screen.getByLabelText('Custom color'), { target: { value: '#ffe0b2' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Mint' }))
    expect(onChange).toHaveBeenLastCalledWith('mint')
    expect(screen.getByLabelText('Custom color')).toHaveValue('')
  })

  it('keeps swatches keyboard-focusable buttons', () => {
    render(<TextPastelWidget field={field} value="sky" onChange={vi.fn()} />)
    const mint = screen.getByRole('radio', { name: 'Mint' })
    expect(mint.tagName).toBe('BUTTON')
    mint.focus()
    expect(document.activeElement).toBe(mint)
  })

  it('shows a stored custom color in the field, and nothing clickable when disabled', () => {
    render(<TextPastelWidget field={field} value="#ffe0b2" onChange={vi.fn()} disabled />)
    expect(screen.getByLabelText('Custom color')).toHaveValue('#ffe0b2')
    expect(screen.getByRole('radio', { name: 'Rose' })).toBeDisabled()
  })
})
