'use client'
import { useEffect, useMemo, useState, type MouseEvent } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import AppBar from '@mui/material/AppBar'
import Box from '@mui/material/Box'
import Breadcrumbs from '@mui/material/Breadcrumbs'
import Divider from '@mui/material/Divider'
import IconButton from '@mui/material/IconButton'
import ListItemIcon from '@mui/material/ListItemIcon'
import ListItemText from '@mui/material/ListItemText'
import MuiLink from '@mui/material/Link'
import Menu from '@mui/material/Menu'
import MenuItem from '@mui/material/MenuItem'
import Toolbar from '@mui/material/Toolbar'
import Tooltip from '@mui/material/Tooltip'
import Typography from '@mui/material/Typography'
import useMediaQuery from '@mui/material/useMediaQuery'
import {
  AppHeaderMenuBar,
  AvatarWithPresence,
  avatarUrl,
  byPrefixAndName,
  ERP_BASE,
  erpPath,
  FontAwesomeIcon,
  IntentLink,
  layout,
  moduleRegistry,
  nextBreadcrumbTrail,
  withTeamsRoot,
  PresenceDot,
  setPresenceStatus,
  useBreadcrumbStore,
  useDocumentTitle,
  usePresenceStore,
  useRecordLabelStore,
  useSessionStore,
  useT,
  type Crumb,
  type Identity,
  type ModuleHeaderMenus,
} from '@eerp/core-front'
import { authBffUrl } from '@/lib/auth-url'
import { setActiveCompany, type CompanyRecord } from '@/lib/company'
import { CompanyLogo } from './CompanyLogo'
import { NotificationBell } from './NotificationBell'

// The one 48 px bar geometry (DESIGN.md `spacing.bar`): the fixed AppBar and
// its hidden flow spacer share this exact sx so the spacer can never drift
// from the bar. Horizontal padding is the page inset: 12 px below 600,
// 16 px from 600, 24 px from 1200.
const barToolbarSx = {
  height: 48,
  minHeight: 48,
  px: { xs: '12px', sm: '16px', lg: '24px' },
} as const

// The persistent application top bar (shell chrome). Shown on every authenticated route:
// left = the module breadcrumb (fil d'Ariane) derived from the path, rooted at the menu;
// right = the signed-in user's avatar with a dropdown (Settings, Logout). A Client
// Component because it reads the current path and drives the logout flow. Hidden on the
// login page and whenever there is no session.

