'use client'
import { useMemo, useRef, useState, type ReactNode } from 'react'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import Drawer from '@mui/material/Drawer'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import useMediaQuery from '@mui/material/useMediaQuery'
import { T, useT } from '@eerp/core-front'
import type { WireLine } from '../chain'
import { buildLine, unitPrice } from '../pricing'
import { money } from '../printer/ticket'
import type { BootProduct, BootVariant, Bootstrap } from '../types'

export interface BasketItem { product: BootProduct; variant: BootVariant | null; quantity: number }

export const TOUCH = 56
const LONG_PRESS_MS = 500

/** Case- and accent-insensitive: "miel" finds "Miel", "creme" finds "Crème". */
export const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

export function basketLines(basket: BasketItem[], included: boolean): WireLine[] {
  return basket.map((b) => ({
    ...buildLine(b.product, b.variant, b.quantity, included),
    name: b.variant ? `${b.product.name} (${b.variant.name})` : b.product.name,
  }))
}

const sameItem = (b: BasketItem, p: BootProduct, v: BootVariant | null) => b.product.id === p.id && (b.variant?.id ?? null) === (v?.id ?? null)

export function addToBasket(basket: BasketItem[], p: BootProduct, v: BootVariant | null, n = 1): BasketItem[] {
  const i = basket.findIndex((b) => sameItem(b, p, v))
  if (i < 0) return n > 0 ? [...basket, { product: p, variant: v, quantity: n }] : basket
  return setQuantity(basket, i, basket[i]!.quantity + n)
}

export function setQuantity(basket: BasketItem[], i: number, quantity: number): BasketItem[] {
  return quantity > 0 ? basket.map((b, j) => (j === i ? { ...b, quantity } : b)) : basket.filter((_, j) => j !== i)
}

function Basket({ boot, basket, onChange, onPay }: { boot: Bootstrap; basket: BasketItem[]; onChange: (b: BasketItem[]) => void; onPay: () => void }) {
  const t = useT()
  const m = (c: number) => money(c, boot.currency)
  const lines = basketLines(basket, boot.tax_included)
  const total = lines.reduce((a, l) => a + l.total_ttc, 0)
  const [editing, setEditing] = useState<number | null>(null)
  const [qty, setQty] = useState('')
  const press = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const longPress = (i: number) => ({
    onPointerDown: () => {
      clearTimeout(press.current)
      press.current = setTimeout(() => { setQty(String(basket[i]!.quantity)); setEditing(i) }, LONG_PRESS_MS)
    },
    onPointerUp: () => clearTimeout(press.current),
    onPointerLeave: () => clearTimeout(press.current),
  })
  return (
    <Stack sx={{ height: '100%', minHeight: 0 }}>
      <Box sx={{ flex: 1, overflowY: 'auto' }}>
        {lines.length === 0 && <Typography color="text.secondary" sx={{ p: 2 }}><T text="The basket is empty." /></Typography>}
        {lines.map((l, i) => (
          <Stack key={`${l.product_id}:${l.variant_id ?? ''}`} direction="row" spacing={1} sx={{ alignItems: 'center', px: 1, py: 0.5, userSelect: 'none' }} {...longPress(i)} data-testid="basket-line">
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography noWrap>{l.name}</Typography>
              <Typography variant="body2" color="text.secondary">{l.quantity} × {m(l.unit_ttc)} = {m(l.total_ttc)}</Typography>
            </Box>
            <Button variant="outlined" aria-label={t('Remove one')} sx={{ minWidth: TOUCH, minHeight: TOUCH, fontSize: 24 }} onClick={() => onChange(setQuantity(basket, i, basket[i]!.quantity - 1))}>−</Button>
            <Button variant="outlined" aria-label={t('Add one')} sx={{ minWidth: TOUCH, minHeight: TOUCH, fontSize: 24 }} onClick={() => onChange(setQuantity(basket, i, basket[i]!.quantity + 1))}>+</Button>
          </Stack>
        ))}
      </Box>
      <Stack direction="row" sx={{ justifyContent: 'space-between', p: 1 }}>
        <Typography variant="h6"><T text="Total incl. tax" /></Typography>
        <Typography variant="h6" data-testid="basket-total">{m(total)}</Typography>
      </Stack>
      <Button variant="contained" size="large" disabled={total <= 0} onClick={onPay} sx={{ minHeight: 72, fontSize: 28, m: 1 }}><T text="PAY" /></Button>
      <Dialog open={editing !== null} onClose={() => setEditing(null)}>
        <DialogTitle><T text="Quantity" /></DialogTitle>
        <DialogContent>
          <TextField type="number" label={t('Quantity')} value={qty} autoFocus onChange={(e) => setQty(e.target.value)} slotProps={{ htmlInput: { min: 0, inputMode: 'numeric', style: { fontSize: 28 } } }} />
        </DialogContent>
        <DialogActions>
          <Button sx={{ minHeight: TOUCH }} onClick={() => setEditing(null)}><T text="Cancel" /></Button>
          <Button variant="contained" sx={{ minHeight: TOUCH }} disabled={!/^\d+$/.test(qty)} onClick={() => { onChange(setQuantity(basket, editing!, Number(qty))); setEditing(null) }}><T text="OK" /></Button>
        </DialogActions>
      </Dialog>
    </Stack>
  )
}

