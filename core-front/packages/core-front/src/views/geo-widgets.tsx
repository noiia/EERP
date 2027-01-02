'use client'
import { useEffect, useId, useRef, useState } from 'react'
import Autocomplete from '@mui/material/Autocomplete'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import type * as Leaflet from 'leaflet'
import { useT } from '../i18n/translate'
import { useOSMSuggestions, type OSMSuggestion } from './address-widget'
import { ViewBanner } from './banner'
import { ADDRESS_SUFFIXES, fieldLabel, type GeoJSONGeometry } from './descriptor'
import { pinIcon, useLeafletMap } from './geo-map'
import { byPrefixAndName, FontAwesomeIcon } from './icons'
import { useRecentAddressStore, type RecentAddress } from './recent-addresses'
import type { WidgetProps } from './widgets'

type LonLat = [number, number]
const MAP_SX = {
  height: 280,
  minWidth: 0,
  maxWidth: '100%',
  width: '100%',
  borderRadius: '6px',
  overflow: 'hidden',
  border: 1,
  borderColor: 'divider',
}
const geoLabelSx = {
  display: 'block',
  marginBottom: 0.5,
  fontSize: '0.8125rem',
  lineHeight: '1.125rem',
  fontWeight: 600,
} as const
const geoSubLabelSx = {
  display: 'block',
  marginBottom: 0.5,
  fontSize: '0.75rem',
  lineHeight: '1rem',
  fontWeight: 500,
  color: 'text.secondary',
} as const

function asPoint(value: unknown): LonLat | null {
  const v = value as GeoJSONGeometry | null
  return v && v.type === 'Point' ? v.coordinates : null
}

/** "12 Rue X, 75001 Paris, France" from an address field's sibling columns. */
function addressLine(draft: Record<string, unknown> | undefined, prefix: string): string {
  const get = (s: (typeof ADDRESS_SUFFIXES)[number]) =>
    String(draft?.[`${prefix}_${s}`] ?? '').trim()
  const street = [get('number'), get('street')].filter(Boolean).join(' ')
  const city = [get('zip_code'), get('city')].filter(Boolean).join(' ')
  return [street, get('complement'), city, get('state'), get('country')].filter(Boolean).join(', ')
}

async function geocode(q: string): Promise<LonLat | null> {
  const res = await fetch(`/api/integrations/osm/search?q=${encodeURIComponent(q)}`).catch(
    () => null,
  )
  if (!res?.ok) return null
  const body = (await res.json().catch(() => ({}))) as { results?: OSMSuggestion[] }
  const hit = body.results?.find((r) => r.lat != null && r.lon != null)
  return hit ? [hit.lon as number, hit.lat as number] : null
}

/** Whether the workspace's OSM connector is on (BFF status route) — address
 * search and "Locate from address" can't work without it. False until known
 * and on any error. */
function useOSMEnabled(): boolean {
  const [enabled, setEnabled] = useState(false)
  useEffect(() => {
    let live = true
    fetch('/api/integrations/osm/status')
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { enabled?: boolean } | null) => live && setEnabled(body?.enabled === true))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])
  return enabled
}

/** A search suggestion in the dialog's shape: number and street on one line. */
function fromSuggestion(o: OSMSuggestion): RecentAddress {
  return {
    label: o.label,
    street: [o.number ?? '', o.street].join(' ').trim(),
    zip_code: o.zip_code,
    city: o.city,
    state: o.state,
    country: o.country,
    lat: o.lat,
    lon: o.lon,
  }
}

/** A recent address row, marked with a history icon. */
function RecentOption({ label }: { label: string }) {
  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
      <FontAwesomeIcon icon={byPrefixAndName.fas['clock-rotate-left']} style={{ opacity: 0.6 }} />
      <span>{label}</span>
    </Stack>
  )
}

/** The address search's rows: suggestions, the device's recent addresses while
 * nothing is typed, and last, as in a many2one's dropdown, "Create…", which
 * opens AddressCreateDialog for a place the search doesn't find. */
