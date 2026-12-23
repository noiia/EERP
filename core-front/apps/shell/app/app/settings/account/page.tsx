import Container from '@mui/material/Container'
import { hasPermission } from '@eerp/core-front'
import { getEffectivePermissions, requireAuth } from '@/lib/session'
import { getMyLocalePreferences } from '@/lib/preferences'
import { getMyEventFeed } from '@/lib/event-settings'
import AccountSettings from '@/components/AccountSettings'
import EventFeedSettings from '@/components/EventFeedSettings'
import AuthorizedApps from '@/components/AuthorizedApps'
import { listAuthorizedApps } from '@/lib/mcp-oauth'

// Settings → Account: the caller's own preferences (the display language) and,
// for staff who can read event sessions, their private events calendar feed.
// Auth-gated; the preference is server state on the user record, so the page reads
// it (plus the workspace default it may inherit) before rendering the client editor.
// The apps connected through MCP OAuth (ADR-043) follow, when OAuth is on.
export default async function AccountPage() {
  await requireAuth('/settings/account')
  const permissions = await getEffectivePermissions()
  const [feed, apps] = await Promise.all([
    hasPermission(permissions, 'event_session:event_session:read') ? getMyEventFeed() : null,
    listAuthorizedApps(),
  ])
  // One 720px column for the short account groups: each sibling Container
  // shares the same width so the sections line up on a single start edge.
  return (
    <>
      <AccountSettings preferences={await getMyLocalePreferences()} />
      {feed && (
        <Container maxWidth={false} sx={{ maxWidth: 720, width: '100%', pb: 6 }}>
          <EventFeedSettings enabled={feed.enabled} />
        </Container>
      )}
      {apps && (
        <Container maxWidth={false} sx={{ maxWidth: 720, width: '100%', pb: 6 }}>
          <AuthorizedApps apps={apps} />
        </Container>
      )}
    </>
  )
}
