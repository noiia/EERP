'use client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import { ThemeProvider, useTheme, type Theme } from '@mui/material/styles'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Skeleton from '@mui/material/Skeleton'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { Banner, BannerScope, BannerSlot, erpPath, ErrorAlert, T, useT } from '@eerp/core-front'
import { generateDeviceKey, genesis } from '../chain'
import { posClient, type PosClient } from '../client'
import { fetchCatalog, lastDatabase, openPosStore, OtherDatabase, rememberDatabase, type DeviceState, type PosStore } from '../store'
import { isOffline, startSyncLoop, type SyncState } from '../sync'
import { money } from '../printer/ticket'
import { PosApiError, type Bootstrap, type CardSale, type SessionDraft } from '../types'
import { Collection, PAGE, type BasketItem } from './Collection'
import { Former } from './Former'
import { Home } from './Home'
import { Lock } from './Lock'
import { Payment } from './Payment'
import { Settings } from './Settings'

/** Wait before an interrupted catalog update tries again. */
const RETRY_MS = 30_000

type Phase = 'loading' | 'setup' | 'locked' | 'home' | 'collection' | 'payment' | 'former' | 'settingsLock' | 'settings'

/** "Till (Android)" from the user agent, else "Till". */
export function deviceName(ua: string): string {
  const os = ['Android', 'CrOS', 'Windows', 'Mac OS', 'Linux'].find((o) => ua.includes(o)) // Android UAs also say Linux
  return os ? `Till (${os === 'Mac OS' ? 'macOS' : os === 'CrOS' ? 'ChromeOS' : os})` : 'Till'
}

export const loginUrl = (marketId: string) =>
  erpPath(`/login?next=${encodeURIComponent(erpPath(`/pos/till?market=${encodeURIComponent(marketId)}`))}`)

async function register(store: PosStore, client: PosClient): Promise<DeviceState> {
  const { key, publicKeyB64 } = await generateDeviceKey()
  const d = await client.registerDevice(deviceName(navigator.userAgent), publicKeyB64)
  const g = await genesis(d.id) // the spec defines it; never trust a relayed value for the chain start
  const dev: DeviceState = { id: d.id, code: d.code, key, lastNumber: 0, lastHash: g, lastEventSeq: 0, lastEventHash: g, grandTotal: 0 }
  await store.saveDevice(dev)
  return dev
}

function Status({ online, sync, code }: { online: boolean; sync: SyncState | null; code: string }) {
  const t = useT()
  const failed = sync?.state === 'error' && !sync.chainError && !sync.deviceUnknown
  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'center', whiteSpace: 'nowrap' }} aria-label={online ? t('Online') : t('Offline')} role="status">
      <Typography sx={{ fontWeight: 600 }}>{code}</Typography>
      <Box aria-hidden sx={{ width: 14, height: 14, borderRadius: '50%', bgcolor: sync?.chainError || failed ? 'error.main' : online ? 'success.main' : 'text.disabled' }} />
      <Typography variant="body2">{online ? t('Online') : t('Offline')}</Typography>
      {sync?.state === 'syncing' && <Typography variant="body2">{t('Syncing')}</Typography>}
      {failed && <Typography variant="body2">{t('Sync failed')}</Typography>}
      {!!sync?.pending && <Typography variant="body2" data-testid="unsynced">{t('Not sent yet')}: {sync.pending}</Typography>}
    </Stack>
  )
}

