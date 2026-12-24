'use client'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import Alert from '@mui/material/Alert'
import Autocomplete from '@mui/material/Autocomplete'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import CardActionArea from '@mui/material/CardActionArea'
import Container from '@mui/material/Container'
import Dialog from '@mui/material/Dialog'
import IconButton from '@mui/material/IconButton'
import List from '@mui/material/List'
import ListItem from '@mui/material/ListItem'
import ListItemText from '@mui/material/ListItemText'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import {
  byPrefixAndName,
  erpPath,
  FontAwesomeIcon,
  IntentLink,
  layout,
  trackSave,
  useGraphPalette,
  useT,
  translate,
  useI18nStore,
  type IconDefinition,
  type MenuModule,
} from '@eerp/core-front'
import { useRouter } from 'next/navigation'
import { setMyMenuOrder } from '@/lib/preferences'
import { titleize } from '@/lib/titleize'
import { useReorder } from '@/lib/use-reorder'
import { completeHome, searchHome, type HomeSearchEntry } from './home-search'

// The landing menu: one square tile per installed application. A Client Component
// because each tile uses MUI's `component={IntentLink}` (a function prop MUI can't receive
// across the RSC boundary). Purely presentational — no async, no data access,
// serializable props — so it stays trivially unit-testable; the page (page.tsx, a Server
// Component) resolves the session and feeds the registry menu here. Settings is appended
// as a built-in application (it lives in the shell, not the module registry), so it
// always has a tile.
//
// Responsive (docs/roadmaps/responsive-displays.md): at/above `layout.mobileBreakpoint`
// (768px) keeps the desktop look — 100×100 tiles, label inside, centered wrapping rows
// spanning 2/3 of the screen. Below it the board becomes a fixed TWO-COLUMN grid of
// compact 75×75 tiles (still label inside) — small enough that two sit side by side on
// a phone screen, rather than one oversized tile per row.
// All of it is CSS (`sx`'s raw `@media` key), no JS media queries.

export interface MenuProps {
  /** Installed modules with their navigable views, already permission-filtered. */
  menu: MenuModule[]
  /** Each module's tile icon (its `menu_icon`), keyed by module name — resolved on
   * the server (`solidIcon`) so the full icon set never ships to the browser. A
   * module missing here gets a monogram. */
  icons?: Record<string, IconDefinition>
  /** The caller's saved tile order (`menu_order`, module names, `settings` for the
   * Settings tile); empty or absent = module order. */
  order?: string[]
  /** Serializable home-search index built server-side (`page.tsx`); consumed by
   * the search Autocomplete. */
  searchEntries?: HomeSearchEntry[]
}

/** Tiles in the saved order: listed ids first in list order, then the others in their
 * own order (an app installed after the order was saved goes last); ids that match no
 * tile (an app removed or deactivated since) are ignored. */
export function orderTiles<T extends { id: string }>(tiles: T[], order: string[]): T[] {
  const rank = new Map(order.map((id, i) => [id, i]))
  const listed = tiles
    .filter((t) => rank.has(t.id))
    .sort((a, b) => rank.get(a.id)! - rank.get(b.id)!)
  return [...listed, ...tiles.filter((t) => !rank.has(t.id))]
}

interface Tile {
  id: string
  href: string
  label: string
  icon?: ReactNode
  color: string
}

const mobileMediaQuery = `@media (min-width:${layout.mobileBreakpoint}px)` as const

/** Tile side (px): compact below `layout.mobileBreakpoint` (two fit side by side on a
 * phone), the classic square at/above it. The whole tile is the tap target either way. */
const TILE_SIZE_COMPACT = 120
const TILE_SIZE_DEFAULT = 100

/** The tile icon's color: the module's `menu_color` when it is a valid `#rrggbb`,
 * else a palette entry picked by a hash of the module name — stable across renders,
 * builds and module order. */
