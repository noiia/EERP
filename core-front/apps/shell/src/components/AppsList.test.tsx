import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import AppsList from './AppsList'

describe('AppsList', () => {
  it('renders one row per app, each linking to its settings form', () => {
    render(
      <AppsList
        apps={[
          { name: 'base', display_name: 'Base', description: 'Default settings', icon: '⚙️' },
          { name: 'crm', display_name: 'CRM', description: 'Customer records' },
        ]}
      />,
    )
    expect(screen.getByRole('link', { name: /base/i })).toHaveAttribute(
      'href',
      '/app/settings/apps/base',
    )
    expect(screen.getByRole('link', { name: /crm/i })).toHaveAttribute(
      'href',
      '/app/settings/apps/crm',
    )
    expect(screen.getByText('Default settings')).toBeInTheDocument()
    expect(screen.getByText('Customer records')).toBeInTheDocument()
  })

  it("falls back to the display name's first letter when no icon is given", () => {
    render(<AppsList apps={[{ name: 'crm', display_name: 'CRM' }]} />)
    expect(screen.getByText('C')).toBeInTheDocument()
  })

  it('shows the given icon when present', () => {
    render(<AppsList apps={[{ name: 'base', display_name: 'Base', icon: '⚙️' }]} />)
    expect(screen.getByText('⚙️')).toBeInTheDocument()
  })

  it('renders an empty state instead of a bare list when no app is installed', () => {
    render(<AppsList apps={[]} />)
    expect(screen.getByText('No installed applications.')).toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('keeps a long display name and description fully visible, not truncated', () => {
    const longName = 'Property management and rental accounting workspace'
    const longDescription =
      'A very long description of everything this installed application can do for the workspace team.'
    render(
      <AppsList apps={[{ name: 'pm', display_name: longName, description: longDescription }]} />,
    )
    expect(screen.getByText(longName)).toBeInTheDocument()
    expect(screen.getByText(longDescription)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: new RegExp(longName) })).toHaveAttribute(
      'href',
      '/app/settings/apps/pm',
    )
  })
})