/** "crm" -> "Crm", "/crm/contacts" -> "Contacts". */
function titleize(slug: string): string {
  return slug
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

/**
 * Per-segment label overrides — for the rare path segment whose tile/page was
 * renamed without renaming the URL slug (SettingsHub.tsx's Appearance ->
 * "Global settings" tile keeps the stable /settings/appearance path on
 * purpose, so titleize()'s pure slug->title mapping never sees the rename).
 * `propertymanagement` is a different case of the same problem: the module
 * FOLDER/package name has no word separator at all (the scaffolding tool's
 * name regex forbids underscores there — module.go's own doc comment), so
 * titleize() can't split it into "Property Management" the way it splits
 * hyphenated slugs like "product-variant" — this restores the word break
 * titleize() would have produced on its own, matching module.json's
 * display_name (the landing-menu tile's own label).
 */
const SEGMENT_LABEL_OVERRIDES: Record<string, string> = {
  appearance: 'Global settings',
  propertymanagement: 'Property Management',
}

/**
 * The CURRENT pathname's own breadcrumb crumb — ONE crumb, never an ancestor
 * chain inferred from the URL's path segments. The breadcrumb TRAIL
 * (breadcrumb-store.ts) is what accumulates multiple crumbs, one per page
 * the user actually navigated through; this only decides what the page at
 * `pathname` itself should be called. That split is what keeps a page
 * reached directly — e.g. clicking a row inside an unrelated record's
 * embedded relation grid, never visiting that record's own list — from
 * getting a synthetic "List" (or any other) ancestor spliced in for a page
 * the user never actually passed through. `null` on the menu root itself
 * (nothing to show — PathBreadcrumbs renders the root "Menu" crumb instead).
 */
function crumbForPath(pathname: string, t: (msgid: string) => string): Crumb | null {
  const segments = pathname.split('/').filter(Boolean)
  if (segments.length === 0) return null

  // "Settings > Apps > <module>" is three URL segments of internal path
  // structure that read as noise once the user arrived here from an
  // unrelated app or record — collapse it to the ONE crumb that actually
  // names the page: the module's own Configuration screen. The module's
  // display name is DATA (module.json's display_name, e.g. "CRM"), so — like
  // a record's own name — it skips t(); only "Configuration" is a real
  // translatable msgid.
  if (segments.length === 3 && segments[0] === 'settings' && segments[1] === 'apps') {
    const moduleName = segments[2]
    const displayName = moduleRegistry.displayNameFor(moduleName) ?? titleize(moduleName)
    return { label: `${t('Configuration')} (${displayName})`, href: pathname }
  }

  const lastSegment = segments[segments.length - 1]

  // Already on a list page ("/<module>/list", "/sale/quote/list", ...): the
  // view's own segment never got its own real page anyway (CRM's form is
  // '/crm/:id', a sibling of '/crm/list', not nested under it), so fold it
  // into ONE crumb ("Quote - List") instead of a dead-link "Quote" ancestor.
  // Each half is translated separately before joining, so a locale's "List"
  // translation still applies even though the two now render as one crumb.
  if (segments.length >= 2 && lastSegment === 'list') {
    const entitySegment = segments[segments.length - 2]
    const entityLabel = SEGMENT_LABEL_OVERRIDES[entitySegment] ?? titleize(entitySegment)
    return { label: `${t(entityLabel)} - ${t('List')}`, href: pathname }
  }

  return { label: SEGMENT_LABEL_OVERRIDES[lastSegment] ?? titleize(lastSegment), href: pathname }
}

/** The DESIGN.md `nav-current` treatment shared by the root "Menu" crumb
 * (current on /app) and the last trail crumb: weight 700, selected fill
 * with on-selected text, 4 px radius. */
const currentCrumbSx = (theme: {
  palette: { action: { selected: string }; text: { primary: string } }
  erp?: { 'on-selected': string }
}) => ({
  fontWeight: 700,
  backgroundColor: theme.palette.action.selected,
  color: theme.erp?.['on-selected'] ?? theme.palette.text.primary,
  borderRadius: '4px',
  px: 1,
  py: 0.25,
})

function PathBreadcrumbs({ pathname }: { pathname: string }) {
  const t = useT()

  const lastSegment = pathname.split('/').filter(Boolean).at(-1)
  // A form route's trailing crumb is otherwise the raw record id (it's just a URL
  // segment) — FormRenderer reports the record's real title-field value here
  // (record-label-store) the moment it mounts, preferring a `display_name`
  // field when the entity has one (synthesizeFormLayout). Baked into the
  // crumb itself below (not just read at render time for the current page)
  // so the friendly name STICKS once this page stops being the current one
  // — otherwise it would fall back to the raw titleized id the moment the
  // user navigates one step further.
  const recordLabel = useRecordLabelStore((s) => (s.id === lastSegment ? s.label : null))
  // The crumb keeps the page's query (a list's filter[...] seeds), so coming back from a
  // record through the breadcrumb restores the same filtered list.
  const search = useSearchParams()?.toString() ?? ''

  // This page's own crumb (never an ancestor chain — see crumbForPath), with
  // its label swapped for the resolved record name once known.
  const currentCrumb = useMemo(() => {
    const found = crumbForPath(pathname, t)
    const base = found && search ? { ...found, href: `${found.href}?${search}` } : found
    return base && recordLabel ? { ...base, label: recordLabel } : base
  }, [pathname, search, recordLabel])
  // Merged with whatever was already in the cross-navigation trail (see
  // breadcrumb-store.ts): a genuinely new page appends after it, and
  // returning to an already-visited page truncates the forward history —
  // computed here (not just inside the effect below) so the FIRST render
  // after a navigation already shows the merged trail with no one-frame
  // flash of the stale one.
  const rawTrail = useBreadcrumbStore((s) => s.trail)
  const storedTrail = useMemo(() => withTeamsRoot(rawTrail, pathname), [rawTrail, pathname])
  const trail = useMemo(
    () => nextBreadcrumbTrail(storedTrail, currentCrumb),
    [storedTrail, currentCrumb],
  )
  // The tab reads "EERP - <list name | record name>"; plain "EERP" on the menu root.
  useDocumentTitle(currentCrumb ? (recordLabel ?? t(currentCrumb.label)) : null)
  useEffect(() => {
    // Also re-fires once recordLabel resolves (asynchronously, shortly after
    // a form route mounts) so the already-visited entry gets its baked-in
    // friendly name too, not just crumbs visited from here on.
    const stored = useBreadcrumbStore.getState().trail
    const rooted = withTeamsRoot(stored, pathname)
    if (rooted !== stored) useBreadcrumbStore.getState().visit(rooted[0])
    useBreadcrumbStore.getState().visit(currentCrumb)
  }, [pathname, search, recordLabel])
  const narrow = useMediaQuery(`(max-width:${layout.topBarCompactWidth}px)`)
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null)

  // Below topBarCompactWidth, a full trail (crumb text, let alone the module
  // header menu/company name/avatar sharing the same row) rarely fits —
  // collapse to ONE bare icon button, no text and no separate home button:
  // 'angles-right' (three>>) reads as "a breadcrumb trail" the same way the
  // wide layout's own separator glyph (chevron-right) already does, just
  // repeated — the closest match Font Awesome's free solid set actually
  // ships (no literal 3-chevron/"breadcrumb" icon exists there; angles-right
  // is 2 chevrons, its own alias is "angle-double-right"). Clicking it opens
  // every visited crumb as a vertical Menu (MenuItems stack that way by
  // nature, unlike falling through to MUI Breadcrumbs' own built-in collapse
  // below, which would re-expand everything back INLINE, still too wide for
  // this screen) — that Menu's own first line is still the "Menu"/home
  // entry, so going home stays one tap away without a second, dedicated
  // button competing for this narrow row's space.
  if (narrow && trail.length > 0) {
    const open = Boolean(anchorEl)
    function close() {
      setAnchorEl(null)
    }
    return (
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
        <IconButton
          size="small"
          color="inherit"
          aria-label={t('Breadcrumb trail')}
          aria-haspopup="true"
          aria-expanded={open}
          onClick={(e: MouseEvent<HTMLElement>) => setAnchorEl(e.currentTarget)}
        >
          <FontAwesomeIcon icon={byPrefixAndName.fas['angles-right']} size="sm" />
        </IconButton>
        <Menu anchorEl={anchorEl} open={open} onClose={close}>
          <MenuItem component={IntentLink} href={erpPath('/')} onClick={close}>
            <ListItemIcon>
              <FontAwesomeIcon icon={byPrefixAndName.fas['house']} size="sm" />
            </ListItemIcon>
            <ListItemText>{t('Menu')}</ListItemText>
          </MenuItem>
          {trail.map((crumb, i) =>
            i === trail.length - 1 ? (
              <MenuItem key={crumb.href} disabled aria-current="page">
                <ListItemText>{recordLabel ?? t(crumb.label)}</ListItemText>
              </MenuItem>
            ) : (
              <MenuItem key={crumb.href} component={IntentLink} href={erpPath(crumb.href)} onClick={close}>
                <ListItemText>{t(crumb.label)}</ListItemText>
              </MenuItem>
            ),
          )}
        </Menu>
      </Box>
    )
  }

  return (
    <Breadcrumbs
      aria-label="breadcrumb"
      separator={<FontAwesomeIcon icon={byPrefixAndName.fas['chevron-right']} size="sm" />}
      // When there are more crumbs than fit comfortably, collapse the OLDER
      // (earlier/ancestor) ones under a single "…" rather than wrapping to a
      // second line — itemsBeforeCollapse=0 means even the root "Menu" crumb
      // can fold into the ellipsis, leaving exactly "… > parent > current".
      // Count-based (MUI's own built-in mechanism), not a true measured-width
      // collapse — good enough for how deep this app's breadcrumbs realistically get.
      maxItems={4}
      itemsBeforeCollapse={0}
      itemsAfterCollapse={2}
      sx={{ color: 'inherit', '& .MuiBreadcrumbs-separator': { color: 'inherit' } }}
    >
      {/* Root: the application menu. Plain text (current page) when already on the menu. */}
      {trail.length === 0 ? (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
          <FontAwesomeIcon icon={byPrefixAndName.fas['house']} size="sm" />
          <Typography
            variant="subtitle2"
            component="span"
            aria-current="page"
            sx={currentCrumbSx}
          >
            {t('Menu')}
          </Typography>
        </Box>
      ) : (
        <MuiLink
          component={IntentLink}
          href={erpPath('/')}
          color="inherit"
          underline="hover"
          sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}
        >
          <FontAwesomeIcon icon={byPrefixAndName.fas['house']} size="sm" />
          {t('Menu')}
        </MuiLink>
      )}

      {/* Crumb labels are titleized slugs used as msgids: known strings ('List',
          'Settings', module names) translate; ids fall back to themselves. */}
      {trail.map((crumb, i) =>
        i === trail.length - 1 ? (
          // The current destination: stronger weight than every ancestor
          // plus the selected fill (DESIGN.md `nav-current`), so it reads
          // as "you are here" without a link affordance.
          <Typography
            key={crumb.href}
            variant="subtitle2"
            component="span"
            aria-current="page"
            sx={currentCrumbSx}
          >
            {/* The record's own name is never a translatable msgid, unlike every
                other crumb segment (module/page slugs) — skip t() for it. */}
            {recordLabel ?? t(crumb.label)}
          </Typography>
        ) : (
          <MuiLink
            key={crumb.href}
            component={IntentLink}
            href={erpPath(crumb.href)}
            color="inherit"
            underline="hover"
          >
            {t(crumb.label)}
          </MuiLink>
        ),
      )}
    </Breadcrumbs>
  )
}

