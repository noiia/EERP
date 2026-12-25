import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { CatalogRenderer } from './catalog-renderer'
import type { ViewDescriptor } from './descriptor'
import { byPrefixAndName, type IconDefinition } from './icons'
import { useRecentlyChangedStore } from './recently-changed-store'

// Catalog rows navigate to a record's form via the App Router, exactly like
// TreeRenderer's flat rows (renderers.test.tsx).
const pushMock = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
}))

interface ModuleRecord {
  id: string
  icon?: string | IconDefinition
  display_name: string
  description?: string
}

const descriptor: ViewDescriptor<ModuleRecord> = {
  entity: 'modules',
  viewType: 'catalog',
  fields: [
    { name: 'icon', label: 'Icon', type: 'text' },
    { name: 'display_name', label: 'Display name', type: 'text' },
    { name: 'description', label: 'Description', type: 'text' },
  ],
  catalog: { icon: 'icon', title: 'display_name', subtitle: 'description' },
  formPath: '/appstore/:id',
}

beforeEach(() => {
  pushMock.mockClear()
  useRecentlyChangedStore.setState({ ids: new Set() })
})

describe('CatalogRenderer', () => {
  it('renders rowAction beside each row, clicking it without navigating', () => {
    const onAction = vi.fn()
    render(
      <CatalogRenderer
        descriptor={descriptor}
        initialData={[{ id: 'crm', display_name: 'CRM' }]}
        rowAction={(r) => <button onClick={onAction}>{`toggle ${r.id}`}</button>}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'toggle crm' }))
    expect(onAction).toHaveBeenCalled()
    expect(pushMock).not.toHaveBeenCalled()
  })

  it('keeps the row action outside the row button so it never opens the record', () => {
    const onAction = vi.fn()
    render(
      <CatalogRenderer
        descriptor={descriptor}
        initialData={[{ id: 'crm', display_name: 'CRM' }]}
        rowAction={(r) => <button onClick={onAction}>{`toggle ${r.id}`}</button>}
      />,
    )
    const action = screen.getByRole('button', { name: 'toggle crm' })
    const rowButton = screen.getByRole('button', { name: /CRM/ })
    expect(rowButton.contains(action)).toBe(false)
    fireEvent.click(action)
    expect(onAction).toHaveBeenCalledTimes(1)
    expect(pushMock).not.toHaveBeenCalled()
    fireEvent.click(rowButton)
    expect(pushMock).toHaveBeenCalledWith('/app/appstore/crm')
  })

  it('renders one row per record with its title and subtitle values', () => {
    render(
      <CatalogRenderer
        descriptor={descriptor}
        initialData={[
          { id: 'crm', icon: '📇', display_name: 'CRM', description: 'CRM core module' },
          { id: 'contact', icon: '👤', display_name: 'Contact', description: 'Contact core module' },
        ]}
      />,
    )
    expect(screen.getByText('CRM')).toBeInTheDocument()
    expect(screen.getByText('CRM core module')).toBeInTheDocument()
    expect(screen.getByText('Contact')).toBeInTheDocument()
    expect(screen.getByText('Contact core module')).toBeInTheDocument()
    // The icon value renders as-is (an emoji, in this fixture).
    expect(screen.getByText('📇')).toBeInTheDocument()
  })

  it('renders an FA7 SVG icon for an IconDefinition or built-in FA7 icon name', () => {
    const { container } = render(
      <CatalogRenderer
        descriptor={descriptor}
        initialData={[
          {
            id: 'auth',
            icon: byPrefixAndName.fas['shield-halved'],
            display_name: 'Accounts',
            description: 'Auth module',
          },
          {
            id: 'appstore',
            icon: 'puzzle-piece',
            display_name: 'App Store',
            description: 'Store module',
          },
        ]}
      />,
    )
    expect(container.querySelector('svg[data-icon="shield-halved"]')).toBeInTheDocument()
    expect(container.querySelector('svg[data-icon="puzzle-piece"]')).toBeInTheDocument()
  })

  it('falls back to the cubes icon instead of a letter avatar when the record has no icon value', () => {
    const { container } = render(
      <CatalogRenderer
        descriptor={descriptor}
        initialData={[{ id: 'crm', display_name: 'CRM', description: 'CRM core module' }]}
      />,
    )
    expect(container.querySelector('svg[data-icon="cubes"]')).toBeInTheDocument()
    expect(screen.queryByText('C')).not.toBeInTheDocument()
  })

  it('falls back to the cubes icon instead of crashing on a malformed icon object', () => {
    const { container } = render(
      <CatalogRenderer
        descriptor={descriptor}
        initialData={[
          {
            id: 'broken',
            icon: { iconName: 'foo' } as unknown as IconDefinition,
            display_name: 'Broken',
            description: 'Malformed icon',
          },
          {
            id: 'bad-data',
            icon: { prefix: 'fas', iconName: 'foo', icon: 'not-an-array' } as unknown as IconDefinition,
            display_name: 'Bad data',
          },
        ]}
      />,
    )
    expect(container.querySelectorAll('svg[data-icon="cubes"]')).toHaveLength(2)
  })

  it('clicking a row navigates to formPath with :id replaced by the record id', () => {
    render(
      <CatalogRenderer
        descriptor={descriptor}
        initialData={[{ id: 'crm', display_name: 'CRM', description: 'CRM core module' }]}
      />,
    )
    screen.getByText('CRM').click()
    expect(pushMock).toHaveBeenCalledWith('/app/appstore/crm')
  })

  it('does not navigate when the descriptor declares no formPath', () => {
    render(
      <CatalogRenderer
        descriptor={{ ...descriptor, formPath: undefined }}
        initialData={[{ id: 'crm', display_name: 'CRM' }]}
      />,
    )
    screen.getByText('CRM').click()
    expect(pushMock).not.toHaveBeenCalled()
  })

  it('renders no subtitle line when the record has none', () => {
    render(
      <CatalogRenderer descriptor={descriptor} initialData={[{ id: 'crm', display_name: 'CRM' }]} />,
    )
    expect(screen.getByText('CRM')).toBeInTheDocument()
    expect(screen.queryByText('undefined')).not.toBeInTheDocument()
  })

  it('shows an empty state with zero records', () => {
    render(<CatalogRenderer descriptor={descriptor} initialData={[]} />)
    expect(screen.getByText('No entries.')).toBeInTheDocument()
  })

  it('badges a row whose id was marked recently changed', () => {
    useRecentlyChangedStore.setState({ ids: new Set(['crm']) })
    render(
      <CatalogRenderer
        descriptor={descriptor}
        initialData={[
          { id: 'crm', display_name: 'CRM', description: 'CRM core module' },
          { id: 'contact', display_name: 'Contact', description: 'Contact core module' },
        ]}
      />,
    )
    expect(screen.getByText('Updated')).toBeInTheDocument()
  })

  it('badges no row when nothing was recently changed', () => {
    render(
      <CatalogRenderer
        descriptor={descriptor}
        initialData={[{ id: 'crm', display_name: 'CRM', description: 'CRM core module' }]}
      />,
    )
    expect(screen.queryByText('Updated')).not.toBeInTheDocument()
  })
})
