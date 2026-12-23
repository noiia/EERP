'use client'
import { useEffect, useState, type ReactNode } from 'react'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import FormControlLabel from '@mui/material/FormControlLabel'
import Stack from '@mui/material/Stack'
import Switch from '@mui/material/Switch'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { ApiError, BannerScope, BannerSlot, ErrorAlert, hasPermission, T, unwrapActionResult, useSessionStore, useT } from '@eerp/core-front'
import { listRecords } from '@/lib/relation-actions'
import { posClient, type PosClient } from '../client'
import { linesEscPos } from '../printer/ticket'
import { connectPrinter, reconnectPrinter, type SavedPrinter } from '../printer/transports'
import { fetchCatalog, SessionOpenError, UnsyncedError, type DeviceState, type PosStore } from '../store'
import { syncOnce } from '../sync'
import type { Bootstrap } from '../types'
import { TOUCH } from './Collection'

type Err = { code: string; message: string } | null
type ProductRow = { id: string; name: string; pos_hidden?: boolean | null }
const READ_CAP = 1000

/** Pages the product list until a short page; `capped` once READ_CAP rows are read (more may exist). */
async function allProducts(): Promise<{ rows: ProductRow[]; capped: boolean }> {
  const out: ProductRow[] = []
  for (let page = 1; out.length < READ_CAP; page++) {
    const rows = unwrapActionResult(await listRecords('product', { order: 'name', page, pageSize: 200 })) as ProductRow[]
    out.push(...rows)
    if (rows.length < 200) return { rows: out, capped: false }
  }
  return { rows: out, capped: true }
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card variant="outlined" sx={{ p: 2 }}>
      <Stack spacing={1.5}>
        <Typography variant="h6" component="h2">{title}</Typography>
        {children}
      </Stack>
    </Card>
  )
}

export interface SettingsProps {
  store: PosStore
  boot: Bootstrap
  device: DeviceState
  online: boolean
  onBoot: (b: Bootstrap) => void
  onBack: () => void
  /** Leaves the till for the ERP (this screen is already behind the password). */
  onLeave?: () => void
  header?: ReactNode
  client?: Pick<PosClient, 'pairReader' | 'setVisibility' | 'bootstrap' | 'sync'>
}