/**
 * The current module's own top-bar header menus (Odoo-style "Orders / To
 * Invoice / Products / Configuration"), shown next to the breadcrumb — see
 * ModuleRegistry.headerMenus(). This Box is ALWAYS the Toolbar's one
 * flex-growing item — even with no current module, so it keeps doing the
 * spacer's job of pushing CompanySwitcher/UserMenu to the right (there is no
 * separate spacer Box any more; a second flexGrow item here would each only
 * get HALF the Toolbar's free width, which is exactly what made
 * AppHeaderMenuBar measure its available space as too narrow and collapse to
 * the phone-style icon even with plenty of room on screen).
 */
function CurrentModuleHeaderMenus({
  menus,
  pathname,
}: {
  menus: ModuleHeaderMenus[]
  pathname: string
}) {
  const t = useT()
  const moduleSlug = pathname.split('/').filter(Boolean)[0]
  const current = moduleSlug ? menus.find((m) => m.module === moduleSlug) : undefined

  return (
    <Box
      component="nav"
      aria-label={t('Module pages')}
      sx={{ ml: current ? { xs: 1, md: 3 } : 0, minWidth: 0, flexGrow: 1, display: 'flex' }}
    >
      {current && <AppHeaderMenuBar menus={current.menus} />}
    </Box>
  )
}

