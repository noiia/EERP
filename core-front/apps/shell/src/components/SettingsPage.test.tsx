import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import SettingsPage from './SettingsPage'

describe('SettingsPage', () => {
  it('column caps a single-column form at 720px, centered, with no vertical padding of its own', () => {
    render(
      <SettingsPage variant="column">
        <p>form</p>
      </SettingsPage>,
    )
    const root = screen.getByText('form').parentElement
    expect(root).toHaveAttribute('data-settings-variant', 'column')
    expect(root).toHaveStyle({ maxWidth: '720px', width: '100%' })
    expect(root).toHaveStyle({ marginLeft: 'auto', marginRight: 'auto' })
  })

  it('hub caps hub/dashboard pages at 1080px, centered', () => {
    render(
      <SettingsPage variant="hub">
        <p>hub</p>
      </SettingsPage>,
    )
    const root = screen.getByText('hub').parentElement
    expect(root).toHaveAttribute('data-settings-variant', 'hub')
    expect(root).toHaveStyle({ maxWidth: '1080px', width: '100%' })
    expect(root).toHaveStyle({ marginLeft: 'auto', marginRight: 'auto' })
  })

  it('wide is full width by default, for tables, grids and multi-section layouts', () => {
    const { rerender } = render(
      <SettingsPage>
        <p>table</p>
      </SettingsPage>,
    )
    const root = screen.getByText('table').parentElement
    expect(root).toHaveAttribute('data-settings-variant', 'wide')
    expect(root).not.toHaveStyle({ maxWidth: '720px' })

    rerender(
      <SettingsPage variant="wide">
        <p>table</p>
      </SettingsPage>,
    )
    expect(screen.getByText('table').parentElement).toHaveAttribute('data-settings-variant', 'wide')
  })
})
