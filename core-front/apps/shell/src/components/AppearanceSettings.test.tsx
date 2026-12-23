import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { useTheme } from '@mui/material/styles'
import { DEFAULT_PALETTE, useUiStore } from '@eerp/core-front'
import { AppThemeProvider } from './AppThemeProvider'
import AppearanceSettings from './AppearanceSettings'

function PrimaryProbe() {
  const theme = useTheme()
  return <span data-testid="effective-primary">{theme.palette.primary.main}</span>
}

function renderWithTheme() {
  return render(
    <AppThemeProvider>
      <PrimaryProbe />
      <AppearanceSettings />
    </AppThemeProvider>,
  )
}

describe('AppearanceSettings', () => {
  beforeEach(() => {
    useUiStore.getState().resetPalette()
    useUiStore.getState().setTheme('light')
    useUiStore.getState().setUiStyle('pretty')
  })

  it('renders an editor for each color labeled by its software role, seeded from the store', () => {
    render(<AppearanceSettings />)
    // Query by heading role: "Primary action" also appears as the preview button label.
    expect(screen.getByRole('heading', { name: 'Primary action' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Headings & navigation bar' })).toBeInTheDocument()
    expect(screen.getByLabelText('Primary action hex')).toHaveValue(DEFAULT_PALETTE.goBlue)
  })

  it('edits a color through the hex field', () => {
    render(<AppearanceSettings />)
    fireEvent.change(screen.getByLabelText('Primary action hex'), { target: { value: '#123456' } })
    expect(useUiStore.getState().palette.goBlue).toBe('#123456')
  })

  it('stores an unsafe but valid hex verbatim (contrast correction is render-only)', () => {
    render(<AppearanceSettings />)
    fireEvent.change(screen.getByLabelText('Primary action hex'), { target: { value: '#abcdef' } })
    expect(useUiStore.getState().palette.goBlue).toBe('#abcdef')
  })

  it('flags an invalid hex value', () => {
    render(<AppearanceSettings />)
    fireEvent.change(screen.getByLabelText('Headings & navigation bar hex'), {
      target: { value: 'nope' },
    })
    expect(screen.getByText(/enter a hex color/i)).toBeInTheDocument()
  })

  it('toggles dark mode', () => {
    render(<AppearanceSettings />)
    fireEvent.click(screen.getByLabelText('Dark mode'))
    expect(useUiStore.getState().theme).toBe('dark')
  })

  it('toggles performance mode', () => {
    render(<AppearanceSettings />)
    fireEvent.click(screen.getByLabelText('Performance mode'))
    expect(useUiStore.getState().uiStyle).toBe('performance')
  })

  it('resets the palette to defaults', () => {
    useUiStore.getState().setPaletteColor('goBlue', '#000000')
    render(<AppearanceSettings />)
    fireEvent.click(screen.getByRole('button', { name: /reset to defaults/i }))
    expect(useUiStore.getState().palette).toEqual(DEFAULT_PALETTE)
  })

  it('renders the Integrations section holding the OSM connector settings', () => {
    render(<AppearanceSettings />)
    expect(screen.getByText('Integrations')).toBeInTheDocument()
    expect(screen.getByLabelText('Enabled')).toBeInTheDocument()
    expect(screen.getByLabelText('Base URL')).toBeInTheDocument()
  })

  it('renders the Tax section holding the tax price mode settings', () => {
    render(<AppearanceSettings />)
    expect(screen.getByText('Tax')).toBeInTheDocument()
    expect(screen.getByLabelText(/tax computed on top of the price/i)).toBeInTheDocument()
    expect(screen.getByLabelText(/tax computed on top of the price/i)).toBeChecked()
  })

  it('uses a single 720px settings column with flat, bordered accordions', () => {
    render(<AppearanceSettings />)
    const container = screen.getByLabelText('Primary action hex').closest('.MuiContainer-root')
    expect(container).toHaveStyle({ maxWidth: '720px' })
    const accordion = document.querySelector('.MuiAccordion-root')
    expect(accordion).toHaveStyle({ borderRadius: '8px', boxShadow: 'none' })
  })

  it('keeps a low-contrast hex stored verbatim while the light theme renders the safe default', () => {
    renderWithTheme()
    fireEvent.change(screen.getByLabelText('Primary action hex'), { target: { value: '#abcdef' } })
    expect(useUiStore.getState().palette.goBlue).toBe('#abcdef')
    expect(screen.getByTestId('effective-primary')).toHaveTextContent('#00665E')
  })

  it('keeps a short invalid hex stored, flags it, and renders the default primary', () => {
    renderWithTheme()
    const field = screen.getByLabelText('Primary action hex')
    fireEvent.change(field, { target: { value: '#12' } })
    expect(useUiStore.getState().palette.goBlue).toBe('#12')
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText(/enter a hex color/i)).toBeInTheDocument()
    expect(screen.getByTestId('effective-primary')).toHaveTextContent(DEFAULT_PALETTE.goBlue)
  })

  it('renders a safe custom color through the theme', () => {
    renderWithTheme()
    fireEvent.change(screen.getByLabelText('Primary action hex'), { target: { value: '#123456' } })
    expect(useUiStore.getState().palette.goBlue).toBe('#123456')
    expect(screen.getByTestId('effective-primary')).toHaveTextContent('#123456')
  })

  it('restores the stored and rendered default after reset', () => {
    renderWithTheme()
    fireEvent.change(screen.getByLabelText('Primary action hex'), { target: { value: '#abcdef' } })
    fireEvent.click(screen.getByRole('button', { name: /reset to defaults/i }))
    expect(useUiStore.getState().palette).toEqual(DEFAULT_PALETTE)
    expect(screen.getByTestId('effective-primary')).toHaveTextContent(DEFAULT_PALETTE.goBlue)
  })

  it('renders the Units section holding the default unit system settings', () => {
    render(<AppearanceSettings />)
    expect(screen.getByText('Units')).toBeInTheDocument()
    expect(screen.getByLabelText(/metric/i)).toBeInTheDocument()
    expect(screen.getByLabelText(/metric/i)).toBeChecked()
  })
})
