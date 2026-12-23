import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import WebsiteHub from './WebsiteHub'
import { WEBSITE_HUB_GROUPS } from './website-hub-groups'

describe('WebsiteHub', () => {
  it('lists every website page as a flat link row, grouped and in descriptor order', () => {
    render(<WebsiteHub />)
    expect(screen.getByRole('heading', { name: 'Website' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Domain and search engines' })).toBeInTheDocument()
    const links = screen.getAllByRole('link')
    expect(links.map((l) => l.getAttribute('href'))).toEqual(
      WEBSITE_HUB_GROUPS.flatMap((g) => g.pages.map((p) => `/app${p.path}`)),
    )
  })

  it('renders link rows, not cards, with a 56px minimum height and wrapping labels', () => {
    render(<WebsiteHub />)
    const link = screen.getByRole('link', { name: /published data/i })
    expect(link.closest('.MuiCard')).toBeNull()
    expect(link).toHaveStyle({ minHeight: '56px' })
    expect(link).toHaveTextContent(/^P/)
  })
})
