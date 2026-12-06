'use client'
import type { ReactNode } from 'react'
import Box from '@mui/material/Box'
import Card from '@mui/material/Card'
import CardActionArea from '@mui/material/CardActionArea'
import Container from '@mui/material/Container'
import Typography from '@mui/material/Typography'
import {
  byPrefixAndName,
  erpPath,
  FontAwesomeIcon,
  IntentLink,
  layout,
  useGraphPalette,
  useT,
  type IconDefinition,
  type MenuModule,
} from '@eerp/core-front'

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
}

const mobileMediaQuery = `@media (min-width:${layout.mobileBreakpoint}px)` as const

/** Tile side (px): compact below `layout.mobileBreakpoint` (two fit side by side on a
 * phone), the classic square at/above it. The whole tile is the tap target either way. */
const TILE_SIZE_COMPACT = 120
const TILE_SIZE_DEFAULT = 100

/** The tile icon's color: the module's `menu_color` when it is a valid `#rrggbb`,
 * else a palette entry picked by a hash of the module name — stable across renders,
 * builds and module order. */
export function menuIconColor(name: string, color: string | undefined, palette: readonly string[]): string {
  if (color && /^#[0-9a-fA-F]{6}$/.test(color)) return color
  let hash = 0
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return palette[hash % palette.length]!
}

/** "crm" -> "Crm" — a readable label from a slug. */
function titleize(slug: string): string {
  return slug
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

/**
 * A square link tile: the icon when one is given, else a monogram (the label's first
 * letter) so a tile is never blank, plus the label — both always inside the tile at
 * every size, icon/label sized down to actually fit the compact 75px phone tier.
 */
function MenuTile({ href, label, icon, color }: { href: string; label: string; icon?: ReactNode; color: string }) {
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
          <Box component="span" aria-hidden sx={{ color, fontSize: '2em', lineHeight: 1, display: 'flex' }}>
            {icon}
          </Box>
        ) : (
          <Typography
            aria-hidden
            variant="h3"
            component="span"
            sx={{ color, lineHeight: 1, fontSize: '2.2rem', [mobileMediaQuery]: { fontSize: '2.5rem' } }}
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

export default function Menu({ menu, icons = {} }: MenuProps) {
  // Tile labels are the module's display_name (module.json), falling back to a
  // titleized module name when absent — either way a msgid like any other
  // string, so a module can localize its tile by translating it in its .po.
  const t = useT()
  const palette = useGraphPalette().categorical
  return (
    <Container maxWidth={false} sx={{ py: 6 }}>
      {menu.length === 0 ? (
        <Typography color="text.secondary" sx={{ mb: 4 }}>
          {t('No applications are available for your account.')}
        </Typography>
      ) : null}

      {/* The tile board. At/above layout.mobileBreakpoint: lines of square tiles — the
          row spans 2/3 of the screen, is centered, tiles separated by 70px (wrapping
          into further lines). Below it: a fixed two-column grid of the compact 75px
          tiles — two sit side by side on a phone, wrapping into further rows. */}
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
        {menu.map((module) => {
          const iconDef = icons[module.name]
          return (
            <MenuTile
              key={module.name}
              href={module.routes[0].path + (module.routes[0].descriptor.navQuery ?? '')}
              label={t(module.displayName || titleize(module.name))}
              icon={iconDef ? <FontAwesomeIcon icon={iconDef} /> : undefined}
              color={menuIconColor(module.name, module.color, palette)}
            />
          )
        })}
        {/* Settings is a built-in shell application, always available. */}
        <MenuTile
          href="/settings"
          label={t('Settings')}
          icon={<FontAwesomeIcon icon={byPrefixAndName.fas['gear']} />}
          color={menuIconColor('settings', undefined, palette)}
        />
      </Box>
    </Container>
  )
}
