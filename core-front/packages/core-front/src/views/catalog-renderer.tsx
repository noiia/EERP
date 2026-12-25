'use client'
import { useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { erpPath } from '../navigation'
import Box from '@mui/material/Box'
import Chip from '@mui/material/Chip'
import List from '@mui/material/List'
import ListItem from '@mui/material/ListItem'
import ListItemButton from '@mui/material/ListItemButton'
import Typography from '@mui/material/Typography'
import { useT } from '../i18n/translate'
import type { ViewDescriptor } from './descriptor'
import { byPrefixAndName, FontAwesomeIcon, type IconDefinition } from './icons'
import { useRecentlyChangedStore } from './recently-changed-store'
import { createEntityStore, useEntityRecords, type HasId } from './stores'

// viewType 'catalog' (docs/roadmaps/app-store.md, Phase 2): an icon/title/
// subtitle list — the App Store's own module listing is the first user, but
// nothing here is App-Store-specific; any future "directory of things"
// reuses it with zero entity-specific code. Reuses createEntityStore (a list
// fetch, the existing server loader path — no new loader) even though
// nothing here mutates the list; it's the same store shape every other
// entity view seeds from, and gives a future search/filter feature a home.

/**
 * One catalog row: 36px subtle rounded icon badge (`IconDefinition`, built-in
 * FA7 icon name, explicit custom string icon, or the `cubes` FA7 fallback) on
 * the left, title (14px/700) over subtitle (12px, text.secondary, single line
 * ellipsized) on the right. The whole row is the click target when `formPath`
 * is set — title/subtitle VALUES are record data, never translated (t() only
 * wraps developer-authored UI chrome, never a record's own field values).
 */
function CatalogRow({
  icon,
  title,
  subtitle,
  changed,
  onClick,
  action,
}: {
  icon: unknown
  title: string
  subtitle: string | undefined
  changed: boolean
  onClick?: () => void
  action?: ReactNode
}) {
  const t = useT()
  const candidate = icon && typeof icon === 'object' ? (icon as Record<string, unknown>) : undefined
  const iconDef =
    candidate &&
    typeof candidate.prefix === 'string' &&
    typeof candidate.iconName === 'string' &&
    Array.isArray(candidate.icon)
      ? (icon as IconDefinition)
      : typeof icon === 'string' && Object.hasOwn(byPrefixAndName.fas, icon)
        ? byPrefixAndName.fas[icon]
        : undefined
  const customIcon = !iconDef && typeof icon === 'string' && icon.length > 0 ? icon : undefined
  // The action sits beside the row's button (ListItem's secondaryAction), never
  // inside it: a control nested in a button is invalid and steals its clicks.
  return (
    <ListItem disablePadding divider secondaryAction={action}>
      <ListItemButton
        onClick={onClick}
        sx={{ py: 1.5, minHeight: 48, alignItems: 'flex-start', ...(action ? { pr: 10 } : {}) }}
      >
        <Box
          aria-hidden
          component="span"
          sx={{
            width: 36,
            height: 36,
            mr: 2,
            borderRadius: '6px',
            backgroundColor: (theme) => theme.erp?.subtle ?? theme.palette.action.hover,
            color: 'primary.main',
            fontSize: 16,
            lineHeight: 1,
            flexShrink: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {iconDef ? (
            <FontAwesomeIcon icon={iconDef} />
          ) : customIcon ? (
            customIcon
          ) : (
            <FontAwesomeIcon icon={byPrefixAndName.fas['cubes']} />
          )}
        </Box>
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Typography sx={{ fontSize: 14, fontWeight: 700 }} noWrap>
              {title}
            </Typography>
            {changed ? <Chip size="small" color="info" label={t('Updated')} /> : null}
          </Box>
          {subtitle ? (
            <Typography sx={{ fontSize: 12 }} color="text.secondary" noWrap>
              {subtitle}
            </Typography>
          ) : null}
        </Box>
      </ListItemButton>
    </ListItem>
  )
}

export interface CatalogRendererProps<T extends HasId> {
  descriptor: ViewDescriptor<T>
  initialData: T[]
  /** Optional control rendered at the end of each row (e.g. the App Store's
   * Active switch) — a host page's hook, never set by a descriptor. */
  rowAction?: (record: T) => ReactNode
}

export function CatalogRenderer<T extends HasId>({
  descriptor,
  initialData,
  rowAction,
}: CatalogRendererProps<T>) {
  const t = useT()
  const router = useRouter()
  const [store] = useState(() => createEntityStore(descriptor, initialData))
  const records = useEntityRecords(store)
  const recentlyChanged = useRecentlyChangedStore((s) => s.ids)
  const { catalog, formPath } = descriptor

  // validateCatalogDescriptor already guarantees this at registration for any
  // real module — defensive only (e.g. a hand-built fixture skipping it).
  if (!catalog) return null

  if (records.length === 0) {
    return (
      <Typography color="text.secondary" sx={{ py: 2 }}>
        {t('No entries.')}
      </Typography>
    )
  }

  return (
    <List disablePadding>
      {records.map((record) => {
        const row = record as unknown as Record<string, unknown>
        const title = String(row[catalog.title] ?? '')
        const subtitleValue = catalog.subtitle ? row[catalog.subtitle] : undefined
        const icon = catalog.icon ? row[catalog.icon] : undefined
        const onClick = formPath
          ? () => router.push(erpPath(formPath.replace(':id', record.id)))
          : undefined
        return (
          <CatalogRow
            key={record.id}
            icon={icon}
            title={title}
            subtitle={subtitleValue != null ? String(subtitleValue) : undefined}
            changed={recentlyChanged.has(record.id)}
            onClick={onClick}
            action={rowAction?.(record)}
          />
        )
      })}
    </List>
  )
}
