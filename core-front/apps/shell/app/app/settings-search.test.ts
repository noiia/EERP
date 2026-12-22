import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { settingsSearchEntries } from './settings-search'

describe('settingsSearchEntries', () => {
  const entries = settingsSearchEntries()

  it('lists hub sections, website pages and panels as unique settings entries', () => {
    expect(entries.every((e) => e.kind === 'setting' && e.moduleName === 'settings')).toBe(true)
    expect(new Set(entries.map((e) => e.id)).size).toBe(entries.length)
    const find = (label: string) => entries.find((e) => e.label === label)
    expect(find('Translations')?.href).toBe('/settings/translations')
    expect(find('Routing')).toMatchObject({ href: '/settings/website/routing', moduleLabel: 'Website' })
    expect(find('Password policy')).toMatchObject({ href: '/settings/authentication', moduleLabel: 'Authentication' })
  })

  it('has a French translation for every label, context and keyword', () => {
    const po = readFileSync(join(__dirname, '../../i18n/fr.po'), 'utf8')
    const msgids = new Set(entries.flatMap((e) => [e.label, e.moduleLabel, e.keywords ?? e.label]))
    expect([...msgids].filter((m) => !po.includes(`msgid ${JSON.stringify(m)}\n`))).toEqual([])
  })
})
