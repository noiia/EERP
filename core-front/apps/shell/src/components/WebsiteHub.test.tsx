import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import WebsiteHub from './WebsiteHub'
import { WEBSITE_HUB_GROUPS } from './website-hub-groups'

describe('WebsiteHub', () => {
  it('lists every website page as a flat link row, centered at hub width, grouped and in descriptor order', () => {
    const { container } = render(<WebsiteHub />)
    expect(container.querySelector('[data-settings-variant]')).toHaveAttribute(
      'data-settings-variant',
      'hub',
    )
    expect(screen.getByRole('heading', { name: 'Website' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Domain and search engines' })).toBeInTheDocument()
    const links = screen.getAllByRole('link')
    expect(links.map((l) => l.getAttribute('href'))).toEqual(
      WEBSITE_HUB_GROUPS.flatMap((g) => g.pages.map((p) => `/app${p.path}`)),
    )
  })

  it('spaces hub tiles 16px apart with a 300px minimum tile width', () => {
    render(<WebsiteHub />)
    const link = screen.getAllByRole('link')[0]
    const grid = link.parentElement!
    expect(getComputedStyle(grid).gap).toBe('16px')
    const cssText = Array.from(document.querySelectorAll('style'))
      .map((s) => s.textContent ?? '')
      .join('\n')
    expect(cssText).toContain('repeat(auto-fit, minmax(300px, 1fr))')
  })

  it('renders link rows, not cards, with a 56px minimum height, FA7 icons, and wrapping labels', () => {
    render(<WebsiteHub />)
    const links = screen.getAllByRole('link')
    for (const item of links) {
      expect(item.querySelector('svg[data-icon]')).toBeInTheDocument()
    }
    const link = screen.getByRole('link', { name: /published data/i })
    expect(link.closest('.MuiCard')).toBeNull()
    expect(link).toHaveStyle({ minHeight: '56px' })
    expect(link).toHaveTextContent(/^Published data/)
    expect(link.querySelector('svg[data-icon="database"]')).toBeInTheDocument()
  })
})