/** Till settings (behind the password): printer, SumUp reader, products on the till, device, reset. */
export function Settings({ store, boot, device, online, onBoot, onBack, onLeave, header, client = posClient }: SettingsProps) {
  const t = useT()
  const perms = useSessionStore((s) => s.identity?.permissions) ?? [] // a fresh [] inside the selector re-renders forever
  const canPair = hasPermission(perms, 'pos:markets:write')
  const canHide = hasPermission(perms, 'pos:products:write')
  const [error, setError] = useState<Err>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [printer, setPrinter] = useState<SavedPrinter | null>(null)
  const [code, setCode] = useState('')
  const [products, setProducts] = useState<ProductRow[] | null>(null)
  const [capped, setCapped] = useState(false)
  const [pending, setPending] = useState(0)
  const [dev, setDev] = useState(device)
  const [resetting, setResetting] = useState(false)
  const fail = (e: unknown) => setError({ code: 'ERROR', message: e instanceof Error ? e.message : String(e) })

  const refreshDevice = async () => {
    const p = await store.pending()
    setPending(p.tickets.length + p.events.length + p.sessions.length)
    setDev((await store.device()) ?? device)
  }
  useEffect(() => {
    void store.printer().then(setPrinter)
    void (async () => {
      const p = await store.pending()
      setPending(p.tickets.length + p.events.length + p.sessions.length)
    })()
  }, [store])
  useEffect(() => {
    if (!online || !canHide) return
    allProducts().then((r) => { setProducts(r.rows); setCapped(r.capped) }).catch((e: unknown) => {
      const status = e instanceof ApiError ? e.status : 0
      if (status === 403) setError({ code: 'FORBIDDEN', message: t("Can't read the product list (permission product read needed)") })
      else setError({ code: 'ERROR', message: e instanceof Error ? e.message : String(e) })
    })
  }, [online, canHide, t])

  async function refreshCatalog() {
    const b = await fetchCatalog(store, client.bootstrap, boot.market.id)
    await store.saveCatalog(b)
    onBoot(b)
  }

  async function connect(kind: SavedPrinter['kind']) {
    setError(null)
    try {
      const tr = await connectPrinter(kind)
      await store.savePrinter(tr.saved)
      setPrinter(tr.saved)
    } catch (e) { fail(e) }
  }
  async function testPrint() {
    setError(null)
    try {
      const tr = printer && await reconnectPrinter(printer)
      if (!tr) throw new Error(t('The printer is not reachable: connect it again'))
      await tr.write(linesEscPos([boot.market.name, t('Test print'), new Date().toLocaleString()]))
    } catch (e) { fail(e) }
  }
  async function forget() { await store.savePrinter(null); setPrinter(null) }

  async function pair() {
    setError(null)
    try {
      await client.pairReader(boot.market.id, code.trim(), device.code)
      setCode('')
      await refreshCatalog()
    } catch (e) { fail(e) }
  }

  async function toggle(p: ProductRow, onTill: boolean) {
    setError(null)
    try {
      await client.setVisibility(p.id, !onTill)
      setProducts((ps) => ps?.map((x) => (x.id === p.id ? { ...x, pos_hidden: !onTill } : x)) ?? null)
      await refreshCatalog()
    } catch (e) { fail(e) }
  }

  async function syncNow() {
    setError(null); setNotice(null)
    try {
      const r = await syncOnce(store, client)
      if (r === 'offline') setNotice(t('Offline: nothing was sent'))
      else if (r === 'device_unknown') setError({ code: 'DEVICE_UNKNOWN', message: t("This device isn't registered in this database (it was recreated or restored): reset it in Settings") })
      else if (typeof r === 'object') setError({ code: 'CHAIN_ERROR', message: r.chainError })
      else setNotice(t('Everything is sent'))
    } catch (e) { fail(e) }
    await refreshDevice()
  }

  async function reset() {
    setResetting(false); setError(null)
    try {
      await store.resetDevice()
      window.location.reload()
    } catch (e) {
      // A device the database no longer knows can never sync: let it go unless it holds a sale.
      if ((e instanceof UnsyncedError || e instanceof SessionOpenError) && online && await syncOnce(store, client).catch(() => null) === 'device_unknown') {
        try {
          await store.resetDevice({ orphaned: true })
          window.location.reload()
        } catch (e2) {
          if (e2 instanceof UnsyncedError) setError({ code: 'UNSYNCED', message: t("This device's sales can't be sent to this database: contact your administrator") })
          else fail(e2)
        }
        return
      }
      if (e instanceof UnsyncedError) setError({ code: 'UNSYNCED', message: t('Some sales are not sent yet: sync before resetting this device') })
      else if (e instanceof SessionOpenError) setError({ code: 'SESSION_OPEN', message: t('Close the session first') })
      else fail(e)
    }
  }

  const kinds: [SavedPrinter['kind'], string][] = [['usb', 'USB'], ['serial', t('Serial')], ['bluetooth', 'Bluetooth']]
  return (
    <BannerScope>
      <Stack spacing={2} sx={{ p: 2, height: '100%', overflowY: 'auto' }}>
        <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
          <Button sx={{ minHeight: TOUCH }} onClick={onBack}><T text="Back" /></Button>
          <Typography variant="h5" component="h1"><T text="Settings" /></Typography>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            {onLeave && <Button variant="outlined" sx={{ minHeight: TOUCH }} onClick={onLeave}><T text="Leave the till" /></Button>}
            {header}
          </Stack>
        </Stack>
        <BannerSlot />
        <ErrorAlert error={error} />
        {notice && <Typography role="status">{notice}</Typography>}

        <Section title={t('Printer')}>
          <Typography>{printer ? `${t('Saved printer')}: ${printer.kind}` : t('No printer saved: tickets print through the browser')}</Typography>
          <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', gap: 1 }}>
            {kinds.map(([k, label]) => <Button key={k} variant="outlined" sx={{ minHeight: TOUCH }} onClick={() => void connect(k)}>{t('Connect')} {label}</Button>)}
            {printer && <Button sx={{ minHeight: TOUCH }} onClick={() => void testPrint()}><T text="Test print" /></Button>}
            {printer && <Button sx={{ minHeight: TOUCH }} onClick={() => void forget()}><T text="Forget printer" /></Button>}
          </Stack>
        </Section>

        <Section title="SumUp">
          <Typography>{boot.market.reader_id ? `${t('Reader')}: ${boot.market.reader_id}` : t('No reader paired')}</Typography>
          {canPair && (online ? (
            <Stack direction="row" spacing={1}>
              <TextField label={t('Pairing code')} value={code} onChange={(e) => setCode(e.target.value)} sx={{ '& .MuiOutlinedInput-root': { minHeight: TOUCH } }} />
              <Button variant="contained" sx={{ minHeight: TOUCH }} disabled={!code.trim()} onClick={() => void pair()}><T text="Pair" /></Button>
            </Stack>
          ) : <Typography color="text.secondary"><T text="Connect to pair a reader" /></Typography>)}
        </Section>

        <Section title={t('Products on the till')}>
          {!canHide ? <Typography color="text.secondary"><T text="You can't change the products on the till" /></Typography>
            : !online ? <Typography color="text.secondary"><T text="Connect to change the products on the till" /></Typography>
              : <>
                {products?.map((p) => (
                  <FormControlLabel key={p.id} label={p.name} sx={{ minHeight: TOUCH, alignItems: 'center' }} control={<Switch checked={!p.pos_hidden} onChange={(e) => void toggle(p, e.target.checked)} />} />
                ))}
                {capped && <Typography variant="caption" color="text.secondary"><T text="First 1000 shown" /></Typography>}
              </>}
        </Section>

        <Section title={t('Device')}>
          <Typography>{t('Code')}: {dev.code}</Typography>
          <Typography>{t('Last number')}: {dev.lastNumber}</Typography>
          <Typography data-testid="settings-unsynced">{t('Not sent yet')}: {pending}</Typography>
          <Stack direction="row" spacing={1}>
            <Button variant="outlined" sx={{ minHeight: TOUCH }} onClick={() => void syncNow()}><T text="Sync now" /></Button>
            <Button color="error" sx={{ minHeight: TOUCH }} onClick={() => setResetting(true)}><T text="Reset this device" /></Button>
          </Stack>
        </Section>
      </Stack>
      <Dialog open={resetting} onClose={() => setResetting(false)}>
        <DialogTitle><T text="Reset this device?" /></DialogTitle>
        <DialogContent><Typography><T text="The till forgets its device, sessions and saved printer. It registers again as a new device." /></Typography></DialogContent>
        <DialogActions>
          <Button sx={{ minHeight: TOUCH }} onClick={() => setResetting(false)}><T text="Cancel" /></Button>
          <Button variant="contained" color="error" sx={{ minHeight: TOUCH }} onClick={() => void reset()}><T text="Reset" /></Button>
        </DialogActions>
      </Dialog>
    </BannerScope>
  )
}