// The three manual overrides a user can pick for themselves — "Online" clears
// the override (setPresenceStatus(null)) rather than being a distinct stored
// value, since with no override an already-connected user shows online
// anyway (see core/internal/presence/status.go's Effective). absent/offline
// are never offered here — they're purely connection-derived.
const STATUS_OPTIONS: { value: 'online' | 'busy' | 'do_not_disturb'; label: string }[] = [
  { value: 'online', label: 'Online' },
  { value: 'busy', label: 'Busy' },
  { value: 'do_not_disturb', label: 'Do not disturb' },
]

function UserMenu({ identity, email, hasAvatar }: { identity: Identity; email?: string; hasAvatar?: boolean }) {
  const t = useT()
  const router = useRouter()
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null)
  const open = Boolean(anchorEl)
  // email is the closest thing to a display name this schema has (Users
  // carries no separate name field) — falls back to the raw user id only
  // when the preferences read that supplies it hasn't resolved yet.
  const displayName = email || identity.userId
  const ownStatus = usePresenceStore((s) => s.statuses[identity.userId] ?? 'offline')

  function close() {
    setAnchorEl(null)
  }

  function onSetStatus(value: 'online' | 'busy' | 'do_not_disturb') {
    close()
    void setPresenceStatus(value === 'online' ? null : value)
  }

  async function onLogout() {
    close()
    await fetch(authBffUrl('logout'), { method: 'POST' }).catch(() => {})
    useSessionStore.getState().clear()
    router.push(erpPath('/login'))
    router.refresh()
  }

  return (
    <>
      <Tooltip title={t('Account menu')}>
        <IconButton
          onClick={(e: MouseEvent<HTMLElement>) => setAnchorEl(e.currentTarget)}
          size="small"
          aria-label={t('Account menu')}
          aria-haspopup="true"
          aria-expanded={open}
          color="inherit"
          sx={{ p: 0, width: 34, height: 34 }}
        >
          <AvatarWithPresence userId={identity.userId} label={displayName} size={30} src={avatarUrl(identity.userId, hasAvatar)} />
        </IconButton>
      </Tooltip>
      <Menu
        anchorEl={anchorEl}
        open={open}
        onClose={close}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      >
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ px: 2, py: 0.5, display: 'block' }}
        >
          {t('Signed in as')} {displayName}
        </Typography>
        <Divider />
        {STATUS_OPTIONS.map((opt) => (
          <MenuItem
            key={opt.value}
            selected={ownStatus === opt.value}
            onClick={() => onSetStatus(opt.value)}
          >
            <ListItemIcon>
              <PresenceDot status={opt.value} size={15} decorative />
            </ListItemIcon>
            <ListItemText>{t(opt.label)}</ListItemText>
          </MenuItem>
        ))}
        <Divider />
        <MenuItem component={IntentLink} href={erpPath('/settings')} onClick={close}>
          <ListItemIcon>
            <FontAwesomeIcon icon={byPrefixAndName.fas['gear']} size="sm" />
          </ListItemIcon>
          <ListItemText>{t('Settings')}</ListItemText>
        </MenuItem>
        <MenuItem onClick={onLogout}>
          <ListItemIcon>
            <FontAwesomeIcon icon={byPrefixAndName.fas['right-from-bracket']} size="sm" />
          </ListItemIcon>
          <ListItemText>{t('Logout')}</ListItemText>
        </MenuItem>
      </Menu>
    </>
  )
}