export function menuIconColor(
  name: string,
  color: string | undefined,
  palette: readonly string[],
): string {
  if (color && /^#[0-9a-fA-F]{6}$/.test(color)) return color
  let hash = 0
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return palette[hash % palette.length]!
}

/**
 * A square link tile: the icon when one is given, else a monogram (the label's first
 * letter) so a tile is never blank, plus the label — both always inside the tile at
 * every size, icon/label sized down to actually fit the compact 75px phone tier.
 */
function MenuTile({
  href,
  label,
  icon,
  color,
}: {
  href: string
  label: string
  icon?: ReactNode
  color: string
}) {
  return (
    <Card
      variant="outlined"
      sx={{
        width: TILE_SIZE_COMPACT,
        height: TILE_SIZE_COMPACT,
        [mobileMediaQuery]: { width: TILE_SIZE_DEFAULT, height: TILE_SIZE_DEFAULT },
      }}
    >
      <CardActionArea
        component={IntentLink}
        href={erpPath(href)}
        sx={{
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 1,
          p: 2,
          [mobileMediaQuery]: { gap: 0.5, p: 1 },
          textAlign: 'center',
        }}
      >
        {/* The icon (or monogram) is drawn in the module's color at twice the size
            it had before (#88); no background behind it. */}
        {icon ? (
          <Box
            component="span"
            aria-hidden
            sx={{ color, fontSize: '2em', lineHeight: 1, display: 'flex' }}
          >
            {icon}
          </Box>
        ) : (
          <Typography
            aria-hidden
            variant="h3"
            component="span"
            sx={{
              color,
              lineHeight: 1,
              fontSize: '2.2rem',
              [mobileMediaQuery]: { fontSize: '2.5rem' },
            }}
          >
            {label.charAt(0).toUpperCase()}
          </Typography>
        )}
        <Typography
          variant="body1"
          sx={{ lineHeight: 1.2, fontSize: '1rem', [mobileMediaQuery]: { fontSize: '0.75rem' } }}
        >
          {label}
        </Typography>
      </CardActionArea>
    </Card>
  )
}

// Stable defaults: a fresh `{}`/`[]` per render would rebuild the tiles and reset the list forever.
const NO_ICONS: Record<string, IconDefinition> = {}
const NO_ORDER: string[] = []
const NO_SEARCH_ENTRIES: HomeSearchEntry[] = []
const GROUP_LABELS: Record<HomeSearchEntry['kind'], string> = {
  module: 'Applications',
  page: 'Pages',
  setting: 'Settings',
}

export default function Menu({
  menu,
  icons = NO_ICONS,
  order = NO_ORDER,
  searchEntries = NO_SEARCH_ENTRIES,
}: MenuProps) {
  const [inputValue, setInputValue] = useState('')
  const router = useRouter()
  // Tile labels are the module's display_name (module.json), falling back to a
  // titleized module name when absent — either way a msgid like any other
  // string, so a module can localize its tile by translating it in its .po.
  const t = useT()
  const palette = useGraphPalette().categorical
  // `base` builds the tiles and changes only on a reset: feeding each successful save back
  // in would snap the list to that save's order while later moves are still in flight.
  const [base, setBase] = useState(order)
  const [custom, setCustom] = useState(order.length > 0)
  const [reordering, setReordering] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  // Set only by arrows/pointer (MUI doesn't report its automatic first-row highlight),
  // cleared on every edit — so Tab falls back to the first result.
  const [highlighted, setHighlighted] = useState<HomeSearchEntry | null>(null)
  // Found by any enabled language's labels and aliases, and the source (English).
  const enabledLocales = useI18nStore((s) => s.enabledLocales)
  const searchLanguages = useMemo(
    () => [(s: string) => s, ...enabledLocales.map((l) => (s: string) => translate(l, s))],
    [enabledLocales],
  )
  const searchResults = searchOpen ? searchHome(inputValue, searchEntries, t, searchLanguages) : []
  const closeSearch = () => {
    setSearchOpen(false)
    setHighlighted(null)
    setInputValue('')
  }
  // The search stays hidden until the user types: a printable key anywhere on the
  // page (outside a text field, without a modifier) opens it seeded with that key.
  useEffect(() => {
    if (reordering || searchOpen || searchEntries.length === 0) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key.length !== 1 || e.key === ' ' || e.ctrlKey || e.metaKey || e.altKey) return
      const target = e.target as HTMLElement | null
      if (target?.closest?.('input, textarea, select, [contenteditable="true"]')) return
      e.preventDefault()
      setInputValue(e.key)
      setSearchOpen(true)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [reordering, searchOpen, searchEntries.length])
  const [error, setError] = useState('')
  const tiles = useMemo(() => {
    const all: Tile[] = menu.map((module) => {
      const iconDef = icons[module.name]
      return {
        id: module.name,
        href: module.routes[0].path + (module.routes[0].descriptor.navQuery ?? ''),
        label: t(module.displayName || titleize(module.name)),
        icon: iconDef ? <FontAwesomeIcon icon={iconDef} /> : undefined,
        color: menuIconColor(module.name, module.color, palette),
      }
    })
    // Settings is a built-in shell application, always available.
    all.push({
      id: 'settings',
      href: '/settings',
      label: t('Settings'),
      icon: <FontAwesomeIcon icon={byPrefixAndName.fas['gear']} />,
      color: menuIconColor('settings', undefined, palette),
    })
    return orderTiles(all, base)
  }, [menu, icons, base, t, palette])
  const save = async (ids: string[]) => {
    const result = await trackSave(() => setMyMenuOrder(ids))
    if (!result.ok) throw new Error(result.message)
    setError('')
    setCustom(ids.length > 0)
  }
  const fail = (e: unknown) =>
    setError(e instanceof Error && e.message ? e.message : t('The order could not be saved.'))
  const { list, itemProps, moveTo } = useReorder(tiles, save, fail, {
    prev: 'ArrowLeft',
    next: 'ArrowRight',
  })
  const reset = () => save([]).then(() => setBase([]), fail)

  return (
    <Container maxWidth={false} sx={{ py: 6 }}>
      {menu.length === 0 ? (
        <Typography color="text.secondary" sx={{ mb: 4 }}>
          {t('No applications are available for your account.')}
        </Typography>
      ) : null}
      {error && (
        <Alert severity="error" onClose={() => setError('')} sx={{ mb: 2 }}>
          {error}
        </Alert>
      )}
      {list.length > 1 && (
        <Stack direction="row" spacing={1} sx={{ mb: 2, justifyContent: 'flex-end' }}>
          {custom && (
            <Button size="small" onClick={reset}>
              {t('Reset order')}
            </Button>
          )}
          <Button size="small" onClick={() => setReordering(!reordering)}>
            {reordering ? t('Done') : t('Reorder')}
          </Button>
        </Stack>
      )}

      <Dialog
        open={searchOpen && !reordering}
        onClose={closeSearch}
        fullWidth
        maxWidth="sm"
        sx={{ '& .MuiDialog-container': { alignItems: 'flex-start' } }}
      >
        <Box sx={{ p: 1 }}>
          <Autocomplete
            open
            onClose={closeSearch}
            options={searchResults}
            filterOptions={(o) => o}
            autoHighlight
            onHighlightChange={(_, option) => setHighlighted(option)}
            // Tab completes the box from the highlighted result instead of leaving it.
            onKeyDown={(e) => {
              const target = highlighted ?? searchResults[0]
              if (e.key !== 'Tab' || e.shiftKey || !target) return
              e.preventDefault()
              setHighlighted(null)
              setInputValue(completeHome(inputValue, target, searchEntries, t))
            }}
            value={null}
            inputValue={inputValue}
            // Its mount-time 'reset' would wipe the key that opened the pop-up.
            onInputChange={(_, v, reason) => {
              if (reason === 'reset') return
              setHighlighted(null)
              setInputValue(v)
            }}
            onChange={(_, option) => {
              if (option) {
                router.push(erpPath(option.href))
                closeSearch()
              }
            }}
            groupBy={(o) => t(GROUP_LABELS[o.kind])}
            getOptionLabel={(o) => t(o.label)}
            isOptionEqualToValue={(a, b) => a.id === b.id}
            noOptionsText={t('No results')}
            renderOption={(props, option) => (
              <li {...props} key={option.id}>
                <ListItemText
                  primary={t(option.label)}
                  secondary={option.kind === 'module' ? undefined : t(option.moduleLabel)}
                />
              </li>
            )}
            renderInput={(params) => (
              <TextField
                {...params}
                autoFocus
                placeholder={t('Search applications, pages and settings…')}
                helperText={t('Type an application name followed by ":" to search inside it.')}
                slotProps={{
                  ...params.slotProps,
                  htmlInput: {
                    ...params.slotProps?.htmlInput,
                    'aria-label': t('Search applications, pages and settings…'),
                  },
                }}
              />
            )}
          />
        </Box>
      </Dialog>

      {reordering ? (
        // The touch-friendly way to reorder: native drag and drop doesn't work on most phones.
        <List sx={{ maxWidth: 420, mx: 'auto' }}>
          {list.map((tile, i) => (
            <ListItem
              key={tile.id}
              divider
              secondaryAction={
                <>
                  <IconButton
                    aria-label={t('Move up')}
                    disabled={i === 0}
                    onClick={() => moveTo(tile.id, i - 1)}
                  >
                    <FontAwesomeIcon icon={byPrefixAndName.fas['arrow-up']} />
                  </IconButton>
                  <IconButton
                    aria-label={t('Move down')}
                    disabled={i === list.length - 1}
                    onClick={() => moveTo(tile.id, i + 1)}
                  >
                    <FontAwesomeIcon icon={byPrefixAndName.fas['arrow-down']} />
                  </IconButton>
                </>
              }
            >
              <ListItemText primary={tile.label} />
            </ListItem>
          ))}
        </List>
      ) : (
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: `repeat(2, ${TILE_SIZE_COMPACT}px)`,
            justifyContent: 'center',
            gap: 5,
            width: '100%',
            [mobileMediaQuery]: {
              display: 'flex',
              flexDirection: 'row',
              flexWrap: 'wrap',
              alignItems: 'flex-start',
              justifyContent: 'flex-start',
              gap: '70px',
              width: '66.6667vw',
            },
            mx: 'auto',
          }}
        >
          {list.map((tile) => (
            // Drag a tile onto another, or Alt+Left/Right on a focused tile, to move it.
            <Box key={tile.id} {...itemProps(tile.id)}>
              <MenuTile href={tile.href} label={tile.label} icon={tile.icon} color={tile.color} />
            </Box>
          ))}
        </Box>
      )}
    </Container>
  )
}
