import { beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_PALETTE, LEGACY_DEFAULT_PALETTE, PREVIOUS_DEFAULT_PALETTE } from './palette'
import { useUiStore } from './ui-store'

describe('useUiStore palette', () => {
  beforeEach(() => {
    localStorage.removeItem('eerp-ui')
    useUiStore.getState().resetPalette()
    useUiStore.getState().setTheme('light')
  })

  it('defaults to the brand palette', () => {
    expect(useUiStore.getState().palette).toEqual(DEFAULT_PALETTE)
  })

  it('overrides a single brand color without touching the rest', () => {
    useUiStore.getState().setPaletteColor('goBlue', '#123456')
    const { palette } = useUiStore.getState()
    expect(palette.goBlue).toBe('#123456')
    expect(palette.deepOcean).toBe(DEFAULT_PALETTE.deepOcean)
  })

  it('resets to defaults', () => {
    useUiStore.getState().setPaletteColor('goBlue', '#123456')
    useUiStore.getState().resetPalette()
    expect(useUiStore.getState().palette).toEqual(DEFAULT_PALETTE)
  })

  it('upgrades a browser still on the previous default palette, keeps a customized one', async () => {
    const stored = (palette: object) =>
      localStorage.setItem('eerp-ui', JSON.stringify({ state: { palette }, version: 1 }))

    stored({ ...LEGACY_DEFAULT_PALETTE, goBlue: LEGACY_DEFAULT_PALETTE.goBlue.toLowerCase() })
    await useUiStore.persist.rehydrate()
    expect(useUiStore.getState().palette).toEqual(DEFAULT_PALETTE)

    stored({ ...LEGACY_DEFAULT_PALETTE, goBlue: '#123456' })
    await useUiStore.persist.rehydrate()
    expect(useUiStore.getState().palette).toEqual({ ...LEGACY_DEFAULT_PALETTE, goBlue: '#123456' })
    localStorage.removeItem('eerp-ui')
  })

  it.each([
    ['the slate/cyan legacy default', LEGACY_DEFAULT_PALETTE],
    ['the indigo previous default', PREVIOUS_DEFAULT_PALETTE],
  ])('upgrades a complete lowercase %s on rehydration', async (_label, old) => {
    const lowercase = Object.fromEntries(
      Object.entries(old).map(([k, v]) => [k, v.toLowerCase()]),
    )
    localStorage.setItem('eerp-ui', JSON.stringify({ state: { palette: lowercase }, version: 1 }))
    await useUiStore.persist.rehydrate()
    expect(useUiStore.getState().palette).toEqual(DEFAULT_PALETTE)
    localStorage.removeItem('eerp-ui')
  })

  it.each([
    ['the slate/cyan legacy default', LEGACY_DEFAULT_PALETTE],
    ['the indigo previous default', PREVIOUS_DEFAULT_PALETTE],
  ])('keeps one edited color on rehydration of %s instead of upgrading the whole palette', async (_label, old) => {
    const custom = { ...old, goBlue: '#123456' }
    localStorage.setItem('eerp-ui', JSON.stringify({ state: { palette: custom }, version: 1 }))
    await useUiStore.persist.rehydrate()
    expect(useUiStore.getState().palette).toEqual(custom)
    localStorage.removeItem('eerp-ui')
  })

  it('fills missing palette keys with the new defaults on rehydration', async () => {
    localStorage.setItem(
      'eerp-ui',
      JSON.stringify({ state: { palette: { goBlue: '#123456' } }, version: 1 }),
    )
    await useUiStore.persist.rehydrate()
    expect(useUiStore.getState().palette).toEqual({ ...DEFAULT_PALETTE, goBlue: '#123456' })
    localStorage.removeItem('eerp-ui')
  })

  it('rehydrating a legacy palette leaves untouched view preferences alone', async () => {
    localStorage.setItem(
      'eerp-ui',
      JSON.stringify({
        state: {
          palette: LEGACY_DEFAULT_PALETTE,
          theme: 'dark',
          sidebarOpen: false,
          viewMode: { crm: 'kanban' },
          swimlanes: { crm: true },
          chatterWidth: 420,
          legend: { position: 'top-right', collapsed: true, showAll: true },
          criticalPath: { show: true, dim: true, filter: 'near' },
        },
        version: 1,
      }),
    )
    await useUiStore.persist.rehydrate()
    const state = useUiStore.getState()
    expect(state.palette).toEqual(DEFAULT_PALETTE)
    expect(state.theme).toBe('dark')
    expect(state.sidebarOpen).toBe(false)
    expect(state.viewMode).toEqual({ crm: 'kanban' })
    expect(state.swimlanes).toEqual({ crm: true })
    expect(state.chatterWidth).toBe(420)
    expect(state.legend).toEqual({ position: 'top-right', collapsed: true, showAll: true })
    expect(state.criticalPath).toEqual({ show: true, dim: true, filter: 'near' })
    localStorage.removeItem('eerp-ui')
  })

  it('toggles theme mode', () => {
    useUiStore.getState().setTheme('dark')
    expect(useUiStore.getState().theme).toBe('dark')
  })
})

describe('useUiStore raciColumnWidths', () => {
  beforeEach(() => {
    localStorage.removeItem('eerp-ui')
    useUiStore.setState({ raciColumnWidths: {} })
  })

  it('keeps a resized width keyed by user id and restores it from persisted state on reload', async () => {
    useUiStore.getState().setRaciColumnWidth('u2', 180)
    useUiStore.getState().setRaciColumnWidth('m1', 96)
    expect(useUiStore.getState().raciColumnWidths).toEqual({ u2: 180, m1: 96 })
    const stored = JSON.parse(localStorage.getItem('eerp-ui') ?? '{}') as { state?: { raciColumnWidths?: Record<string, number> } }
    expect(stored.state?.raciColumnWidths).toEqual({ u2: 180, m1: 96 })

    // Reset in memory, then seed storage as a previous session left it
    // (after the reset, so its persist write cannot overwrite the seed).
    useUiStore.setState({ raciColumnWidths: {} })
    localStorage.setItem('eerp-ui', JSON.stringify({ state: { raciColumnWidths: { u2: 180, m1: 96 } }, version: 1 }))
    await useUiStore.persist.rehydrate()
    expect(useUiStore.getState().raciColumnWidths).toEqual({ u2: 180, m1: 96 })
    localStorage.removeItem('eerp-ui')
  })

  it('forgets a width when reset, so the column fits its name again', () => {
    useUiStore.getState().setRaciColumnWidth('u2', 180)
    useUiStore.getState().setRaciColumnWidth('u2', null)
    expect(useUiStore.getState().raciColumnWidths).toEqual({})
  })
})

describe('useUiStore viewMode', () => {
  beforeEach(() => {
    useUiStore.setState({ viewMode: {}, swimlanes: {} })
  })

  it('defaults to no stored mode per entity', () => {
    expect(useUiStore.getState().viewMode).toEqual({})
  })

  it('sets a mode for one entity without touching others', () => {
    useUiStore.getState().setViewMode('crm', 'kanban')
    useUiStore.getState().setViewMode('contact', 'calendar')
    expect(useUiStore.getState().viewMode).toEqual({ crm: 'kanban', contact: 'calendar' })
  })

  it('overwrites a previously set mode for the same entity', () => {
    useUiStore.getState().setViewMode('crm', 'kanban')
    useUiStore.getState().setViewMode('crm', 'graph')
    expect(useUiStore.getState().viewMode.crm).toBe('graph')
  })
})