/**
 * The active company's name, top-bar-right — click opens a menu listing
 * every company in the tenant; picking one switches active_company_id
 * (setActiveCompany, PUT /me/preferences) and refreshes the server tree so
 * every company-scoped setting the rest of the page reads reflects the new
 * company immediately. A trailing link still reaches the full Settings ->
 * Company list/form for editing profiles or creating a new company —
 * switching and managing are deliberately different affordances, same
 * split UserMenu already draws between "Settings" and the account actions
 * above it.
 */
function CompanySwitcher({
  activeCompany,
  companies,
}: {
  activeCompany: { id: string; name: string }
  companies: CompanyRecord[]
}) {
  const t = useT()
  const router = useRouter()
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null)
  const [switching, setSwitching] = useState(false)
  const open = Boolean(anchorEl)
  // Below topBarCompactWidth (layout's own doc comment): icon-only, no
  // company-name text — the row already dropped the breadcrumb's own text
  // labels at this width, so the building icon alone (real aria-label below,
  // since the visible text it used to double as is gone) is what's left.
  const compact = useMediaQuery(`(max-width:${layout.topBarCompactWidth}px)`)
  // On a phone the building icon grows 3px per side, like the notification bell.
  const phone = useMediaQuery(`(max-width:${layout.phoneMaxWidth - 0.05}px)`)

  function close() {
    setAnchorEl(null)
  }

  async function switchTo(companyId: string) {
    close()
    if (companyId === activeCompany.id) return
    setSwitching(true)
    await setActiveCompany(companyId)
    setSwitching(false)
    router.refresh()
  }

  return (
    <>
      <Box
        component="button"
        type="button"
        onClick={(e: MouseEvent<HTMLElement>) => setAnchorEl(e.currentTarget)}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={activeCompany.name}
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 0.5,
          // 44 px touch target (global minimum); fits the 48 px bar.
          minWidth: 44,
          minHeight: 44,
          // Responsive gap before the user menu so mobile bars don't crowd.
          mr: { xs: 1, sm: 2, md: 3 },
          color: 'inherit',
          background: 'none',
          border: 'none',
          font: 'inherit',
          cursor: 'pointer',
          p: 0,
        }}
      >
        <FontAwesomeIcon
          icon={byPrefixAndName.fas['building']}
          data-testid="company-building-icon"
          style={{ fontSize: phone ? 20 : 14 }}
        />
        {!compact && activeCompany.name}
      </Box>
      <Menu
        anchorEl={anchorEl}
        open={open}
        onClose={close}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      >
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ px: 2, py: 0.5, display: 'block' }}
        >
          {t('Switch company')}
        </Typography>
        <Divider />
        {companies.map((company) => (
          <MenuItem
            key={company.id}
            selected={company.id === activeCompany.id}
            disabled={switching}
            onClick={() => switchTo(company.id)}
          >
            <ListItemText>{company.name}</ListItemText>
          </MenuItem>
        ))}
        <Divider />
        <MenuItem component={IntentLink} href={erpPath('/settings/company')} onClick={close}>
          <ListItemText>{t('Manage companies')}</ListItemText>
        </MenuItem>
      </Menu>
    </>
  )
}