type SearchOption = OSMSuggestion | { recent: RecentAddress } | { create: true }
const CREATE_ROW: SearchOption = { create: true }
const isCreateRow = (o: SearchOption): o is { create: true } => 'create' in o
const isRecentRow = (o: SearchOption): o is { recent: RecentAddress } => 'recent' in o

const MANUAL_ADDRESS_FIELDS = [
  ['zip_code', 'Zip code'],
  ['city', 'City'],
  ['state', 'State'],
  ['country', 'Country'],
] as const
type ManualAddress = Pick<RecentAddress, 'street' | (typeof MANUAL_ADDRESS_FIELDS)[number][0]>

/** The dialog's street choices: search suggestions, or the recent addresses
 * while the field is empty. */
type StreetOption = { address: RecentAddress; recent: boolean }

/**
 * A hand-typed address for the point. "Number and street" autocompletes like
 * the address widget; a picked suggestion (or recent address) fills every
 * field and keeps its coordinates, so Create needs no new geocoding. Typing
 * over it drops them: Create then geocodes the typed address, and when the
 * connector can't find it either, the pin goes to the map's center for the
 * user to drag into place.
 */
function AddressCreateDialog({
  initial,
  onClose,
  onCreate,
}: {
  initial: string
  onClose: () => void
  onCreate: (address: RecentAddress) => Promise<void>
}) {
  const t = useT()
  const [address, setAddress] = useState<ManualAddress>({
    street: initial,
    zip_code: '',
    city: '',
    state: '',
    country: '',
  })
  const [coords, setCoords] = useState<{ lat: number; lon: number } | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const osm = useOSMSuggestions()
  const recent = useRecentAddressStore((s) => s.addresses)
  const streetOptions: StreetOption[] = address.street.trim()
    ? osm.options.map((o) => ({ address: fromSuggestion(o), recent: false }))
    : recent.map((a) => ({ address: a, recent: true }))
  const line = [
    address.street,
    [address.zip_code, address.city].filter((s) => s.trim()).join(' '),
    address.state,
    address.country,
  ]
    .map((s) => s.trim())
    .filter(Boolean)
    .join(', ')
  const edit = (patch: Partial<ManualAddress>) => {
    setAddress((a) => ({ ...a, ...patch }))
    setCoords(null)
  }
  const pick = (picked: RecentAddress) => {
    const { street, zip_code, city, state, country, lat, lon } = picked
    setAddress({ street, zip_code, city, state, country })
    setCoords(lat != null && lon != null ? { lat, lon } : null)
  }
  const submit = async () => {
    setSubmitting(true)
    try {
      await onCreate({ ...address, label: line, lat: coords?.lat ?? null, lon: coords?.lon ?? null })
      onClose()
    } finally {
      setSubmitting(false)
    }
  }
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>{t('Create an address')}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <Autocomplete<StreetOption, false, false, true>
            freeSolo
            size="small"
            options={streetOptions}
            loading={osm.loading}
            filterOptions={(o) => o}
            getOptionLabel={(o) => (typeof o === 'string' ? o : o.address.label)}
            inputValue={address.street}
            onInputChange={(_, value, reason) => {
              if (reason !== 'input') return
              edit({ street: value })
              osm.search(value)
            }}
            onChange={(_, o) => {
              if (o && typeof o !== 'string') pick(o.address)
            }}
            renderOption={(props, o) => {
              const { key, ...optionProps } = props
              return (
                <li key={key} {...optionProps}>
                  {o.recent ? <RecentOption label={o.address.label} /> : o.address.label}
                </li>
              )
            }}
            renderInput={(params) => <TextField {...params} label={t('Number and street')} />}
          />
          {MANUAL_ADDRESS_FIELDS.map(([key, label]) => (
            <TextField
              key={key}
              label={t(label)}
              size="small"
              value={address[key]}
              onChange={(e) => edit({ [key]: e.target.value })}
            />
          ))}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onClose} disabled={submitting}>
          {t('Cancel')}
        </Button>
        <Button variant="contained" onClick={() => void submit()} disabled={submitting || !line}>
          {t('Create')}
        </Button>
      </DialogActions>
    </Dialog>
  )
}

