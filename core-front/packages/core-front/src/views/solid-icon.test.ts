import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { byPrefixAndName } from './icons'
import { solidIcon } from './solid-icon'

const MODULES_DIR = join(__dirname, '../../../../../core/modules')

describe('solidIcon', () => {
  it('resolves canonical Font Awesome 7 names', () => {
    expect(solidIcon('cart-shopping')?.iconName).toBe('cart-shopping')
  })

  it('resolves common Font Awesome 5 aliases', () => {
    expect(solidIcon('shopping-cart')?.iconName).toBe('cart-shopping')
    expect(solidIcon('cog')?.iconName).toBe('gear')
    expect(solidIcon('search')?.iconName).toBe('magnifying-glass')
    expect(solidIcon('edit')?.iconName).toBe('pen')
    expect(solidIcon('times')?.iconName).toBe('xmark')
  })

  it('returns undefined for unknown or missing icon names', () => {
    expect(solidIcon('not-a-real-icon')).toBeUndefined()
    expect(solidIcon(undefined)).toBeUndefined()
  })
})

describe('module manifests', () => {
  const modules = readdirSync(MODULES_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(MODULES_DIR, entry.name, 'module.json')))
    .map((entry) => entry.name)
    .sort()

  it.each(modules)('core/modules/%s/module.json defines a valid menu_icon', (name) => {
    const raw = readFileSync(join(MODULES_DIR, name, 'module.json'), 'utf8')
    const manifest = JSON.parse(raw) as { menu_icon?: string }
    expect(typeof manifest.menu_icon).toBe('string')
    expect(manifest.menu_icon?.length).toBeGreaterThan(0)
    expect(solidIcon(manifest.menu_icon)).toBeDefined()
  })
})

describe('byPrefixAndName.fas client registry', () => {
  const requiredIcons = [
    'sliders',
    'language',
    'cubes',
    'users',
    'key',
    'shield-halved',
    'scale-balanced',
    'envelope',
    'code',
    'database',
    'coins',
    'robot',
    'paper-plane',
    'cart-shopping',
    'credit-card',
    'flask',
    'building-columns',
    'puzzle-piece',
    'arrow-up',
    'arrow-down',
    'file-invoice-dollar',
    'handshake',
    'list-check',
    'warehouse',
  ]

  it.each(requiredIcons)('includes %s', (name) => {
    expect(byPrefixAndName.fas[name]?.iconName).toBe(name)
  })
})