function TillSkeleton({ label }: { label: string }) {
  return (
    <Stack role="status" aria-busy="true" aria-label={label} sx={{ height: '100%' }}>
      <Stack direction="row" spacing={1} sx={{ p: 1, alignItems: 'center' }}>
        <Skeleton variant="rounded" animation="wave" height={56} sx={{ flex: 1 }} />
      </Stack>
      <Stack direction="row" sx={{ flex: 1, minHeight: 0 }}>
        <Box sx={{ flex: 1, p: 1, overflow: 'hidden', display: 'grid', gridTemplateColumns: { xs: 'repeat(2, 1fr)', sm: 'repeat(3, 1fr)', md: 'repeat(4, 1fr)', lg: 'repeat(5, 1fr)' }, gap: 1, alignContent: 'start' }}>
          {Array.from({ length: 8 }, (_, i) => (
            <Stack key={i} spacing={0.75}>
              <Skeleton variant="rounded" animation="wave" sx={{ width: '100%', aspectRatio: '4 / 3', height: 'auto' }} />
              <Skeleton variant="text" animation="wave" width="75%" />
              <Skeleton variant="text" animation="wave" width="40%" />
            </Stack>
          ))}
        </Box>
        <Stack spacing={1} sx={{ display: { xs: 'none', md: 'flex' }, width: 380, borderLeft: 1, borderColor: 'divider', p: 1 }}>
          <Stack spacing={1.5} sx={{ flex: 1, p: 1 }}>
            <Skeleton variant="rounded" animation="wave" height={48} />
            <Skeleton variant="rounded" animation="wave" height={48} />
          </Stack>
          <Skeleton variant="text" animation="wave" height={32} />
          <Skeleton variant="rounded" animation="wave" height={72} />
        </Stack>
      </Stack>
    </Stack>
  )
}