export function AppTopBar({
  identity,
  headerMenus = [],
  email,
  hasAvatar,
  activeCompany = null,
  companies = [],
}: {
  identity: Identity | null
  /** Per-module top-bar header menus, resolved server-side from the registry
   * (empty in isolation) — see ModuleRegistry.headerMenus(). */
  headerMenus?: ModuleHeaderMenus[]
  /** The caller's own account email — see UserMenu's displayName note. */
  email?: string
  hasAvatar?: boolean
  /** The caller's current company (multi-company) — null while unresolved
   * (e.g. an identity-less render) or genuinely absent (the preferences
   * read failed upstream); the switcher just doesn't render either way. */
  activeCompany?: { id: string; name: string } | null
  /** Every company in the tenant, for the switcher's menu — empty (not an
   * error) when the list read fails; the switcher then just shows the
   * active company with nothing to switch to. */
  companies?: CompanyRecord[]
}) {
  // Module-relative ('/crm/42', '/' for the menu): crumbs and the current
  // module's header menus are keyed on module route paths, which never carry
  // the /app base — links built from them go back through erpPath().
  const pathname = usePathname().replace(new RegExp(`^${ERP_BASE}(?=/|$)`), '') || '/'
  // No bar before authentication (login page) or without a session.
  if (!identity || pathname === '/login') return null

  return (
    <>
      {/* position="fixed" (MUI's own default — spelled out here since sticky used to
          override it) pins the bar to the viewport top on every view, regardless of
          which element actually scrolls; it's no longer just "stuck" within its own
          scroll container. Above every drawer (a permanent Drawer paper sits at
          zIndex.drawer, over MUI's AppBar default) — only modals/popovers go higher. */}
      <AppBar
        position="fixed"
        sx={{
          zIndex: (theme) => theme.zIndex.drawer + 1,
          // Surface bar (DESIGN.md `app-bar`), separated from the page by a
          // single bottom divider, never the theme's secondary tone.
          backgroundColor: 'background.paper',
          color: 'text.primary',
          borderBottom: '1px solid',
          borderColor: 'divider',
          boxShadow: 'none',
        }}
      >
        <Toolbar variant="dense" sx={barToolbarSx}>
          {activeCompany && <CompanyLogo companyId={activeCompany.id} />}
          <PathBreadcrumbs pathname={pathname} />
          <CurrentModuleHeaderMenus menus={headerMenus} pathname={pathname} />
          <NotificationBell />
          {activeCompany && <CompanySwitcher activeCompany={activeCompany} companies={companies} />}
          <UserMenu identity={identity} email={email} hasAvatar={hasAvatar} />
        </Toolbar>
      </AppBar>
      {/* Reserves the AppBar's height in normal document flow — position: fixed takes
          the real Toolbar above out of flow entirely, so every view's content would
          otherwise start underneath the bar instead of below it. A real (hidden)
          Toolbar of the SAME variant rather than a hardcoded height, so it can never
          drift out of sync with the actual bar. Rendered right alongside it, so it
          only ever exists when the bar itself does (never on /login). */}
      <Toolbar variant="dense" sx={{ ...barToolbarSx, visibility: 'hidden' }} />
    </>
  )
}
