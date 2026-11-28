'use client'
import { useEffect, useState } from 'react'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import CircularProgress from '@mui/material/CircularProgress'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { erpPath, ErrorAlert, T, useT } from '@eerp/core-front'
import { generateDeviceKey, genesis } from '../chain'
import { posClient, type PosClient } from '../client'
import { openPosStore, type DeviceState, type PosStore } from '../store'
import { startSyncLoop, type SyncState } from '../sync'
import { PosApiError, type Bootstrap, type SessionDraft } from '../types'
import { basketLines, Collection, type BasketItem } from './Collection'
import { Home } from './Home'
import { Lock } from './Lock'
import { Payment } from './Payment'

type Phase = 'loading' | 'setup' | 'locked' | 'home' | 'collection' | 'payment'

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
  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'center', whiteSpace: 'nowrap' }} aria-label={online ? t('Online') : t('Offline')} role="status">
      <Typography sx={{ fontWeight: 600 }}>{code}</Typography>
      <Box sx={{ width: 14, height: 14, borderRadius: '50%', bgcolor: online ? 'success.main' : 'text.disabled' }} />
      {!!sync?.pending && <Typography variant="body2" data-testid="unsynced">{sync.pending}</Typography>}
    </Stack>
  )
}

/** The touch till: registers the device, caches the catalog, locks, then sells. Renders offline. */
export function Till({ marketId, client = posClient, openStore = openPosStore }: { marketId: string; client?: PosClient; openStore?: () => Promise<PosStore> }) {
  const [phase, setPhase] = useState<Phase>('loading')
  const [error, setError] = useState<{ code: string; message: string } | null>(null)
  const [store, setStore] = useState<PosStore | null>(null)
  const [boot, setBoot] = useState<Bootstrap | null>(null)
  const [device, setDevice] = useState<DeviceState | null>(null)
  const [session, setSession] = useState<SessionDraft | null>(null)
  const [basket, setBasket] = useState<BasketItem[]>([])
  const [navOnline, setNavOnline] = useState(true)
  const [sync, setSync] = useState<SyncState | null>(null)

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
    void (async () => {
      try {
        const s = await openStore()
        let b: Bootstrap | null = null
        try {
          b = await client.bootstrap(marketId)
          await s.saveCatalog(b)
        } catch (e) {
          if (e instanceof PosApiError && e.status === 401) { window.location.assign(loginUrl(marketId)); return }
          if (e instanceof PosApiError && e.status !== 502 && e.status !== 503 && e.status !== 504) throw e
          b = await s.catalog(marketId) // offline: the cached catalog
        }
        let d = await s.device()
        if (!d && navigator.onLine && b) {
          try { d = await register(s, client) } catch (e) {
            if (!(e instanceof TypeError)) throw e
          }
        }
        if (!live) return
        if (!b || !d) { setPhase('setup'); return }
        setStore(s); setBoot(b); setDevice(d)
        stop = startSyncLoop(s, client, (st) => { if (live) setSync(st) })
        setPhase('locked')
      } catch (e) {
        if (!live) return
        setError({ code: e instanceof PosApiError ? (e.code ?? 'ERROR') : 'ERROR', message: e instanceof Error ? e.message : String(e) })
        setPhase('setup')
      }
    })()
    return () => { live = false; stop?.() }
  }, [marketId, client, openStore])

  const online = navOnline && sync?.state !== 'offline'
  const status = <Status online={online} sync={sync} code={device?.code ?? ''} />

  let body
  if (phase === 'loading') body = <Box sx={{ display: 'grid', placeItems: 'center', height: '100%' }}><CircularProgress /></Box>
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
        onFailed={() => void store.logEvent('password_failed', { market: marketId })}
        onUnlock={() => {
          document.documentElement.requestFullscreen?.().catch(() => undefined)
          setPhase('home')
        }} />
    )
  } else if (phase === 'home') {
    body = <Home store={store} marketId={marketId} title={boot.market.name} header={status} onCollect={(s) => { setSession(s); setPhase('collection') }} onLock={() => setPhase('locked')} />
  } else if (phase === 'collection' || !session) {
    body = <Collection boot={boot} basket={basket} onChange={setBasket} onPay={() => setPhase('payment')} header={<><Button sx={{ minHeight: 56 }} onClick={() => setPhase('home')}><T text="Home" /></Button>{status}</>} />
  } else {
    body = (
      <Payment store={store} boot={boot} device={device} session={session} lines={basketLines(basket, boot.tax_included)} online={online} header={status}
        onBack={() => setPhase('collection')}
        onDone={() => { setBasket([]); setPhase('collection') }} />
    )
  }
  // Fixed over the ERP chrome (app bar 1100) and under MUI drawers/dialogs (1200+).
  return <Box sx={{ position: 'fixed', inset: 0, zIndex: 1150, bgcolor: 'background.default', overflow: 'hidden' }}>{body}</Box>
}
