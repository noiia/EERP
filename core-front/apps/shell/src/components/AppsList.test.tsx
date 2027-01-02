import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { byPrefixAndName } from '@eerp/core-front'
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

  it('renders an IconDefinition in a colored icon container when iconDef is given', () => {
    render(
      <AppsList
        apps={[
          {
            name: 'pos',
            display_name: 'Point of Sale',
            iconDef: byPrefixAndName.fas['cart-shopping'],
            color: '#d9534f',
          },
        ]}
      />,
    )
    const link = screen.getByRole('link', { name: /point of sale/i })
    const svg = link.querySelector('svg[data-icon="cart-shopping"]')
    expect(svg).toBeInTheDocument()
    expect(svg?.parentElement).toHaveStyle({ color: '#d9534f' })
  })

  it('renders an FA7 icon when icon matches a built-in name', () => {
    render(<AppsList apps={[{ name: 'base', display_name: 'Base', icon: 'sliders' }]} />)
    const link = screen.getByRole('link', { name: /base/i })
    expect(link.querySelector('svg[data-icon="sliders"]')).toBeInTheDocument()
  })

  it('falls back to the cubes icon instead of a single letter when no icon is given', () => {
    render(<AppsList apps={[{ name: 'crm', display_name: 'CRM' }]} />)
    const link = screen.getByRole('link', { name: /crm/i })
    expect(link.querySelector('svg[data-icon="cubes"]')).toBeInTheDocument()
    expect(screen.queryByText('C')).not.toBeInTheDocument()
  })

  it('preserves a custom non-FA icon string when explicitly passed', () => {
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
