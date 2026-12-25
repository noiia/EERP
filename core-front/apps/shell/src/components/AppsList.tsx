'use client'
import Box from '@mui/material/Box'
import List from '@mui/material/List'
import ListItemButton from '@mui/material/ListItemButton'
import Typography from '@mui/material/Typography'
import {
  byPrefixAndName,
  erpPath,
  FontAwesomeIcon,
  IntentLink,
  useT,
  type IconDefinition,
} from '@eerp/core-front'

// The row list for Settings -> Apps. A CLIENT component specifically because
// `ListItemButton component={IntentLink}` passes the Link function as a prop into
// an MUI Client Component — only Server Actions ('use server') may cross the
// RSC boundary as functions, so this can't be rendered directly from the
// (Server Component) page, the way SettingsHub's own card grid needs 'use
// client' for the exact same `component={IntentLink}` reason.

export interface AppListRow {
  name: string
  display_name: string
  description?: string
  icon?: string
  iconDef?: IconDefinition
  color?: string
}

function AppRow({ m }: { m: AppListRow }) {
  const faIcon =
    m.iconDef ??
    (m.icon && Object.hasOwn(byPrefixAndName.fas, m.icon) ? byPrefixAndName.fas[m.icon] : undefined)
  return (
    <ListItemButton
      component={IntentLink}
      href={erpPath(`/settings/apps/${m.name}`)}
      divider
      sx={{ py: 1.5, px: 2, minHeight: 48, alignItems: 'flex-start' }}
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
          color: m.color ?? 'primary.main',
          fontSize: 16,
          lineHeight: 1,
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {faIcon ? (
          <FontAwesomeIcon icon={faIcon} />
        ) : m.icon ? (
          m.icon
        ) : (
          <FontAwesomeIcon icon={byPrefixAndName.fas['cubes']} />
        )}
      </Box>
      <Box sx={{ minWidth: 0, flex: 1 }}>
        <Typography sx={{ fontSize: 14, fontWeight: 700, overflowWrap: 'anywhere' }}>
          {m.display_name}
        </Typography>
        {m.description ? (
          <Typography sx={{ fontSize: 12, overflowWrap: 'anywhere' }} color="text.secondary">
            {m.description}
          </Typography>
        ) : null}
      </Box>
    </ListItemButton>
  )
}

export default function AppsList({ apps }: { apps: AppListRow[] }) {
  const t = useT()
  if (apps.length === 0) {
    return (
      <Typography color="text.secondary" sx={{ py: 3, overflowWrap: 'anywhere' }}>
        {t('No installed applications.')}
      </Typography>
    )
  }
  return (
    <List disablePadding>
      {apps.map((m) => (
        <AppRow key={m.name} m={m} />
      ))}
    </List>
  )
}