/** How long the sibling address must stay unchanged before `autoLocate`
 * geocodes it — one OSM call per settled edit, not one per keystroke. */
export const AUTO_LOCATE_DEBOUNCE_MS = 800

/**
 * geo/point — a draggable marker; click to place; address search; locate.
 *
 * widgetOptions:
 * - `search` (default true): show the "Search an address" place finder above
 *   the map; `false` hides it (e.g. when the point follows a sibling address).
 *   Its last row, "Create…", opens a dialog to type an address the search
 *   doesn't find (its street autocompletes; a typed address is geocoded on
 *   Create; not found → the map's center, to drag). The last
 *   RECENT_ADDRESS_LIMIT addresses picked or created are kept on the device
 *   (recent-addresses.ts) and offered while the search is empty.
 * - `address`: the prefix of a sibling `type: 'address'` field — enables
 *   "Locate from address".
 * - `autoLocate` (with `address`): geocode the sibling address through the
 *   workspace's OSM connector whenever it is edited, and move the point there.
 *   Loading or switching records never geocodes — only a genuine edit does.
 */
export function GeoPointWidget({ field, value, onChange, disabled, draft }: WidgetProps) {
  const t = useT()
  const container = useRef<HTMLDivElement | null>(null)
  const { L, map } = useLeafletMap(container, !disabled)
  const marker = useRef<Leaflet.Marker | null>(null)
  const point = asPoint(value)
  const { options, search } = useOSMSuggestions()
  const [locating, setLocating] = useState(false)
  const [notFound, setNotFound] = useState(false)
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState<string | null>(null)
  const osmEnabled = useOSMEnabled()
  const recent = useRecentAddressStore((s) => s.addresses)
  const remember = useRecentAddressStore((s) => s.remember)
  const addressPrefix =
    typeof field.widgetOptions?.address === 'string' ? field.widgetOptions.address : null
  const showSearch = field.widgetOptions?.search !== false
  const autoLocate = addressPrefix !== null && field.widgetOptions?.autoLocate === true
  const draftRecord = draft as Record<string, unknown> | undefined
  const currentAddress = addressPrefix ? addressLine(draftRecord, addressPrefix) : ''
  const recordId = draftRecord?.id

  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const set = (ll: LonLat | null) =>
    onChangeRef.current(ll ? { type: 'Point', coordinates: ll } : null)
  const setRef = useRef(set)
  setRef.current = set

  const latRef = useRef<HTMLInputElement | null>(null)
  const lonRef = useRef<HTMLInputElement | null>(null)
  const searchId = useId()
  const latId = useId()
  const lonId = useId()
  // Last coordinates emitted through the inputs, so an Enter followed by
  // the blur of the same edit emits once even before the parent re-renders.
  const lastEmittedRef = useRef<string | null>(
    point ? `${point[0]},${point[1]}` : null,
  )
  useEffect(() => {
    lastEmittedRef.current = point ? `${point[0]},${point[1]}` : null
  }, [point?.[0], point?.[1]])

  /** Rewrite both uncontrolled inputs from the current point (clear when
   * there is none), so a rejected edit never lingers in the fields. */
  const syncInputsToPoint = () => {
    if (latRef.current) latRef.current.value = point ? String(point[1]) : ''
    if (lonRef.current) lonRef.current.value = point ? String(point[0]) : ''
  }

  /** Keyboard equivalent of clicking/dragging on the map: commit the two
   * coordinate inputs (both must be non-empty, parse and be in range) with
   * no geocoding. Rejected input is reset to the current point. */
  const commitCoordinates = () => {
    const rawLat = latRef.current?.value ?? ''
    const rawLon = lonRef.current?.value ?? ''
    // Number('') and Number(' ') are 0: an empty field must never become 0.
    if (rawLat.trim() === '' || rawLon.trim() === '') {
      syncInputsToPoint()
      return
    }
    const lat = Number(rawLat)
    const lon = Number(rawLon)
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      syncInputsToPoint()
      return
    }
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      syncInputsToPoint()
      return
    }
    const key = `${lon},${lat}`
    if (lastEmittedRef.current === key) return
    if (point && point[0] === lon && point[1] === lat) {
      syncInputsToPoint()
      return
    }
    lastEmittedRef.current = key
    set([lon, lat])
  }

  // Map clicks place the point (editable maps only).
  useEffect(() => {
    if (!map || disabled) return
    const onClick = (e: Leaflet.LeafletMouseEvent) => setRef.current([e.latlng.lng, e.latlng.lat])
    map.on('click', onClick)
    return () => {
      map.off('click', onClick)
    }
  }, [map, disabled])

  // A new map (disabled toggled, remount) starts without our old marker.
  useEffect(
    () => () => {
      marker.current?.remove()
      marker.current = null
    },
    [map],
  )

  // Keep the marker in sync with the value.
  useEffect(() => {
    if (!L || !map) return
    if (!point) {
      marker.current?.remove()
      marker.current = null
      return
    }
    const latlng: [number, number] = [point[1], point[0]]
    if (marker.current) marker.current.setLatLng(latlng)
    else {
      marker.current = L.marker(latlng, { icon: pinIcon(L), draggable: !disabled }).addTo(map)
      marker.current.on('dragend', () => {
        const ll = marker.current?.getLatLng()
        if (ll) setRef.current([ll.lng, ll.lat])
      })
    }
    map.setView(latlng, Math.max(map.getZoom?.() ?? 13, 13))
  }, [L, map, point?.[0], point?.[1], disabled])

  const locate = async () => {
    if (!addressPrefix) return
    setLocating(true)
    setNotFound(false)
    try {
      const found = await geocode(currentAddress)
      if (found) set(found)
      else setNotFound(true)
    } finally {
      setLocating(false)
    }
  }

  // A completed address (the create dialog's, or a recent one): its own
  // coordinates, else geocoded, else the map's center. Remembered either way.
  const placeAddress = async (address: RecentAddress) => {
    setNotFound(false)
    const found: LonLat | null =
      address.lat != null && address.lon != null
        ? [address.lon, address.lat]
        : await geocode(address.label)
    remember(found ? { ...address, lon: found[0], lat: found[1] } : address)
    if (found) return set(found)
    const center = map?.getCenter()
    if (center) set([center.lng, center.lat])
    setNotFound(true)
  }

  // autoLocate: follow the sibling address. The baseline is the address as
  // loaded (re-taken when the record changes), so only an edit geocodes.
  const located = useRef({ recordId, address: currentAddress })
  useEffect(() => {
    if (located.current.recordId !== recordId) {
      located.current = { recordId, address: currentAddress }
      return
    }
    if (!autoLocate || disabled || !osmEnabled) return
    if (currentAddress === located.current.address) return
    let live = true
    const timer = setTimeout(() => {
      located.current = { recordId, address: currentAddress }
      if (!currentAddress) return
      setNotFound(false)
      void geocode(currentAddress).then((found) => {
        if (!live) return
        if (found) setRef.current(found)
        else setNotFound(true)
      })
    }, AUTO_LOCATE_DEBOUNCE_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [autoLocate, disabled, osmEnabled, currentAddress, recordId])

  return (
    <Box>
      {!field.hideLabel && (
        <Typography
          component="div"
          sx={{ ...geoLabelSx, color: disabled ? 'text.secondary' : 'text.primary' }}
        >
          {t(fieldLabel(field))}
        </Typography>
      )}
      <Stack spacing={1.5}>
        {!disabled && (
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { sm: 'flex-end' } }}>
            {osmEnabled && showSearch && (
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Box component="label" htmlFor={searchId} sx={geoSubLabelSx}>
                  {t('Search an address')}
                </Box>
                <Autocomplete<SearchOption>
                  id={searchId}
                  size="small"
                  options={[
                    ...(query.trim() ? options : recent.map((a) => ({ recent: a }))),
                    CREATE_ROW,
                  ]}
                  filterOptions={(o) => o}
                  getOptionLabel={(o) =>
                    isCreateRow(o) ? '' : isRecentRow(o) ? o.recent.label : o.label
                  }
                  onInputChange={(_, q, reason) => {
                    if (reason !== 'input') return
                    setQuery(q)
                    search(q)
                  }}
                  onChange={(_, o) => {
                    if (!o) return
                    if (isCreateRow(o)) {
                      search('') // drops the pending debounced search: the dialog takes over
                      setCreating(query)
                    }
                    else if (isRecentRow(o)) void placeAddress(o.recent)
                    else if (o.lat != null && o.lon != null) {
                      remember(fromSuggestion(o))
                      set([o.lon, o.lat])
                    }
                  }}
                  renderOption={(props, o) => {
                    const { key, ...optionProps } = props
                    return (
                      <li key={key} {...optionProps}>
                        {isCreateRow(o) ? (
                          <Typography component="span" color="primary">
                            {t('Create…')}
                          </Typography>
                        ) : isRecentRow(o) ? (
                          <RecentOption label={o.recent.label} />
                        ) : (
                          o.label
                        )}
                      </li>
                    )
                  }}
                  renderInput={(params) => <TextField {...params} size="small" />}
                />
              </Box>
            )}
            {osmEnabled && addressPrefix && (
              <Button
                variant="outlined"
                size="small"
                onClick={() => void locate()}
                disabled={locating}
              >
                {t('Locate from address')}
              </Button>
            )}
            {point && (
              <Button size="small" onClick={() => set(null)}>
                {t('Clear')}
              </Button>
            )}
          </Stack>
        )}
        {creating !== null && (
          <AddressCreateDialog
            initial={creating}
            onClose={() => setCreating(null)}
            onCreate={placeAddress}
          />
        )}
        {/* A warning in the form's banner slot (banner.tsx). */}
        <ViewBanner status="warning" open={notFound}>
          {t('Address not found')}
        </ViewBanner>
        <Box ref={container} sx={MAP_SX} data-testid="geo-map" />
        <Box
          key={`coords-${point?.[0] ?? ''}-${point?.[1] ?? ''}`}
          sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 1.5, minWidth: 0 }}
        >
          <Box sx={{ minWidth: 0 }}>
            <Box component="label" htmlFor={latId} sx={geoSubLabelSx}>
              {t('Latitude')}
            </Box>
            <TextField
              id={latId}
              fullWidth
              inputRef={latRef}
              type="number"
              inputMode="decimal"
              slotProps={{ htmlInput: { step: "any" } }}
              disabled={disabled}
              defaultValue={point ? String(point[1]) : ''}
              onBlur={commitCoordinates}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitCoordinates()
              }}
            />
          </Box>
          <Box sx={{ minWidth: 0 }}>
            <Box component="label" htmlFor={lonId} sx={geoSubLabelSx}>
              {t('Longitude')}
            </Box>
            <TextField
              id={lonId}
              fullWidth
              inputRef={lonRef}
              type="number"
              inputMode="decimal"
              slotProps={{ htmlInput: { step: "any" } }}
              disabled={disabled}
              defaultValue={point ? String(point[0]) : ''}
              onBlur={commitCoordinates}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitCoordinates()
              }}
            />
          </Box>
        </Box>
      </Stack>
    </Box>
  )
}

