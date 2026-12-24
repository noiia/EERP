import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { DisplayMode } from '../api/view-fields'
import { DEFAULT_PALETTE, LEGACY_DEFAULT_PALETTE, type BrandColorKey, type ThemePalette } from './palette'
import { layout } from './tokens'

// Cross-cutting UI state, persisted to localStorage so preferences survive reloads.
// Pure interaction state — no data, no session secrets. The theme palette lives here
// (not on the server) because it is a per-user UI preference; `buildAppTheme` turns it
// into the MUI theme the shell's <AppThemeProvider> applies (CONVENTIONS.md — the
// client owns cross-cutting UI: theme, sidebar, last route).

export type ThemeMode = 'light' | 'dark'

/** ERP rendering style: 'pretty' adds animations and shadows, 'performance'
 * strips every transition/animation/shadow. ERP-only — the public site ignores it. */
export type UiStyle = 'pretty' | 'performance'

export type LegendPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
export interface LegendPrefs { position: LegendPosition; collapsed: boolean; showAll: boolean }

export interface UiState {
  theme: ThemeMode
  uiStyle: UiStyle
  /** Brand colors driving the MUI theme; user-editable in Settings → Appearance. */
  palette: ThemePalette
  sidebarOpen: boolean
  lastRoute: string | null
  /** The list view display-mode switcher's last choice, per entity (List by
   * default — docs/roadmaps/list-view-modes.md). Purely a UI preference, so it
   * lives here rather than as server state. */
  viewMode: Record<string, DisplayMode>
  /** The Kanban swimlanes toggle's last choice, per entity (docs/roadmaps/
   * list-view-modes.md) — a per-user UI preference, off by default. */
  swimlanes: Record<string, boolean>
  /** The form chatter panel's drag-resized width (px), shared across every
   * entity — a per-user layout preference, not per-entity like viewMode. */
  chatterWidth: number
  /** RACI matrix person columns' drag-resized widths (px), by user id; absent = fit the name. */
  raciColumnWidths: Record<string, number>
  /** Diagram legend panel: its corner, folded state and "Show all" choice, shared by every diagram. */
  legend: LegendPrefs
  setLegend: (patch: Partial<LegendPrefs>) => void
  /** Project zones (ADR-050) hidden from the Gantt, roadmap and PERT. */
  zonesHidden: boolean
  setZonesHidden: (hidden: boolean) => void
  /** The critical path overlay (Gantt, PERT, WBS, PBS): shown, everything off the path
   * dimmed, and which tasks the lists keep. Per user, every project alike. */
  criticalPath: CriticalPathPrefs
  setCriticalPath: (patch: Partial<CriticalPathPrefs>) => void
  setTheme: (theme: ThemeMode) => void
  setUiStyle: (uiStyle: UiStyle) => void
  /** Override a single brand color (live theming). */
  setPaletteColor: (key: BrandColorKey, value: string) => void
  /** Replace the whole palette at once. */
  setPalette: (palette: ThemePalette) => void
  /** Restore the default brand palette. */
  resetPalette: () => void
  toggleSidebar: () => void
  setSidebar: (open: boolean) => void
  setLastRoute: (route: string | null) => void
  setViewMode: (entity: string, mode: DisplayMode) => void
  setSwimlanes: (entity: string, on: boolean) => void
  setChatterWidth: (width: number) => void
  /** null forgets the width (the column fits its name again). */
  setRaciColumnWidth: (userId: string, width: number | null) => void
}

/** all = every task; critical = critical only; near = critical and near-critical. */
export type CriticalFilter = 'all' | 'critical' | 'near'
export interface CriticalPathPrefs { show: boolean; dim: boolean; filter: CriticalFilter }

export const useUiStore = create<UiState>()(
  persist(
    (set) => ({
      theme: 'light',
      uiStyle: 'pretty',
      palette: DEFAULT_PALETTE,
      sidebarOpen: true,
      lastRoute: null,
      viewMode: {},
      swimlanes: {},
      chatterWidth: layout.chatterWidthDefault,
      raciColumnWidths: {},
      legend: { position: 'bottom-left', collapsed: false, showAll: false },
      setLegend: (patch) => set((state) => ({ legend: { ...state.legend, ...patch } })),
      zonesHidden: false,
      setZonesHidden: (zonesHidden) => set({ zonesHidden }),
      criticalPath: { show: false, dim: false, filter: 'all' },
      setCriticalPath: (patch) => set((state) => ({ criticalPath: { ...state.criticalPath, ...patch } })),
      setTheme: (theme) => set({ theme }),
      setUiStyle: (uiStyle) => set({ uiStyle }),
      setPaletteColor: (key, value) =>
        set((state) => ({ palette: { ...state.palette, [key]: value } })),
      setPalette: (palette) => set({ palette }),
      resetPalette: () => set({ palette: DEFAULT_PALETTE }),
      toggleSidebar: () => set((state) => ({ sidebarOpen: !state.sidebarOpen })),
      setSidebar: (sidebarOpen) => set({ sidebarOpen }),
      setLastRoute: (lastRoute) => set({ lastRoute }),
      setViewMode: (entity, mode) =>
        set((state) => ({ viewMode: { ...state.viewMode, [entity]: mode } })),
      setSwimlanes: (entity, on) =>
        set((state) => ({ swimlanes: { ...state.swimlanes, [entity]: on } })),
      setChatterWidth: (chatterWidth) => set({ chatterWidth }),
      setRaciColumnWidth: (userId, width) =>
        set((state) => {
          const raciColumnWidths = { ...state.raciColumnWidths }
          if (width === null) delete raciColumnWidths[userId]
          else raciColumnWidths[userId] = width
          return { raciColumnWidths }
        }),
    }),
    {
      name: 'eerp-ui',
      version: 1,
      // Older persisted state (pre-palette) merges with no `palette` key; fall back to
      // the default so the theme always has a complete palette. A browser still holding
      // the previous default palette verbatim never picked it (it was only ever the
      // default), so it moves to the current one; any customized palette is kept.
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<UiState>
        const keepsLegacyDefault =
          saved.palette != null &&
          (Object.keys(LEGACY_DEFAULT_PALETTE) as BrandColorKey[]).every(
            (k) => saved.palette?.[k]?.toUpperCase() === LEGACY_DEFAULT_PALETTE[k],
          )
        return {
          ...current,
          ...saved,
          legend: { ...current.legend, ...(saved.legend ?? {}) },
          criticalPath: { ...current.criticalPath, ...(saved.criticalPath ?? {}) },
          palette: keepsLegacyDefault ? DEFAULT_PALETTE : { ...DEFAULT_PALETTE, ...(saved.palette ?? {}) },
        }
      },
    },
  ),
)
