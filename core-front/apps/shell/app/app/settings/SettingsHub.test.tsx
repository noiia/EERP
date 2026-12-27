import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import SettingsHub, { SETTINGS_SECTIONS } from './SettingsHub'

// SettingsPage is an async, auth-gated Server Component; its rendering surface is the
// pure <SettingsHub>, which is what we unit-test here (the redirect path is covered by
// the requireAuth guard).

describe('SettingsHub', () => {
  it('lists the settings sections as links, centered at hub width', () => {
    const { container } = render(<SettingsHub />)
    expect(container.querySelector('[data-settings-variant]')).toHaveAttribute(
      'data-settings-variant',
      'hub',
    )
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument()
    const link = screen.getByRole('link', { name: /global settings/i })
    expect(link).toHaveAttribute('href', '/app/settings/appearance')
  })

  it("shows each service's build version under the sections, unanswered ones as unavailable", () => {
    const { rerender } = render(
      <SettingsHub
        versions={[
          { name: 'core-front', label: 'Frontend', version: '0.103.0' },
          { name: 'core', label: 'Core', version: '0.102.0' },
          { name: 'pdf-service', label: 'PDF worker', version: null },
        ]}
      />,
    )
    expect(screen.getByTestId('version-core-front')).toHaveTextContent('Frontend 0.103.0')
    expect(screen.getByTestId('version-core')).toHaveTextContent('Core 0.102.0')
    expect(screen.getByTestId('version-pdf-service')).toHaveTextContent('PDF worker unavailable')
    rerender(<SettingsHub />)
    expect(screen.queryByTestId('app-versions')).toBeNull()
  })

  it('ships Global settings (Colors + Reports, at the stable /settings/appearance path) as a default section', () => {
    expect(SETTINGS_SECTIONS.some((s) => s.path === '/settings/appearance')).toBe(true)
  })

  it('ships Account as a default section, linked from the hub', () => {
    expect(SETTINGS_SECTIONS.some((s) => s.path === '/settings/account')).toBe(true)
    render(<SettingsHub />)
    expect(screen.getByRole('link', { name: /^account/i })).toHaveAttribute(
      'href',
      '/app/settings/account',
    )
  })

  it('ships Company as a default section, linked from the hub', () => {
    expect(SETTINGS_SECTIONS.some((s) => s.path === '/settings/company')).toBe(true)
    render(<SettingsHub />)
    expect(screen.getByRole('link', { name: /^company/i })).toHaveAttribute(
      'href',
      '/app/settings/company',
    )
  })

  it('ships Translations as a default section, linked from the hub', () => {
    expect(SETTINGS_SECTIONS.some((s) => s.path === '/settings/translations')).toBe(true)
    render(<SettingsHub />)
    expect(screen.getByRole('link', { name: /translations/i })).toHaveAttribute(
      'href',
      '/app/settings/translations',
    )
  })

  it('ships Apps as a default section, linked from the hub (folds in the old Views/Formats pages)', () => {
    expect(SETTINGS_SECTIONS.some((s) => s.path === '/settings/apps')).toBe(true)
    render(<SettingsHub />)
    expect(screen.getByRole('link', { name: /^apps/i })).toHaveAttribute(
      'href',
      '/app/settings/apps',
    )
  })

  it('no longer ships the standalone Views/Formats sections', () => {
    expect(SETTINGS_SECTIONS.some((s) => s.path === '/settings/views')).toBe(false)
    expect(SETTINGS_SECTIONS.some((s) => s.path === '/settings/formats')).toBe(false)
  })

  it('ships Users as a default section, linked from the hub', () => {
    expect(SETTINGS_SECTIONS.some((s) => s.path === '/settings/users')).toBe(true)
    render(<SettingsHub />)
    expect(screen.getByRole('link', { name: /^users/i })).toHaveAttribute(
      'href',
      '/app/settings/users',
    )
  })

  it('ships Developer as a default section, linked from the hub', () => {
    expect(SETTINGS_SECTIONS.some((s) => s.path === '/settings/developer')).toBe(true)
    render(<SettingsHub />)
    expect(screen.getByRole('link', { name: /^developer/i })).toHaveAttribute(
      'href',
      '/app/settings/developer',
    )
  })

  it('renders flat link rows, not cards, with a 56px minimum height and FA7 icons', () => {
    render(<SettingsHub />)
    const links = screen.getAllByRole('link')
    for (const item of links) {
      expect(item.querySelector('svg[data-icon]')).toBeInTheDocument()
    }
    const link = screen.getByRole('link', { name: /^account/i })
    expect(link.closest('.MuiCard')).toBeNull()
    expect(link).toHaveStyle({ minHeight: '56px' })
    expect(link).toHaveTextContent(/^Account/)
    expect(link.querySelector('svg[data-icon="user"]')).toBeInTheDocument()
  })

  it('falls back to the gear icon when a custom section has no icon', () => {
    render(
      <SettingsHub
        sections={[{ path: '/settings/custom', title: 'Custom', description: 'Custom area.' }]}
      />,
    )
    const link = screen.getByRole('link', { name: /^custom/i })
    expect(link.querySelector('svg[data-icon="gear"]')).toBeInTheDocument()
    expect(link).toHaveTextContent(/^Custom/)
  })

  it('keeps only the sections it is given, in descriptor order, all focusable', () => {
    render(
      <SettingsHub
        sections={[
          { path: '/settings/users', title: 'Users', description: 'User accounts.' },
          { path: '/settings/account', title: 'Account', description: 'Your preferences.' },
        ]}
      />,
    )
    const links = screen.getAllByRole('link')
    expect(links.map((l) => l.getAttribute('href'))).toEqual([
      '/app/settings/users',
      '/app/settings/account',
    ])
    // Keyboard traversal follows the same order: each link takes focus in turn.
    for (const link of links) {
      link.focus()
      expect(document.activeElement).toBe(link)
    }
    const { container } = render(<SettingsHub sections={[]} />)
    expect(container.querySelectorAll('a')).toHaveLength(0)
  })

  it('wraps a long service label instead of overflowing', () => {
    render(
      <SettingsHub
        versions={[
          {
            name: 'core-front',
            label: 'Frontend build with a very long service label that must wrap',
            version: '0.103.0',
          },
        ]}
      />,
    )
    expect(screen.getByTestId('app-versions')).toHaveStyle({ flexWrap: 'wrap' })
    expect(screen.getByTestId('version-core-front')).toHaveTextContent('Frontend build')
  })

  it('spaces hub tiles 16px apart with a 300px minimum tile width', () => {
    render(<SettingsHub />)
    const link = screen.getByRole('link', { name: /^account/i })
    const grid = link.parentElement!
    expect(getComputedStyle(grid).gap).toBe('16px')
    const cssText = Array.from(document.querySelectorAll('style'))
      .map((s) => s.textContent ?? '')
      .join('\n')
    expect(cssText).toContain('repeat(auto-fit, minmax(300px, 1fr))')
  })

  it('renders tile titles only, without the section description', () => {
    render(
      <SettingsHub
        sections={[{ path: '/settings/custom', title: 'Custom', description: 'Custom area.' }]}
      />,
    )
    const link = screen.getByRole('link', { name: /^custom/i })
    expect(link).toHaveTextContent(/^Custom/)
    expect(link).not.toHaveTextContent('Custom area.')
    expect(screen.queryByText('Custom area.')).toBeNull()
  })

  it('ships Website as a section, linked from the hub', () => {
    expect(SETTINGS_SECTIONS.some((s) => s.path === '/settings/website')).toBe(true)
    render(<SettingsHub />)
    expect(screen.getByRole('link', { name: /^website/i })).toHaveAttribute(
      'href',
      '/app/settings/website',
    )
  })
})