/** The touch till: registers the device, caches the catalog, locks, then sells. Renders offline. */
export function Till({ marketId, client = posClient, openStore = openPosStore }: { marketId: string; client?: PosClient; openStore?: (database: string | null) => Promise<PosStore> }) {
  const [phase, setPhase] = useState<Phase>('loading')
  const [error, setError] = useState<{ code: string; message: string } | null>(null)
  const [store, setStore] = useState<PosStore | null>(null)
  const [boot, setBoot] = useState<Bootstrap | null>(null)
  const [device, setDevice] = useState<DeviceState | null>(null)
  const [session, setSession] = useState<SessionDraft | null>(null)
  const [basket, setBasket] = useState<BasketItem[]>([])
  const [navOnline, setNavOnline] = useState(true)
  const [sync, setSync] = useState<SyncState | null>(null)
  const [resume, setResume] = useState(false) // this market's interrupted card sale: back to Payment after unlock
  const [other, setOther] = useState<CardSale | null>(null) // another market's: shown, never applied here
  const [discarding, setDiscarding] = useState(false)
  const [closeNow, setCloseNow] = useState(false)
  const [otherNotice, setOtherNotice] = useState<string | null>(null)
  const [updating, setUpdating] = useState(false) // the stored catalog isn't up to date yet
  const [updateError, setUpdateError] = useState<string | null>(null)
  const phaseRef = useRef(phase)
  useEffect(() => { phaseRef.current = phase }, [phase])
  const t = useT()
  const theme = useTheme()
  const layerZ = theme.zIndex.modal + 1 // above ERP dialogs, so none can sit on an unlocked till
  const tillTheme = useMemo<Theme>(() => ({ ...theme, zIndex: { ...theme.zIndex, drawer: layerZ + 1, modal: layerZ + 2 } }), [theme, layerZ])

  useEffect(() => {
    // Offline shell (production only: dev chunks aren't content-hashed): failures (no support, insecure origin) just mean no offline reload.
    if (process.env.NODE_ENV === 'production') void navigator.serviceWorker?.register(`/pos-sw.js?v=${process.env.EERP_VERSION ?? 'dev'}`, { scope: '/app/pos/' }).catch(() => {})
  }, [])

  useEffect(() => {
    const on = () => setNavOnline(navigator.onLine)
    on()
    window.addEventListener('online', on)
    window.addEventListener('offline', on)
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', on) }
  }, [])

  useEffect(() => {
    let live = true
    let stop: (() => void) | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    const failed = (e: unknown) => {
      if (!live) return
      setError({ code: e instanceof PosApiError ? (e.code ?? 'ERROR') : 'ERROR', message: e instanceof Error ? e.message : String(e) })
      setPhase('setup')
    }

    // A till that already has a catalog and a device opens on them at once; else on the first
    // page of the catalog. The rest, or the changes, arrive behind (update).
    async function open(database: string | null) {
      try {
        const s = await openStore(database)
        let b = await s.catalog(marketId)
        let d = await s.device()
        let more = true
        if (!b || !d) {
          try {
            ({ boot: b, more } = await fetchCatalog(s, client.bootstrap, marketId, database))
          } catch (e) {
            // The server now runs another database: that database's own store (its device, sessions, catalog).
            if (e instanceof OtherDatabase) { rememberDatabase(e.database); return open(e.database) }
            if (e instanceof PosApiError && e.status === 401) { window.location.assign(loginUrl(marketId)); return }
            // Only a dropped connection falls back to what is stored; anything else is a real error the cashier must see.
            if (!isOffline(e)) throw e
          }
          if (!d && navigator.onLine && b) {
            try { d = await register(s, client) } catch (e) {
              if (!(e instanceof TypeError)) throw e
              // A dropped connection stays on the setup screen, but with its reason, never silently.
              if (live) setError({ code: 'NETWORK', message: `${t('The till could not register this device:')} ${e.message}` })
            }
          }
        }
        if (!live) return
        if (!b || !d) { setPhase('setup'); return }
        const cs = await s.cardSale()
        if (!live) return
        if (cs && cs.marketId === marketId) { setBasket(cs.basket); setResume(true) } else if (cs) setOther(cs)
        setStore(s); setBoot(b); setDevice(d); setUpdating(more)
        setPhase('locked')
        if (more) void update(s, database)
        else startSync(s)
      } catch (e) { failed(e) }
    }

    // Only once the server has answered (or can't be reached): before that it may run another
    // database, which must never receive this store's tickets.
    const startSync = (s: PosStore) => { if (live) stop ??= startSyncLoop(s, client, (st) => { if (live) setSync(st) }) }

    async function update(s: PosStore, database: string | null) {
      try {
        for (let more = true; more && live;) {
          const r = await fetchCatalog(s, client.bootstrap, marketId, database)
          more = r.more
          if (!live) return
          setBoot(r.boot)
          startSync(s)
        }
        if (!live) return
        setUpdating(false); setUpdateError(null)
      } catch (e) {
        if (!live) return
        if (e instanceof OtherDatabase) {
          stop?.(); stop = undefined
          rememberDatabase(e.database)
          setSync(null); setBasket([]); setSession(null); setResume(false); setOther(null) // all of the other database
          setPhase('loading')
          void open(e.database)
          return
        }
        // Once unlocked, a redirect would lose the basket: the banner says it instead.
        if (e instanceof PosApiError && e.status === 401 && ['loading', 'locked'].includes(phaseRef.current)) { window.location.assign(loginUrl(marketId)); return }
        startSync(s)
        // 429: the shop's tills share the gateway's limit; the next try goes through.
        if (isOffline(e) || (e instanceof PosApiError && e.status === 429)) retry = setTimeout(() => void update(s, database), RETRY_MS) // resumes where it stopped
        else { setUpdating(false); setUpdateError(e instanceof Error ? e.message : String(e)) }
      }
    }

    // WebCrypto (device key, signatures, the password check) only exists in a secure context:
    // HTTPS or localhost. Plain http:// on an IP or a hostname can never set up a till.
    if (window.isSecureContext === false || !globalThis.crypto?.subtle) {
      setError({ code: 'INSECURE_CONTEXT', message: t('This till needs a secure connection: open it over HTTPS (or on localhost).') })
      setPhase('setup')
    } else void open(lastDatabase())
    return () => { live = false; stop?.(); clearTimeout(retry) }
  }, [marketId, client, openStore, t])

  // Leaving needs the password: Back relocks, and closing or reloading asks first.
  const [leaving, setLeaving] = useState(false)
  const unlocked = !leaving && !['loading', 'setup', 'locked'].includes(phase)
  useEffect(() => {
    if (!unlocked) return
    history.pushState(history.state, '') // a guard entry, keeping the router's state
    const onPop = () => { history.pushState(history.state, ''); setPhase('locked') }
    const onUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('popstate', onPop)
    window.addEventListener('beforeunload', onUnload)
    return () => { window.removeEventListener('popstate', onPop); window.removeEventListener('beforeunload', onUnload) }
  }, [unlocked])

  // Leaving from the password-protected Settings: the guard above is torn down first
  // (unlocked turns false), so the navigation neither relocks nor asks "leave this page?".
  useEffect(() => {
    if (leaving) window.location.assign(erpPath('/pos'))
  }, [leaving])

  async function afterUnlock() {
    document.documentElement.requestFullscreen?.().catch(() => undefined)
    if (resume && store) {
      setResume(false)
      const cur = await store.currentSession()
      if (cur && cur.market_id === marketId) { setSession(cur); setPhase('payment'); return }
    }
    setPhase('home')
  }

  // Never discard a charge that may still go through: pending cards are re-read first.
  async function checkOther() {
    if (!store || !other) return
    setOtherNotice(null)
    if (!online) { setOtherNotice(t('Connect to check the card payment before discarding it.')); return }
    const cards: CardSale['cards'] = []
    for (const c of other.cards) {
      if (c.status !== 'pending') { cards.push(c); continue }
      try {
        const r = await client.cardStatus(c.id)
        if (r.status === 'successful') cards.push({ ...c, amount: r.amount, status: 'successful' })
        else if (r.status === 'pending') cards.push(c) // failed/cancelled: dropped silently
      } catch {
        cards.push(c) // unknown: still blocks
      }
    }
    const next = cards.length ? { ...other, cards } : null
    await store.saveCardSale(next)
    setOther(next)
    if (cards.some((c) => c.status === 'pending')) setOtherNotice(t('A card payment is still in progress — check the SumUp app'))
    else if (next) setDiscarding(true)
  }

  async function discardOther() {
    setDiscarding(false)
    if (!store || !other) return
    try {
      for (const c of other.cards) if (c.status === 'successful') await store.discardCard(c.id, c.amount)
      setOther(await store.cardSale())
    } catch (e) {
      setError({ code: 'ERROR', message: e instanceof Error ? e.message : String(e) })
    }
  }

  const online = navOnline && sync?.state !== 'offline'
  const status = <Status online={online} sync={sync} code={device?.code ?? ''} />

  // Products not stored yet can still be found and sold: the server answers while the catalog updates.
  const searchServer = useCallback(async (q: string) => (await client.bootstrap(marketId, undefined, { search: q, limit: PAGE })).products, [client, marketId])

  let body
  if (phase === 'loading') body = <TillSkeleton label={t('Loading')} />
  else if (phase === 'setup' || !store || !boot || !device) {
    body = (
      <Stack spacing={2} sx={{ p: 3, alignItems: 'center', justifyContent: 'center', height: '100%' }}>
        <Typography variant="h5"><T text="Connect once to set up this till" /></Typography>
        <ErrorAlert error={error} />
        <Button variant="contained" sx={{ minHeight: 56 }} onClick={() => window.location.reload()}><T text="Try again" /></Button>
      </Stack>
    )
  } else if (phase === 'locked') {
    body = (
      <Lock marketId={marketId} secret={boot.secret}
        onFailed={() => void store.logEvent('password_failed', { market: marketId }).catch(() => {})}
        onUnlock={() => void afterUnlock()} />
    )
  } else if (phase === 'home') {
    body = <Home store={store} marketId={marketId} title={boot.market.name} header={status} onCollect={(s) => { setSession(s); setPhase('collection') }} onLock={() => setPhase('locked')}
      onFormer={() => { setCloseNow(false); setPhase('former') }} onSettings={() => setPhase('settingsLock')}
      onCloseSession={() => { setCloseNow(true); setPhase('former') }} />
  } else if (phase === 'former') {
    body = <Former store={store} boot={boot} header={status} client={client} closeNow={closeNow} onBack={() => setPhase('home')} />
  } else if (phase === 'settingsLock') {
    body = (
      <Lock marketId={marketId} secret={boot.secret} title={t('Password for the settings')}
        onFailed={() => void store.logEvent('password_failed', { market: marketId }).catch(() => {})}
        onCancel={() => setPhase('home')} onUnlock={() => setPhase('settings')} />
    )
  } else if (phase === 'settings') {
    body = <Settings store={store} boot={boot} device={device} online={online} header={status} client={client} onBoot={setBoot} onBack={() => setPhase('home')} onLeave={() => setLeaving(true)} />
  } else if (phase === 'collection' || !session) {
    body = <Collection boot={boot} basket={basket} onChange={setBasket} onPay={() => setPhase('payment')} search={updating && online ? searchServer : undefined} header={<><Button sx={{ minHeight: 56 }} onClick={() => setPhase('home')}><T text="Home" /></Button>{status}</>} />
  } else {
    body = (
      <Payment store={store} boot={boot} device={device} session={session} basket={basket} online={online} header={status}
        onBack={() => setPhase('collection')}
        onDone={() => { setBasket([]); setPhase('collection') }} />
    )
  }
  const otherTotal = other ? other.cards.filter((c) => c.status === 'successful').reduce((a, c) => a + c.amount, 0) : 0
  const cur = boot?.currency ?? 'EUR'
  return (
    // The till's own drawers and dialogs stack above its layer.
    <ThemeProvider theme={tillTheme}>
      <BannerScope>
        <Stack sx={{ position: 'fixed', inset: 0, zIndex: layerZ, bgcolor: 'background.default', overflow: 'hidden' }}>
          <BannerSlot />
          {other && unlocked && (
            <Banner status="warning" action={<Button color="inherit" sx={{ minHeight: 56 }} onClick={() => void checkOther()}><T text="Refunded in SumUp, discard" /></Button>}>
              <T text="Unresolved card payment from another market:" /> {other.marketName || t('an earlier sale')} · {money(otherTotal, cur)}
            </Banner>
          )}
          {other && unlocked && otherNotice && <Banner status="warning">{otherNotice}</Banner>}
          {/* Sales keep working: the refused records stay on the device until an administrator fixes the chain. */}
          {sync?.deviceUnknown && <Banner status="error"><T text="This device isn't registered in this database (it was recreated or restored): reset it in Settings" /></Banner>}
          {sync?.chainError && <Banner status="error">{t('Sync refused:')} {sync.chainError} — {t('contact your administrator')}</Banner>}
          {updateError && <Banner status="warning" onClose={() => setUpdateError(null)}>{t('The products could not be updated:')} {updateError}</Banner>}
          <Box sx={{ flex: 1, minHeight: 0 }}>{body}</Box>
          <Dialog open={discarding} onClose={() => setDiscarding(false)}>
            <DialogTitle><T text="Discard this card payment?" /></DialogTitle>
            <DialogContent><Typography><T text="Only do this once the customer has been refunded in the SumUp app." /> {money(otherTotal, cur)}</Typography></DialogContent>
            <DialogActions>
              <Button sx={{ minHeight: 56 }} onClick={() => setDiscarding(false)}><T text="Cancel" /></Button>
              <Button variant="contained" color="error" sx={{ minHeight: 56 }} onClick={() => void discardOther()}><T text="Discard" /></Button>
            </DialogActions>
          </Dialog>
        </Stack>
      </BannerScope>
    </ThemeProvider>
  )
}
