import Avatar from '@mui/material/Avatar'
import Box from '@mui/material/Box'
import { useT } from '../i18n/translate'
import { usePresenceStore, type PresenceStatus } from './presence-store'

const PRESENCE_LABELS: Record<PresenceStatus, string> = {
  online: 'Online',
  busy: 'Busy',
  do_not_disturb: 'Do not disturb',
  absent: 'Absent',
  offline: 'Offline',
}

// The presence bubble: a small colored dot on an avatar's bottom-right
// corner, Teams' own presence palette (reused verbatim per the feature
// request — users already read these colors instinctively). Online/busy/
// do_not_disturb/absent render filled; offline renders hollow (border only),
// matching Teams' own "no fill" look for a genuinely offline contact.
// do_not_disturb additionally gets a small white bar (not an icon — no new
// icon dependency for one glyph) so it's distinguishable from busy at a
// glance, same as Teams' dash-in-the-dot.

const PRESENCE_COLORS: Record<PresenceStatus, string> = {
  online: '#6CBB58',
  busy: '#C4314B',
  do_not_disturb: '#C4314B',
  absent: '#FFAA44',
  offline: '#8A8886',
}

export function PresenceDot({
  status,
  size = 15,
  decorative = false,
}: {
  status: PresenceStatus
  size?: number
  /** A neighbouring text label already names the status (account menu);
   * hide the dot from assistive technology instead of doubling the name. */
  decorative?: boolean
}) {
  const t = useT()
  const hollow = status === 'offline'
  return (
    <Box
      {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': t(PRESENCE_LABELS[status]) })}
      sx={{
        width: size,
        height: size,
        borderRadius: '50%',
        boxSizing: 'border-box',
        bgcolor: hollow ? 'background.paper' : PRESENCE_COLORS[status],
        border: hollow ? `${Math.max(1.5, size / 6)}px solid ${PRESENCE_COLORS.offline}` : '2px solid',
        borderColor: hollow ? PRESENCE_COLORS.offline : 'background.paper',
        position: 'relative',
      }}
    >
      {status === 'do_not_disturb' && (
        <Box
          sx={{
            position: 'absolute',
            top: '50%',
            left: '20%',
            right: '20%',
            height: Math.max(1, size / 8),
            bgcolor: 'common.white',
            transform: 'translateY(-50%)',
            borderRadius: 1,
          }}
        />
      )}
    </Box>
  )
}

/**
 * The one reusable "avatar with a live presence bubble" primitive — every
 * consumer (top-bar UserMenu, chatter authors, the Users list) renders
 * through this rather than reimplementing the overlay. Subscribed live to
 * usePresenceStore, re-rendering on every push; an unknown/never-connected
 * user defaults to offline.
 */
export function AvatarWithPresence({
  userId,
  label,
  size = 32,
  src,
}: {
  userId: string
  /** Used for the fallback initial letter when no picture is wired up. */
  label?: string
  size?: number
  /** Photo URL (avatarUrl); the initial shows when absent or failing to load. */
  src?: string
}) {
  const status = usePresenceStore((s) => s.statuses[userId] ?? 'offline')
  const initial = (label ?? '').trim().charAt(0).toUpperCase() || '?'
  const dotSize = Math.max(12, Math.round(size * 0.32) + 5)

  return (
    <Box sx={{ position: 'relative', width: size, height: size, flexShrink: 0 }}>
      <Avatar src={src} sx={{ width: size, height: size, bgcolor: 'primary.main', fontSize: size * 0.4 }}>
        {initial}
      </Avatar>
      <Box sx={{ position: 'absolute', bottom: -1, right: -1 }}>
        <PresenceDot status={status} size={dotSize} />
      </Box>
    </Box>
  )
}