/** New collection: product grid + search on the left, basket on the right (a bottom drawer below 900 px). */
export function Collection({ boot, basket, onChange, onPay, header }: { boot: Bootstrap; basket: BasketItem[]; onChange: (b: BasketItem[]) => void; onPay: () => void; header?: ReactNode }) {
  const t = useT()
  const narrow = useMediaQuery('(max-width:899.95px)')
  const [q, setQ] = useState('')
  const [picking, setPicking] = useState<BootProduct | null>(null)
  const [drawer, setDrawer] = useState(false)
  const m = (c: number) => money(c, boot.currency)
  const shown = useMemo(() => {
    const f = fold(q.trim())
    return f ? boot.products.filter((p) => fold(p.name).includes(f) || fold(p.reference).includes(f)) : boot.products
  }, [q, boot.products])
  const count = basket.reduce((a, b) => a + b.quantity, 0)
  const total = basketLines(basket, boot.tax_included).reduce((a, l) => a + l.total_ttc, 0)
  const tap = (p: BootProduct) => (p.variants.length ? setPicking(p) : onChange(addToBasket(basket, p, null)))
  const basketView = <Basket boot={boot} basket={basket} onChange={onChange} onPay={onPay} />

  return (
    <Stack sx={{ height: '100%' }}>
      <Stack direction="row" spacing={1} sx={{ p: 1, alignItems: 'center' }}>
        <TextField fullWidth placeholder={t('Search products…')} value={q} onChange={(e) => setQ(e.target.value)} slotProps={{ htmlInput: { 'aria-label': t('Search products…'), style: { fontSize: 20, height: TOUCH, boxSizing: 'border-box' } } }} />
        {header}
      </Stack>
      <Stack direction="row" sx={{ flex: 1, minHeight: 0 }}>
        <Box sx={{ flex: 1, overflowY: 'auto', p: 1, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: 1, alignContent: 'start' }}>
          {shown.map((p) => (
            <Button key={p.id} variant="outlined" onClick={() => tap(p)} sx={{ minHeight: 112, flexDirection: 'column', textTransform: 'none' }}>
              <Typography sx={{ fontWeight: 600 }}>{p.name}</Typography>
              <Typography variant="body2">{m(unitPrice(p, null, boot.tax_included).unit_ttc)}</Typography>
            </Button>
          ))}
          {shown.length === 0 && <Typography color="text.secondary"><T text="No product matches." /></Typography>}
        </Box>
        {!narrow && <Box sx={{ width: 380, borderLeft: 1, borderColor: 'divider' }}>{basketView}</Box>}
      </Stack>
      {narrow && (
        <>
          <Stack direction="row" spacing={1} sx={{ p: 1, borderTop: 1, borderColor: 'divider' }}>
            <Button variant="outlined" sx={{ flex: 1, minHeight: TOUCH }} onClick={() => setDrawer(true)}><T text="Basket" /> ({count}) · {m(total)}</Button>
            <Button variant="contained" sx={{ minHeight: TOUCH, minWidth: 120, fontSize: 22 }} disabled={total <= 0} onClick={onPay}><T text="PAY" /></Button>
          </Stack>
          <Drawer anchor="bottom" open={drawer} onClose={() => setDrawer(false)} slotProps={{ paper: { sx: { height: '70dvh' } } }}>{basketView}</Drawer>
        </>
      )}
      <Dialog open={picking !== null} onClose={() => setPicking(null)} fullWidth maxWidth="xs">
        <DialogTitle>{picking?.name}</DialogTitle>
        <DialogContent>
          <Stack spacing={1}>
            {picking?.variants.map((v) => (
              <Button key={v.id} variant="outlined" sx={{ minHeight: TOUCH, justifyContent: 'space-between', textTransform: 'none' }} onClick={() => { onChange(addToBasket(basket, picking, v)); setPicking(null) }}>
                <span>{v.name}</span><span>{m(unitPrice(picking, v, boot.tax_included).unit_ttc)}</span>
              </Button>
            ))}
          </Stack>
        </DialogContent>
        <DialogActions><Button sx={{ minHeight: TOUCH }} onClick={() => setPicking(null)}><T text="Cancel" /></Button></DialogActions>
      </Dialog>
    </Stack>
  )
}
