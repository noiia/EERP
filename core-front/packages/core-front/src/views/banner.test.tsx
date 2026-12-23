import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { createTheme, ThemeProvider } from '@mui/material/styles'
import { darken, lighten } from '@mui/material/styles'
import { Banner, BannerScope, BannerSlot, bannerColors, infoBannerColor, ViewBanner } from './banner'
import { ErrorAlert } from './error-alert'
import { buildAppTheme } from './theme'
import { DEFAULT_PALETTE } from './palette'
import { erpColors } from './tokens'

const light = createTheme({ palette: { mode: 'light', primary: { main: '#1d4ed8' } } })
const dark = createTheme({ palette: { mode: 'dark', primary: { main: '#1d4ed8' } } })

describe('bannerColors', () => {
  it('info is the primary color, lightened in light mode and darkened in dark mode', () => {
    expect(infoBannerColor(light)).toBe(lighten('#1d4ed8', 0.85))
    expect(infoBannerColor(dark)).toBe(darken('#1d4ed8', 0.6))
    expect(bannerColors(light, 'info').bg).toBe(infoBannerColor(light))
    expect(bannerColors(dark, 'info').bg).toBe(infoBannerColor(dark))
  })

  it('warning is the theme orange, error the theme red, each with readable text', () => {
    expect(bannerColors(light, 'warning')).toEqual({
      bg: light.palette.warning.main,
      fg: light.palette.getContrastText(light.palette.warning.main),
    })
    expect(bannerColors(light, 'error').bg).toBe(light.palette.error.main)
  })

  it('an explicit color wins over the status', () => {
    expect(bannerColors(light, 'error', '#00ff00')).toEqual({ bg: '#00ff00', fg: light.palette.getContrastText('#00ff00') })
  })

  it('ERP themes use the paired badge backgrounds and foregrounds, in both modes', () => {
    for (const mode of ['light', 'dark'] as const) {
      const theme = buildAppTheme(DEFAULT_PALETTE, mode)
      const roles = erpColors[mode]
      expect(bannerColors(theme, 'info')).toEqual({ bg: roles['info-bg'], fg: roles.info })
      expect(bannerColors(theme, 'warning')).toEqual({ bg: roles['warning-bg'], fg: roles.warning })
      expect(bannerColors(theme, 'error')).toEqual({ bg: roles['error-bg'], fg: roles.error })
    }
  })

  it('an explicit color wins over an ERP status pair too', () => {
    const theme = buildAppTheme(DEFAULT_PALETTE, 'light')
    expect(bannerColors(theme, 'error', '#00ff00')).toEqual({ bg: '#00ff00', fg: theme.palette.getContrastText('#00ff00') })
  })

  it('a plain createTheme theme keeps the historical status colors', () => {
    expect(bannerColors(light, 'warning').bg).toBe(light.palette.warning.main)
    expect(bannerColors(light, 'error').bg).toBe(light.palette.error.main)
    expect(bannerColors(light, 'info').bg).toBe(infoBannerColor(light))
  })

  it('an ERP marker inherited through a nested plain theme does not leak ERP pairs', () => {
    const inner = createTheme({ palette: { mode: 'light', primary: { main: '#111111' } } })
    render(
      <ThemeProvider theme={buildAppTheme(DEFAULT_PALETTE, 'light')}>
        <ThemeProvider theme={inner}>
          <Banner status="error">Public</Banner>
        </ThemeProvider>
      </ThemeProvider>,
    )
    // MUI merges the outer theme into the inner one, so `theme.erp` is present
    // here; the banner must still use the inner theme's own error color.
    expect(screen.getByRole('alert')).toHaveStyle({ backgroundColor: inner.palette.error.main })
    expect(screen.getByRole('alert')).not.toHaveStyle({ backgroundColor: erpColors.light['error-bg'] })
  })
})

describe('Banner', () => {
  it('renders title, text and action; errors are alerts, info is a status', () => {
    const { rerender } = render(
      <Banner status="error" title="Oops" action={<button>Copy</button>}>
        Something failed
      </Banner>,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('OopsSomething failed')
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument()
    rerender(<Banner>Saved.</Banner>)
    expect(screen.getByRole('status')).toHaveAttribute('data-status', 'info')
  })

  it('a close button when onClose is given', () => {
    const onClose = vi.fn()
    render(<Banner onClose={onClose}>Hi</Banner>)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalled()
  })

  it('uses 12 px padding, a 16 px leading icon and wrapping actions', () => {
    const { container } = render(
      <Banner status="error" title="Oops" action={<button>Copy details</button>}>
        Something failed
      </Banner>,
    )
    const banner = screen.getByRole('alert')
    expect(banner).toHaveStyle({ padding: '12px', flexWrap: 'wrap' })
    const icon = container.querySelector('svg')
    expect(icon).not.toBeNull()
    expect(icon).toHaveStyle({ width: '16px', height: '16px' })
  })

  it('uses the theme it is rendered in', () => {
    render(
      <ThemeProvider theme={dark}>
        <Banner>Dark</Banner>
      </ThemeProvider>,
    )
    expect(screen.getByRole('status')).toHaveStyle({ backgroundColor: darken('#1d4ed8', 0.6) })
  })
})

describe('banner scopes', () => {
  it('a ViewBanner shows in its scope slot, above the content it was raised in', () => {
    render(
      <BannerScope>
        <BannerSlot />
        <section data-testid="content">
          <ViewBanner status="warning">Deep warning</ViewBanner>
        </section>
      </BannerScope>,
    )
    const banner = screen.getByRole('alert')
    expect(banner.closest('[data-banner-slot]')).not.toBeNull()
    expect(screen.getByTestId('content')).not.toContainElement(banner)
  })

  it('ErrorAlert goes to the slot too', () => {
    render(
      <BannerScope>
        <BannerSlot />
        <div data-testid="content">
          <ErrorAlert error={{ code: 'CONFLICT', message: 'Taken', requestId: 'r1' }} />
        </div>
      </BannerScope>,
    )
    expect(screen.getByRole('alert').closest('[data-banner-slot]')).not.toBeNull()
    expect(screen.getByRole('alert')).toHaveTextContent('Taken')
  })

  it('the nearest scope wins (a dialog keeps its own banners)', () => {
    render(
      <BannerScope>
        <div data-testid="outer">
          <BannerSlot />
        </div>
        <BannerScope>
          <div data-testid="inner">
            <BannerSlot />
          </div>
          <ViewBanner status="error">Inner error</ViewBanner>
        </BannerScope>
      </BannerScope>,
    )
    expect(screen.getByTestId('inner')).toContainElement(screen.getByRole('alert'))
    expect(screen.getByTestId('outer')).not.toContainElement(screen.getByRole('alert'))
  })

  it('without a scope it renders in place', () => {
    render(
      <div data-testid="here">
        <ViewBanner>Plain</ViewBanner>
      </div>,
    )
    expect(screen.getByTestId('here')).toContainElement(screen.getByRole('status'))
  })

  it('open=false shows nothing', () => {
    render(
      <BannerScope>
        <BannerSlot />
        <ViewBanner open={false}>Hidden</ViewBanner>
      </BannerScope>,
    )
    expect(screen.queryByText('Hidden')).not.toBeInTheDocument()
  })
})