/** The outer ring of a Polygon value, without its closing repeat. */
function ringOf(value: unknown): LonLat[] {
  const v = value as GeoJSONGeometry | null
  if (!v || v.type !== 'Polygon') return []
  const ring = v.coordinates[0] ?? []
  return ring.slice(0, Math.max(ring.length - 1, 0))
}

/** geo/shape — a minimal polygon editor: click adds a vertex, drag moves one,
 * clicking a vertex removes it. Stored lines/multipolygons show read-only. */
export function GeoShapeWidget({ field, value, onChange, disabled }: WidgetProps) {
  const t = useT()
  const container = useRef<HTMLDivElement | null>(null)
  const { L, map } = useLeafletMap(container, !disabled)
  const [vertices, setVertices] = useState<LonLat[]>(() => ringOf(value))
  const verticesRef = useRef<LonLat[]>(vertices)
  const lastEmitted = useRef<string>(JSON.stringify(value ?? null))
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const layers = useRef<{ remove: () => void }[]>([])
  const editable = !disabled && (value == null || (value as GeoJSONGeometry).type === 'Polygon')

  const emit = (next: LonLat[]) => {
    verticesRef.current = next
    setVertices(next)
    // Fewer than 3 vertices is no polygon: clear a previously emitted one.
    // In-progress 1-2 vertices stay local.
    const out: GeoJSONGeometry | null =
      next.length >= 3 ? { type: 'Polygon', coordinates: [[...next, next[0]]] } : null
    const key = JSON.stringify(out)
    if (out === null && lastEmitted.current === key) return
    lastEmitted.current = key
    onChangeRef.current(out)
  }
  const emitRef = useRef(emit)
  emitRef.current = emit

  // External change (cancel, revert, reload): adopt the new value's ring.
  useEffect(() => {
    const key = JSON.stringify(value ?? null)
    if (key === lastEmitted.current) return
    lastEmitted.current = key
    const ring = ringOf(value)
    verticesRef.current = ring
    setVertices(ring)
  }, [value])

  useEffect(() => {
    if (!map || !editable) return
    const onClick = (e: Leaflet.LeafletMouseEvent) =>
      emitRef.current([...verticesRef.current, [e.latlng.lng, e.latlng.lat]])
    map.on('click', onClick)
    return () => {
      map.off('click', onClick)
    }
  }, [map, editable])

  // A new map starts without our old layers.
  useEffect(
    () => () => {
      for (const layer of layers.current) layer.remove()
      layers.current = []
    },
    [map],
  )

  // Redraw the polygon and its vertex handles.
  useEffect(() => {
    if (!L || !map) return
    for (const layer of layers.current) layer.remove()
    layers.current = []
    const v = value as GeoJSONGeometry | null
    if (v && v.type !== 'Polygon') {
      const shape =
        v.type === 'LineString'
          ? L.polyline(v.coordinates.map(([lon, lat]) => [lat, lon] as [number, number])).addTo(map)
          : v.type === 'MultiPolygon'
            ? L.polygon(
                v.coordinates.map((poly) =>
                  poly.map((ring) => ring.map(([lon, lat]) => [lat, lon] as [number, number])),
                ),
              ).addTo(map)
            : null
      if (shape) {
        layers.current.push(shape)
        map.fitBounds(shape.getBounds())
      }
      return
    }
    if (vertices.length >= 2) {
      const poly = L.polygon(vertices.map(([lon, lat]) => [lat, lon] as [number, number])).addTo(
        map,
      )
      layers.current.push(poly)
    }
    if (editable) {
      vertices.forEach(([lon, lat], i) => {
        const handle = L.marker([lat, lon], { icon: pinIcon(L), draggable: true }).addTo(map)
        handle.on('dragend', () => {
          const ll = handle.getLatLng()
          emitRef.current(verticesRef.current.map((p, j) => (j === i ? [ll.lng, ll.lat] : p)))
        })
        handle.on('click', () => emitRef.current(verticesRef.current.filter((_, j) => j !== i)))
        layers.current.push(handle)
      })
    }
  }, [L, map, vertices, editable, value])

  return (
    <Box>
      {!field.hideLabel && (
        <Typography
          component="div"
          sx={{ ...geoLabelSx, color: disabled ? 'text.secondary' : 'text.primary' }}
        >
          {t(fieldLabel(field))}
        </Typography>
      )}
      <Stack spacing={1}>
        {editable && (
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
            <Typography variant="body2" color="text.secondary">
              {t('Click the map to add points; click a point to remove it.')}
            </Typography>
            {vertices.length > 0 && (
              <Button size="small" onClick={() => emit([])}>
                {t('Clear')}
              </Button>
            )}
          </Stack>
        )}
        <Box ref={container} sx={MAP_SX} data-testid="geo-map" />
      </Stack>
    </Box>
  )
}
