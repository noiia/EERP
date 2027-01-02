'use client'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import ButtonBase from '@mui/material/ButtonBase'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import Drawer from '@mui/material/Drawer'
import LinearProgress from '@mui/material/LinearProgress'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import useMediaQuery from '@mui/material/useMediaQuery'
import { byPrefixAndName, FontAwesomeIcon, T, tabularNums, useT } from '@eerp/core-front'
import { fold } from '@/lib/fold'
import type { WireLine } from '../chain'
import { buildLine, unitPrice } from '../pricing'
import { money } from '../printer/ticket'
import type { BasketItem, BootProduct, BootVariant, Bootstrap } from '../types'
import { TilePicture } from './TilePicture'

export type { BasketItem }

export const TOUCH = 56
const LONG_PRESS_MS = 500
/** Products rendered per step: the grid grows by this much each time its end scrolls into view. */
export const PAGE = 40
const SEARCH_MS = 300

export { fold }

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
  const qtyInput = useRef<HTMLInputElement>(null)
  // MUI Dialog's focus trap leaves focus on the dialog container despite
  // TextField autoFocus, so move it into the quantity input on open.
  useEffect(() => {
    if (editing === null) return
    // Deferred: the dialog's focus trap re-asserts the container during its
    // open transition, so a synchronous focus() is undone before it settles.
    const id = setTimeout(() => qtyInput.current?.focus(), 150)
    return () => clearTimeout(id)
  }, [editing])
  const press = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const openEdit = (i: number) => { setQty(String(basket[i]!.quantity)); setEditing(i) }
  const longPress = (i: number) => ({
    onPointerDown: () => {
      clearTimeout(press.current)
      press.current = setTimeout(() => openEdit(i), LONG_PRESS_MS)
    },
    onPointerUp: () => clearTimeout(press.current),
    onPointerLeave: () => clearTimeout(press.current),
  })
  return (
    <Stack sx={{ height: '100%', minHeight: 0 }}>
      <Box sx={{ flex: 1, overflowY: 'auto' }}>
        {lines.length === 0 && <Typography color="text.secondary" sx={{ p: 2 }}><T text="The basket is empty." /></Typography>}
        {lines.map((l, i) => (
          <Stack key={`${l.product_id}:${l.variant_id ?? ''}`} direction="row" spacing={1} sx={{ alignItems: 'center', px: 1, py: 0.5, borderBottom: 1, borderColor: 'divider', userSelect: 'none' }}>
            <Box sx={{ flex: 1, minWidth: 0 }} {...longPress(i)} data-testid="basket-line">
              <Typography noWrap>{l.name}</Typography>
              <Typography variant="body2" color="text.secondary">{l.quantity} × {m(l.unit_ttc)} = {m(l.total_ttc)}</Typography>
            </Box>
            <Button variant="outlined" aria-label={`${t('Edit quantity')} (${l.name})`} sx={{ minWidth: 48, minHeight: TOUCH, px: 0, fontSize: 24 }} onClick={() => openEdit(i)}>✎</Button>
            <Button variant="outlined" aria-label={t('Remove one')} sx={{ minWidth: 48, minHeight: TOUCH, px: 0, fontSize: 24 }} onClick={() => onChange(setQuantity(basket, i, basket[i]!.quantity - 1))}>−</Button>
            <Button variant="outlined" aria-label={t('Add one')} sx={{ minWidth: 48, minHeight: TOUCH, px: 0, fontSize: 24 }} onClick={() => onChange(setQuantity(basket, i, basket[i]!.quantity + 1))}>+</Button>
          </Stack>
        ))}
      </Box>
      <Stack sx={{ borderTop: 1, borderColor: 'divider' }}>
        <Stack direction="row" sx={{ justifyContent: 'space-between', p: 1 }}>
          <Typography variant="h6"><T text="Total incl. tax" /></Typography>
          <Typography variant="h6" data-testid="basket-total" sx={{ fontFeatureSettings: '"tnum" 1, "lnum" 1' }}>{m(total)}</Typography>
        </Stack>
        <Button variant="contained" size="large" disabled={total <= 0} onClick={onPay} sx={{ minHeight: 72, fontSize: 28, m: 1 }}><T text="PAY" /></Button>
      </Stack>
      <Dialog open={editing !== null} onClose={() => setEditing(null)}>
        <DialogTitle><T text="Quantity" /></DialogTitle>
        <DialogContent sx={{ pt: 2 }}>
          <TextField fullWidth margin="dense" type="number" label={t('Quantity')} value={qty} autoFocus onChange={(e) => setQty(e.target.value)} slotProps={{ htmlInput: { ref: qtyInput, min: 0, inputMode: 'numeric', style: { fontSize: 28 } } }} />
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
export function Collection({ boot, basket, onChange, onPay, header, search }: {
  boot: Bootstrap; basket: BasketItem[]; onChange: (b: BasketItem[]) => void; onPay: () => void; header?: ReactNode
  /** Given while the catalog is still updating: asks the server for matching products, stored here or not. */
  search?: (q: string) => Promise<BootProduct[]>
}) {
  const t = useT()
  const narrow = useMediaQuery('(max-width:899.95px)')
  const [q, setQ] = useState('')
  const [found, setFound] = useState<{ q: string; products: BootProduct[] } | null>(null)
  const [picking, setPicking] = useState<BootProduct | null>(null)
  const [drawer, setDrawer] = useState(false)
  const m = (c: number) => money(c, boot.currency)
  const indexedProducts = useMemo(() => boot.products.map((product) => ({ product, key: `${fold(product.name)}\0${fold(product.reference)}` })), [boot.products])
  const shown = useMemo(() => {
    const f = fold(q.trim())
    if (!f) return boot.products
    const local = indexedProducts.filter((entry) => entry.key.includes(f)).map((entry) => entry.product)
    if (!search || found?.q !== q.trim()) return local
    const ids = new Set(found.products.map((p) => p.id)) // the server's copy is the newer one
    return [...found.products, ...local.filter((p) => !ids.has(p.id))]
  }, [q, boot.products, indexedProducts, search, found])
  const asking = Boolean(search && q.trim() && found?.q !== q.trim())
  useEffect(() => {
    const text = q.trim()
    if (!search || !text) return
    let live = true
    const id = setTimeout(() => {
      // A failed search leaves the stored products: the catalog update reports connection problems.
      void search(text).catch(() => []).then((products) => { if (live) setFound({ q: text, products }) })
    }, SEARCH_MS)
    return () => { live = false; clearTimeout(id) }
  }, [q, search])
  const [limit, setLimit] = useState(PAGE)
  const scroller = useRef<HTMLDivElement>(null)
  const sentinel = useRef<HTMLDivElement>(null)
  useEffect(() => { setLimit(PAGE); scroller.current?.scrollTo?.({ top: 0 }) }, [q]) // not on `shown`: products arriving in the background must not move the grid
  useEffect(() => {
    const el = sentinel.current
    if (!el) return
    // No IntersectionObserver (very old browsers): render everything rather than strand products.
    if (typeof IntersectionObserver === 'undefined') { setLimit(Infinity); return }
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setLimit((l) => l + PAGE) }, { root: scroller.current, rootMargin: '400px' })
    io.observe(el)
    return () => io.disconnect()
  }, [limit, shown])
  const count = basket.reduce((a, b) => a + b.quantity, 0)
  const total = basketLines(basket, boot.tax_included).reduce((a, l) => a + l.total_ttc, 0)
  const tap = (p: BootProduct) => (p.variants.length ? setPicking(p) : onChange(addToBasket(basket, p, null)))
  const basketView = <Basket boot={boot} basket={basket} onChange={onChange} onPay={onPay} />

  return (
    <Stack sx={{ height: '100%' }}>
      <Stack direction="row" spacing={1} sx={{ bgcolor: 'background.paper', borderBottom: 1, borderColor: 'divider', px: { xs: 1.5, sm: 2 }, py: 1.25, alignItems: 'center' }}>
        <TextField fullWidth placeholder={t('Search products…')} value={q} onChange={(e) => setQ(e.target.value)} slotProps={{ htmlInput: { 'aria-label': t('Search products…'), style: { fontSize: 20, height: TOUCH, boxSizing: 'border-box' } } }} />
        {header}
      </Stack>
      {search && <LinearProgress aria-label={t('Updating the products')} />}
      <Stack direction="row" sx={{ flex: 1, minHeight: 0 }}>
        {/* Scroll container stays separate from the CSS grid: a definite-height grid shrinks overflow:hidden auto rows down to 0px when many items overflow. */}
        <Box
          ref={scroller}
          sx={{
            flex: 1,
            minWidth: 0,
            overflowY: 'auto',
            backgroundColor: 'background.default',
            p: { xs: 1.5, sm: 2 },
          }}
        >
          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', sm: 'repeat(auto-fill, minmax(164px, 1fr))' },
              gridAutoRows: 'max-content',
              gap: { xs: 1.5, sm: 2 },
              alignContent: 'start',
            }}
          >
          {shown.slice(0, limit).map((p) => (
            <ButtonBase
              key={p.id}
              className="erp-launcher-tile"
              onClick={() => tap(p)}
              sx={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'stretch',
                justifyContent: 'flex-start',
                textAlign: 'left',
                width: '100%',
                bgcolor: 'background.paper',
                border: '1px solid',
                borderColor: 'divider',
                borderRadius: '8px',
                overflow: 'hidden',
                color: 'text.primary',
                '&:hover': { bgcolor: 'action.hover', borderColor: 'text.secondary' },
                '&.Mui-focusVisible': (t) => ({ outline: `2px solid ${t.erp?.focus ?? t.palette.primary.main}`, outlineOffset: 2 }),
              }}
            >
              <Box
                data-testid="pos-tile-media"
                sx={{
                  width: '100%',
                  aspectRatio: '4 / 3',
                  flexShrink: 0,
                  bgcolor: (t) => t.erp?.subtle ?? t.palette.action.hover,
                  borderBottom: '1px solid',
                  borderColor: 'divider',
                  overflow: 'hidden',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {p.picture_id ? (
                  <TilePicture id={p.picture_id} version={p.picture_version} />
                ) : (
                  <Box aria-hidden sx={{ fontSize: 28, lineHeight: 1, color: 'text.disabled', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <FontAwesomeIcon icon={byPrefixAndName.fas['box-open']} />
                  </Box>
                )}
              </Box>
              <Box sx={{ p: 1.25, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 0.75, flex: 1, minWidth: 0 }}>
                <Typography sx={{ fontWeight: 600, fontSize: '0.875rem', lineHeight: 1.3, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere', minHeight: '2.6em' }}>
                  {p.name}
                </Typography>
                <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 0.5 }}>
                  <Typography variant="body2" sx={{ color: 'primary.main', fontWeight: 700, fontVariantNumeric: tabularNums }}>
                    {m(unitPrice(p, null, boot.tax_included).unit_ttc)}
                  </Typography>
                  {p.variants.length > 0 && (
                    <Box
                      component="span"
                      data-testid="pos-tile-variants"
                      sx={{ px: 0.75, py: 0.125, borderRadius: '4px', fontSize: '0.75rem', fontWeight: 600, bgcolor: 'action.selected', color: 'primary.main', flexShrink: 0, whiteSpace: 'nowrap' }}
                    >
                      +{p.variants.length}
                    </Box>
                  )}
                </Box>
              </Box>
            </ButtonBase>
          ))}
          {limit < shown.length && <Box ref={sentinel} data-testid="more-products" sx={{ gridColumn: '1 / -1', height: 1 }} />}
          {shown.length === 0 && <Typography color="text.secondary"><T text={asking ? 'Searching…' : 'No product matches.'} /></Typography>}
          </Box>
        </Box>
        {!narrow && <Box sx={{ width: 380, bgcolor: 'background.paper', borderLeft: 1, borderColor: 'divider' }}>{basketView}</Box>}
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
