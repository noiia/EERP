'use client'
import { TextPastelWidget } from './pastel-widget'
import { forwardRef, useId, useState, type ComponentType } from 'react'
import Box from '@mui/material/Box'
import FormControlLabel from '@mui/material/FormControlLabel'
import FormHelperText from '@mui/material/FormHelperText'
import { RelationDependenciesWidget } from './dependencies-widget'
import type { InputBaseComponentProps } from '@mui/material/InputBase'
import IconButton from '@mui/material/IconButton'
import InputAdornment from '@mui/material/InputAdornment'
import MenuItem from '@mui/material/MenuItem'
import Radio from '@mui/material/Radio'
import RadioGroup from '@mui/material/RadioGroup'
import Rating from '@mui/material/Rating'
import Switch from '@mui/material/Switch'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableCell from '@mui/material/TableCell'
import TableHead from '@mui/material/TableHead'
import TableContainer from '@mui/material/TableContainer'
import TableRow from '@mui/material/TableRow'
import TextField from '@mui/material/TextField'
import Tooltip from '@mui/material/Tooltip'
import Typography from '@mui/material/Typography'
import { HtmlEditor } from './lazy-widgets'
import { useT } from '../i18n/translate'
import { fieldLabel, resolveWidget, type FieldDescriptor, type JsonValue } from './descriptor'
import { AddressWidget } from './address-widget'
import { MindmapWidget } from './mindmap-widget'
import { CodeWidget, ScheduleWidget } from './code-widget'
import { DistanceWidget } from './distance-widget'
import { GeoPointWidget, GeoShapeWidget } from './geo-widgets'
import { RelationCarouselWidget } from './carousel-widget'
import { RelationSummaryWidget } from './relation-summary-widget'
import { useAccountsStore } from './accounts-store'
import { useCompanyStore } from './company-store'
import { byPrefixAndName, FontAwesomeIcon } from './icons'
import { isHexColor } from './palette'
import { PasswordRules, usePasswordPolicy, usePasswordPolicyOps } from './password-policy'
import { BooleanFileWidget } from './file-widgets'
import { BooleanPictureWidget, BooleanSignatureWidget } from './picture-widgets'
import {
  RelationColorTagsWidget,
  RelationListWidget,
  RelationSearchWidget,
  RelationTagsWidget,
  TaxTotalsWidget,
} from './relation-widgets'
import { exactIfRounded, useNumberFormat } from './format-store'
import { tabularNums } from './tokens'
import { useFieldError } from './form-context'

// The widget layer: one component per (type, widget) pair of the FIELD_WIDGETS
// matrix. Engine-internal — modules select widgets DECLARATIVELY on their field
// descriptors; nothing here is part of the module ABI. The form renderer
// dispatches through fieldWidget(); numeric widgets format exclusively through
// useNumberFormat(), so the workspace separators apply app-wide with zero widget
// code change (docs/roadmaps/field-widgets.md, Phase 1).

export interface WidgetProps {
  field: FieldDescriptor
  value: unknown
  onChange: (value: unknown) => void
  /** Render inert (computed fields — the engine owns their value). */
  disabled?: boolean
  /**
   * Anchor context for service-backed widgets (picture/signature): the Go
   * entity (= table) and the record's id. `recordId` is null until the record
   * first saves — those widgets render a hint instead of an upload surface.
   * Plain value widgets ignore both.
   */
  entity?: string
  recordId?: string | null
  /**
   * Set a SIBLING field's value directly (bypassing this widget's own
   * `onChange`) — the same `setField` the form store already exposes to
   * every other field, threaded down for the one legitimate case a widget
   * needs it: SelectionLinkedWidget patching other fields from
   * widgetOptions.presets. Every other widget ignores it.
   */
  onChangeField?: (name: string, value: unknown) => void
  /**
   * The record's full current draft — sibling field values, read-only. Most
   * widgets only ever need their own `value`; this exists for the rare
   * composite widget that owns SEVERAL real sibling columns at once (e.g. an
   * `type: 'address'` field's number/street/city/... columns) and needs to
   * read them to render, the read-side counterpart to `onChangeField`'s
   * write side. Optional and best-effort: a widget that ignores it behaves
   * exactly as before.
   */
  draft?: Record<string, unknown>
}

// ── shared standard-field chrome ──────────────────────────────────────────────

/**
 * The one persistent label for standard fields (DESIGN.md Forms and
 * validation): a label token (13/18, weight 600) sitting 4 px above its
 * control, never inset into the box. A required field gets a visible `*`
 * and the input itself carries `required`/`aria-required` via
 * `fieldHtmlInput`. With `hideLabel` the label is visually hidden but
 * still associated by `htmlFor`, so the control keeps its accessible name.
 */
export function FieldLabel({
  field,
  htmlFor,
  id,
  disabled,
}: {
  field: FieldDescriptor
  htmlFor?: string
  /** Element id for controls named via aria-labelledby (selects, radio groups). */
  id?: string
  disabled?: boolean
}) {
  const t = useT()
  if (field.hideLabel) {
    return (
      <Box
        component="label"
        htmlFor={htmlFor}
        sx={{
          position: 'absolute',
          width: 1,
          height: 1,
          margin: -1,
          padding: 0,
          overflow: 'hidden',
          clip: 'rect(0, 0, 0, 0)',
          whiteSpace: 'nowrap',
          border: 0,
        }}
      >
        {t(fieldLabel(field))}
      </Box>
    )
  }
  return (
    <Box
      component="label"
      id={id}
      htmlFor={htmlFor}
      sx={{
        display: 'block',
        marginBottom: 0.5,
        fontSize: '0.8125rem',
        lineHeight: '1.125rem',
        fontWeight: 600,
        color: disabled ? 'text.secondary' : 'text.primary',
      }}
    >
      {t(fieldLabel(field))}
      {field.required ? (
        <span aria-hidden="true">{' *'}</span>
      ) : null}
    </Box>
  )
}

/** Scoped validation feedback for one field: MUI's error border plus the
 * single linked helper (which also gives the input aria-invalid and an
 * aria-describedby pointing at it). Empty when the field has no error. */
function useFieldErrorProps(field: FieldDescriptor): { error?: boolean; helperText?: string } {
  const message = useFieldError(field.name)
  return message ? { error: true, helperText: message } : {}
}

/** Programmatic required state for a standard input, plus caller extras. */
function fieldHtmlInput<T extends Record<string, unknown>>(
  field: FieldDescriptor,
  extra: T = {} as T,
): T & { required: boolean; 'aria-required': boolean } {
  return { ...extra, required: Boolean(field.required), 'aria-required': Boolean(field.required) }
}

/** Shared defaults for standard single-line fields: 44 px touch height,
 * 16 px touch text, and 4 px helpers (DESIGN.md Layout / Forms). The 40 px
 * desktop height, radius and focus ring come from the theme. */
const standardFieldSx = {
  '& .MuiOutlinedInput-root': {
    '@media (pointer: coarse)': { minHeight: 44 },
  },
  '& .MuiInputBase-input': {
    '@media (pointer: coarse)': { fontSize: '1rem', lineHeight: '1.5rem' },
  },
  '& .MuiFormHelperText-root': { marginTop: '4px' },
} as const

/** Numeric fields: end-aligned tabular figures on top of the shared defaults. */
const numericFieldSx = {
  ...standardFieldSx,
  '& .MuiInputBase-input': {
    textAlign: 'right',
    fontVariantNumeric: tabularNums,
    '@media (pointer: coarse)': { fontSize: '1rem', lineHeight: '1.5rem' },
  },
} as const

// ── text ──────────────────────────────────────────────────────────────────────

function TextSimpleWidget({ field, value, onChange, disabled }: WidgetProps) {
  const id = useId()
  const errorProps = useFieldErrorProps(field)
  return (
    <Box>
      <FieldLabel field={field} htmlFor={id} disabled={disabled} />
      <TextField
        id={id}
        disabled={disabled}
        fullWidth
        value={(value as string) ?? ''}
        onChange={(e) => onChange(e.target.value)}
        slotProps={{ htmlInput: fieldHtmlInput(field) }}
        sx={standardFieldSx}
        {...errorProps}
      />
    </Box>
  )
}

/**
 * A hex-color swatch + hex TextField, wired to the generic form draft instead
 * of useUiStore (Settings -> Global settings -> Colors' AppearanceSettings.tsx
 * edits the brand palette directly; this is the same visual pattern for an
 * ordinary `type: 'text'` field, e.g. report_page_format's color overrides).
 * An invalid hex string still round-trips through onChange as typed — the
 * TextField just flags it — so a mid-edit value ("#12") isn't clobbered.
 */
function TextColorWidget({ field, value, onChange, disabled }: WidgetProps) {
  const t = useT()
  const raw = typeof value === 'string' ? value : ''
  const valid = isHexColor(raw)
  const fieldError = useFieldError(field.name)
  const id = useId()
  return (
    <Box>
      <FieldLabel field={field} htmlFor={id} disabled={disabled} />
      <Box sx={{ display: 'flex', gap: 1.5, alignItems: 'flex-start' }}>
        <Box
          component="input"
          type="color"
          aria-label={`${fieldLabel(field)} swatch`}
        value={valid ? raw : '#000000'}
        disabled={disabled}
        onChange={(e: React.ChangeEvent<HTMLInputElement>) => onChange(e.target.value)}
        sx={{
          width: 32,
          height: 32,
          mt: '4px',
          flexShrink: 0,
          p: 0,
          border: 'none',
          borderRadius: '50%',
          background: 'none',
          cursor: disabled ? 'default' : 'pointer',
          overflow: 'hidden',
          appearance: 'none',
          WebkitAppearance: 'none',
          boxShadow: (t) => `inset 0 0 0 1px ${t.palette.divider}`,
          '&::-webkit-color-swatch-wrapper': { p: 0 },
          '&::-webkit-color-swatch': { border: 'none', borderRadius: '50%' },
          '&::-moz-color-swatch': { border: 'none', borderRadius: '50%' },
        }}
      />
        <TextField
          id={id}
          disabled={disabled}
          fullWidth
          value={raw}
          error={Boolean(fieldError) || (raw !== '' && !valid)}
          helperText={fieldError ?? (raw !== '' && !valid ? t('Enter a hex color, e.g. #1E293B') : undefined)}
          onChange={(e) => onChange(e.target.value)}
          slotProps={{ htmlInput: fieldHtmlInput(field) }}
          sx={standardFieldSx}
        />
      </Box>
    </Box>
  )
}

/**
 * A masked TextField for a write-only credential (e.g. Users.password) — an
 * eye/eye-slash IconButton toggles plain-text visibility, same "still
 * round-trips through onChange as typed" lightness as text/color and
 * text/url. Under it, the workspace password rules tick live while typing when
 * the host provides the policy (PasswordPolicyOpsProvider); the server's 422
 * stays the real gate. Local `visible` state only, never
 * persisted — reopening the form always starts masked.
 */
function TextPasswordWidget({ field, value, onChange, disabled }: WidgetProps) {
  const t = useT()
  const [visible, setVisible] = useState(false)
  // The workspace's rules, live, once the host provides the policy (#114).
  const policyOps = usePasswordPolicyOps()
  const policy = usePasswordPolicy(policyOps?.get)
  const typed = (value as string) ?? ''
  const id = useId()
  const errorProps = useFieldErrorProps(field)
  return (
    <Box>
      <FieldLabel field={field} htmlFor={id} disabled={disabled} />
      <TextField
        id={id}
        disabled={disabled}
        fullWidth
        type={visible ? 'text' : 'password'}
        {...errorProps}
        autoComplete="new-password"
        value={(value as string) ?? ''}
        onChange={(e) => onChange(e.target.value)}
        slotProps={{
          htmlInput: fieldHtmlInput(field),
          input: {
            endAdornment: (
              <InputAdornment position="end">
                <IconButton
                  aria-label={visible ? t('Hide password') : t('Show password')}
                  onClick={() => setVisible((v) => !v)}
                  edge="end"
                  size="small"
                >
                  <FontAwesomeIcon
                    icon={byPrefixAndName.fas[visible ? 'eye-slash' : 'eye']}
                    size="sm"
                  />
                </IconButton>
              </InputAdornment>
            ),
          },
        }}
        sx={standardFieldSx}
      />
      {policyOps && typed !== '' && <PasswordRules policy={policy} password={typed} />}
    </Box>
  )
}

/**
 * A plain TextField that treats its string value as a URL: a trailing
 * open-in-new-tab IconButton, disabled while the field is empty (nothing to
 * open) — no format validation beyond that, matching text/color's "still
 * round-trips through onChange as typed" lightness. `href` sanitizes a
 * bare `www.`/schemeless value ("example.com") to `https://example.com` only
 * for the OPEN action; the stored/displayed value is never rewritten.
 */
function TextUrlWidget({ field, value, onChange, disabled }: WidgetProps) {
  const t = useT()
  const raw = typeof value === 'string' ? value : ''
  const href = raw && !/^[a-z][a-z0-9+.-]*:/i.test(raw) ? `https://${raw}` : raw
  const id = useId()
  const errorProps = useFieldErrorProps(field)
  return (
    <Box>
      <FieldLabel field={field} htmlFor={id} disabled={disabled} />
      <TextField
        id={id}
        disabled={disabled}
        fullWidth
        value={raw}
        {...errorProps}
        onChange={(e) => onChange(e.target.value)}
        slotProps={{
          htmlInput: fieldHtmlInput(field),
          input: {
          endAdornment: (
            <InputAdornment position="end">
              <IconButton
                aria-label={t('Open link')}
                disabled={raw === ''}
                size="small"
                onClick={() => window.open(href, '_blank', 'noopener,noreferrer')}
              >
                <FontAwesomeIcon
                  icon={byPrefixAndName.fas['arrow-up-right-from-square']}
                  size="xs"
                />
              </IconButton>
            </InputAdornment>
          ),
        },
      }}
        sx={standardFieldSx}
      />
    </Box>
  )
}

/**
 * A plain TextField decorated with a leading "@" (like a handle) when the
 * workspace's username display format is on — `useAccountsStore`
 * (accounts-store.ts) is the client mirror the shell's LocaleSync seeds from
 * GET /me/preferences' username_at_format, the SAME one-round-trip-seeds-
 * every-mirror shape useCompanyStore/useFormatStore already use. Purely a
 * DISPLAY decoration: the stored value is never rewritten with a leading "@".
 */
function TextUsernameWidget({ field, value, onChange, disabled }: WidgetProps) {
  const atFormat = useAccountsStore((s) => s.usernameAtFormat)
  const id = useId()
  const errorProps = useFieldErrorProps(field)
  return (
    <Box>
      <FieldLabel field={field} htmlFor={id} disabled={disabled} />
      <TextField
        id={id}
        disabled={disabled}
        fullWidth
        value={(value as string) ?? ''}
        {...errorProps}
        onChange={(e) => onChange(e.target.value)}
        slotProps={
          atFormat
            ? {
                htmlInput: fieldHtmlInput(field),
                input: { startAdornment: <InputAdornment position="start">@</InputAdornment> },
              }
            : { htmlInput: fieldHtmlInput(field) }
        }
        sx={standardFieldSx}
      />
    </Box>
  )
}

function TextLongWidget({ field, value, onChange, disabled }: WidgetProps) {
  const id = useId()
  const errorProps = useFieldErrorProps(field)
  return (
    <Box>
      <FieldLabel field={field} htmlFor={id} disabled={disabled} />
      <TextField
        id={id}
        disabled={disabled}
        fullWidth
        multiline
        minRows={4}
        value={(value as string) ?? ''}
        {...errorProps}
        onChange={(e) => onChange(e.target.value)}
        slotProps={{ htmlInput: fieldHtmlInput(field) }}
        sx={standardFieldSx}
      />
    </Box>
  )
}

// ── html ──────────────────────────────────────────────────────────────────────

/** text/html: rich text stored as HTML — the server must sanitize it (html-editor.tsx). */
function TextHtmlWidget({ field, value, onChange, disabled }: WidgetProps) {
  const t = useT()
  const fieldError = useFieldError(field.name)
  return (
    <HtmlEditor
      label={field.hideLabel ? undefined : t(fieldLabel(field))}
      value={(value as string) ?? ''}
      onChange={onChange}
      disabled={disabled}
      error={fieldError}
    />
  )
}

// ── table (docs/roadmaps/app-store.md, Phase 2) ───────────────────────────────

/** widgetOptions.columns entry — declared, not inferred, like every other
 * descriptor-driven presentation choice. */
interface TableWidgetColumn {
  key: string
  label: string
}

/**
 * A generic read-only table: `value` is an array of plain records, rendered
 * one row per entry against DECLARED columns (widgetOptions.columns) — never
 * inferred from the data, so column order/labels are a descriptor concern
 * like everywhere else. Not "the App Store's Views widget": any future field
 * whose value is naturally a small list of records (too small to need
 * pagination) reuses this. Always effectively read-only — no onChange is
 * ever wired, not just a disabled affordance — because there is no editing
 * surface here at all, just cells. A missing key on a given row reads as an
 * empty cell rather than throwing (loosely-typed data, not a validated one).
 */
function TableWidget({ field, value }: WidgetProps) {
  const t = useT()
  const columns = Array.isArray(field.widgetOptions?.columns)
    ? (field.widgetOptions.columns as unknown as TableWidgetColumn[])
    : []
  const rows = Array.isArray(value) ? (value as Record<string, JsonValue>[]) : []
  // A declared emptyLabel is a msgid too (like col.label/fieldLabel) — always
  // t()'d, never rendered raw.
  const emptyLabel =
    typeof field.widgetOptions?.emptyLabel === 'string'
      ? field.widgetOptions.emptyLabel
      : 'Nothing here yet.'

  return (
    <Box>
      <FieldLabel field={field} />
      {rows.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          {t(emptyLabel)}
        </Typography>
      ) : (
        // TableContainer's own overflow-x: auto scopes the horizontal
        // scrollbar to just this table when its declared columns don't fit —
        // a wide notebook-page table (e.g. the App Store's Views/Reports
        // pages) never pushes the surrounding page/tab sideways.
        <TableContainer
          sx={(theme) => ({
            overflowX: 'auto',
            maxWidth: '100%',
            bgcolor: 'background.paper',
            border: '1px solid',
            borderColor: 'divider',
            borderRadius: '6px',
            '& .MuiTableHead-root .MuiTableCell-root': {
              backgroundColor: theme.erp?.subtle ?? theme.palette.action.hover,
              fontWeight: 600,
            },
          })}
        >
          <Table size="small">
            <TableHead>
              <TableRow>
                {columns.map((col) => (
                  <TableCell key={col.key}>{t(col.label)}</TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((row, i) => (
                // Rows are anonymous records with no natural id, and this
                // table never reorders — index-as-key is safe here.
                <TableRow key={i}>
                  {columns.map((col) => {
                    const cell = row[col.key]
                    return <TableCell key={col.key}>{cell != null ? String(cell) : ''}</TableCell>
                  })}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </Box>
  )
}

// ── selection ─────────────────────────────────────────────────────────────────

/**
 * A closed-list dropdown (Odoo's Selection field, transposed). Options are
 * declared data (field.selection.options), never hardcoded here — the widget
 * only renders the list the descriptor gives it. Each option's DISPLAY goes
 * through t() (a msgid, like a field label); the stored/onChange value stays
 * the raw option string, untranslated — the same "source string = value"
 * split as everywhere else in the engine.
 */
function SelectionWidget({ field, value, onChange, disabled }: WidgetProps) {
  const t = useT()
  const id = useId()
  const labelId = useId()
  const errorProps = useFieldErrorProps(field)
  const options = field.selection?.options ?? []
  return (
    <Box>
      <FieldLabel field={field} id={labelId} disabled={disabled} />
      <TextField
        id={id}
        select
        required={field.required}
        disabled={disabled}
        fullWidth
        value={typeof value === 'string' && options.includes(value) ? value : ''}
        onChange={(e) => onChange(e.target.value)}
        {...errorProps}
        slotProps={{
          htmlInput: fieldHtmlInput(field),
          select: {
            inputProps: { 'aria-label': t(fieldLabel(field)) },
          },
        }}
        sx={standardFieldSx}
      >
        {options.map((option) => (
          <MenuItem key={option} value={option}>
            {t(field.selection?.labels?.[option] ?? option)}
          </MenuItem>
        ))}
      </TextField>
    </Box>
  )
}

/** The radios as a TextField's input: what InputBase hands an input
 * component (class, focus/blur, disabled) plus the options and the pick. */
const RadioRowInput = forwardRef<HTMLDivElement, InputBaseComponentProps>(function RadioRowInput(
  {
    className,
    value,
    disabled,
    onFocus,
    onBlur,
    id,
    name,
    options,
    labels,
    onPick,
    'aria-labelledby': labelledBy,
    'aria-required': ariaRequired,
  },
  ref,
) {
  return (
    <RadioGroup
      ref={ref}
      row
      id={id}
      aria-labelledby={labelledBy}
      aria-required={ariaRequired}
      name={name}
      className={className}
      value={value}
      onChange={(e) => onPick(e.target.value)}
      onFocus={onFocus}
      onBlur={onBlur}
      // `&&`: InputBase's input class (display: block, a fixed height) would
      // otherwise win over the row layout and cancel the gap.
      sx={{ '&&': { display: 'flex', flexWrap: 'nowrap', gap: 3, height: 'auto' } }}
    >
      {(options as string[]).map((option, i) => (
        <FormControlLabel
          key={option}
          value={option}
          disabled={disabled}
          control={<Radio size="small" sx={{ p: 0, mr: 0.75 }} />}
          label={(labels as string[])[i]}
          // The input's own line height, so the box is exactly a text field's.
          sx={{ m: 0, '& .MuiFormControlLabel-label': { lineHeight: 'inherit' } }}
        />
      ))}
    </RadioGroup>
  )
})

/**
 * selection/radio — the same closed list as SelectionWidget, as a row of radio
 * buttons, for a short list the user should see whole (a contact's Company /
 * Contact kind). It takes a text field's box (its height and its label
 * position, without the outline), so it lines up with the fields around it
 * instead of stacking a label line over the radios.
 */
function SelectionRadioWidget({ field, value, onChange, disabled }: WidgetProps) {
  const t = useT()
  const id = useId()
  const labelId = useId()
  const errorProps = useFieldErrorProps(field)
  const options = field.selection?.options ?? []
  return (
    <Box>
      <FieldLabel field={field} id={labelId} disabled={disabled} />
      <TextField
        id={id}
        disabled={disabled}
        fullWidth
        value={typeof value === 'string' && options.includes(value) ? value : ''}
        {...errorProps}
        slotProps={{
          input: {
            inputComponent: RadioRowInput,
            // No outline or input chrome: the radios are their own affordance and
            // each focused Radio draws its own focus ring.
            sx: {
              backgroundColor: 'transparent',
              '&.Mui-disabled': { backgroundColor: 'transparent' },
              '&.Mui-focused': { outline: 'none' },
              '& .MuiOutlinedInput-notchedOutline': { display: 'none' },
            },
            inputProps: {
              name: field.name,
              options,
              labels: options.map((o) => t(field.selection?.labels?.[o] ?? o)),
              onPick: onChange,
              'aria-required': Boolean(field.required),
              ...(field.hideLabel
                ? { 'aria-label': t(fieldLabel(field)) }
                : { 'aria-labelledby': labelId }),
            },
          },
        }}
        sx={standardFieldSx}
      />
    </Box>
  )
}

/** widgetOptions.presets entry for SelectionLinkedWidget — a plain field-name
 * -> value patch applied to SIBLING fields (never this field's own value,
 * which onChange already handles) when that option is picked. */
type LinkedSelectionPresets = Record<string, Record<string, JsonValue>>

/**
 * Same closed-list dropdown as SelectionWidget, but picking an option ALSO
 * patches sibling fields via onChangeField — e.g. report_page_format's
 * "Standard size" selector setting width/height/unit together from
 * widgetOptions.presets. An option with no matching preset key (e.g. a
 * "Custom" entry meant to leave the sibling fields alone) is a no-op beyond
 * the widget's own value. Generic: any descriptor can use this for any
 * "pick a preset, patch other fields" need, not just page formats.
 */
function SelectionLinkedWidget({ field, value, onChange, onChangeField, disabled }: WidgetProps) {
  const t = useT()
  const options = field.selection?.options ?? []
  const presets =
    (field.widgetOptions?.presets as unknown as LinkedSelectionPresets | undefined) ?? {}

  function handleChange(option: string) {
    onChange(option)
    const patch = presets[option]
    if (patch && onChangeField) {
      for (const [name, patchValue] of Object.entries(patch)) onChangeField(name, patchValue)
    }
  }

  const id = useId()
  const labelId = useId()
  const errorProps = useFieldErrorProps(field)
  return (
    <Box>
      <FieldLabel field={field} id={labelId} disabled={disabled} />
      <TextField
        id={id}
        select
        required={field.required}
        disabled={disabled}
        fullWidth
        value={typeof value === 'string' && options.includes(value) ? value : ''}
        onChange={(e) => handleChange(e.target.value)}
        {...errorProps}
        slotProps={{
          htmlInput: fieldHtmlInput(field),
          select: {
            inputProps: { 'aria-label': t(fieldLabel(field)) },
          },
        }}
        sx={standardFieldSx}
      >
        {options.map((option) => (
          <MenuItem key={option} value={option}>
            {t(option)}
          </MenuItem>
        ))}
      </TextField>
    </Box>
  )
}

// ── date (stock input moved out of the renderer) ──────────────────────────────

function DateWidget({ field, value, onChange, disabled }: WidgetProps) {
  // A native date input's value MUST be exactly 'YYYY-MM-DD' or the browser
  // silently renders it blank. A real Go `time.Time` column round-trips as a
  // full RFC3339 timestamp ("2026-07-10T00:00:00Z"), not a bare date — strip
  // any time/zone suffix rather than passing it straight through.
  const raw = typeof value === 'string' ? value : ''
  const dateOnly = /^\d{4}-\d{2}-\d{2}/.exec(raw)?.[0] ?? ''
  const id = useId()
  const errorProps = useFieldErrorProps(field)
  return (
    <Box>
      <FieldLabel field={field} htmlFor={id} disabled={disabled} />
      <TextField
        id={id}
        type="date"
        disabled={disabled}
        fullWidth
        slotProps={{ htmlInput: fieldHtmlInput(field) }}
        value={dateOnly}
        {...errorProps}
        onChange={(e) => onChange(e.target.value)}
        sx={standardFieldSx}
      />
    </Box>
  )
}

// date/datetime: a timestamptz column (an instant). Edited in the BROWSER's
// time zone — datetime-local takes 'YYYY-MM-DDTHH:mm' with no zone — and
// written back as UTC ISO, so the stored instant is exact whatever the zone.
function DateTimeWidget({ field, value, onChange, disabled }: WidgetProps) {
  const d = typeof value === 'string' && value ? new Date(value) : null
  const local =
    d && !Number.isNaN(d.getTime())
      ? new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
      : ''
  const id = useId()
  const errorProps = useFieldErrorProps(field)
  return (
    <Box>
      <FieldLabel field={field} htmlFor={id} disabled={disabled} />
      <TextField
        id={id}
        type="datetime-local"
        disabled={disabled}
        fullWidth
        slotProps={{ htmlInput: fieldHtmlInput(field) }}
        value={local}
        {...errorProps}
        onChange={(e) => onChange(e.target.value ? new Date(e.target.value).toISOString() : null)}
        sx={standardFieldSx}
      />
    </Box>
  )
}

// ── boolean ───────────────────────────────────────────────────────────────────

function BooleanSwitchWidget({ field, value, onChange, disabled }: WidgetProps) {
  const t = useT()
  const id = useId()
  const labelId = useId()
  const helperId = useId()
  const fieldError = useFieldError(field.name)
  return (
    <Box>
      <FieldLabel field={field} id={labelId} htmlFor={id} disabled={disabled} />
      <Switch
        id={id}
        checked={Boolean(value)}
        onChange={(e) => onChange(e.target.checked)}
        disabled={disabled}
        aria-labelledby={field.hideLabel ? undefined : labelId}
        aria-label={field.hideLabel ? t(fieldLabel(field)) : undefined}
        slotProps={{
          input: {
            'aria-invalid': Boolean(fieldError),
            'aria-describedby': fieldError ? helperId : undefined,
          },
        }}
      />
      {fieldError && (
        <FormHelperText id={helperId} error>
          {fieldError}
        </FormHelperText>
      )}
    </Box>
  )
}

// ── number ────────────────────────────────────────────────────────────────────

/**
 * Shared editing behavior for formatted numeric inputs: the field shows the
 * FORMATTED value (workspace separators) while idle and switches to a raw
 * editable string while focused; every parseable keystroke commits to the
 * draft, blur reformats. `scale` maps between the stored and displayed value
 * (percent stores a ratio, displays ×100).
 */
function useNumericInput({
  value,
  onChange,
  decimals,
  scale = 1,
  integer = false,
  maxDecimals,
}: {
  value: unknown
  onChange: (value: unknown) => void
  decimals?: number
  scale?: number
  integer?: boolean
  /** Typing more fraction digits than this is refused (money: the currency's digits). */
  maxDecimals?: number
}) {
  const { format, parse, decimalSeparator, thousandsSeparator } = useNumberFormat()
  const [editing, setEditing] = useState<string | null>(null)

  const stored = typeof value === 'number' && Number.isFinite(value) ? value : null
  const displayed = stored != null ? stored * scale : null
  const text = editing ?? (displayed != null ? format(displayed, { decimals }) : '')

  return {
    text,
    onFocus: () =>
      setEditing(displayed != null ? String(displayed).replace('.', decimalSeparator) : ''),
    onBlur: () => setEditing(null),
    exact:
      editing == null && displayed != null && decimals != null
        ? exactIfRounded(displayed, { decimalSeparator, thousandsSeparator }, decimals)
        : null,
    onInput: (raw: string) => {
      if (maxDecimals != null && (raw.split(decimalSeparator)[1] ?? '').replace(/\D/g, '').length > maxDecimals) return
      setEditing(raw)
      if (raw.trim() === '') {
        onChange(null)
        return
      }
      const parsed = parse(raw)
      if (Number.isNaN(parsed)) return
      const scaled = parsed / scale
      onChange(integer ? Math.round(scaled) : scaled)
    },
  }
}

function NumberInput({
  field,
  input,
  endAdornment,
  disabled,
}: {
  field: FieldDescriptor
  input: ReturnType<typeof useNumericInput>
  endAdornment?: string
  disabled?: boolean
}) {
  const id = useId()
  const errorProps = useFieldErrorProps(field)
  return (
    <Box>
      <FieldLabel field={field} htmlFor={id} disabled={disabled} />
      {/* The hover shows the stored value's every digit when the display rounds it. */}
      <Tooltip
        title={input.exact ?? ''}
        disableHoverListener={!input.exact}
        disableFocusListener
        disableTouchListener
      >
        <TextField
          id={id}
          disabled={disabled}
          fullWidth
          value={input.text}
          {...errorProps}
          onFocus={input.onFocus}
          onBlur={input.onBlur}
          onChange={(e) => input.onInput(e.target.value)}
          slotProps={{
            input: {
              endAdornment: endAdornment ? (
                <InputAdornment position="end">{endAdornment}</InputAdornment>
              ) : undefined,
            },
            htmlInput: fieldHtmlInput(field, { inputMode: 'decimal' }),
          }}
          sx={numericFieldSx}
        />
      </Tooltip>
    </Box>
  )
}

function NumberFloatWidget({ field, value, onChange, disabled }: WidgetProps) {
  const decimals =
    typeof field.widgetOptions?.decimals === 'number' ? field.widgetOptions.decimals : 2
  const input = useNumericInput({ value, onChange, decimals })
  return <NumberInput field={field} input={input} disabled={disabled} />
}

/**
 * A number/float field decorated with the active company's currency code
 * (e.g. "USD") as its end adornment — `useCompanyStore` (company-store.ts)
 * is the client mirror the shell's LocaleSync seeds from GET /me/preferences'
 * active_company.currency, the SAME one-round-trip-seeds-every-mirror shape
 * useFormatStore already uses for number separators. An empty/unresolved
 * currency (no company yet, or the store hasn't synced) renders with no
 * adornment at all rather than a misleading blank/placeholder code — the
 * field is still fully usable, just undecorated until the mirror catches up.
 */
function NumberMonetaryWidget({ field, value, onChange, disabled }: WidgetProps) {
  const currency = useCompanyStore((s) => s.currency)
  const currencyDecimals = useCompanyStore((s) => s.currencyDecimals)
  // The currency's digits (Settings → Formats) unless the field names its own.
  const decimals =
    typeof field.widgetOptions?.decimals === 'number' ? field.widgetOptions.decimals : currencyDecimals
  const input = useNumericInput({ value, onChange, decimals, maxDecimals: decimals })
  return (
    <NumberInput
      field={field}
      input={input}
      endAdornment={currency || undefined}
      disabled={disabled}
    />
  )
}

function NumberIntWidget({ field, value, onChange, disabled }: WidgetProps) {
  const input = useNumericInput({ value, onChange, decimals: 0, integer: true })
  return <NumberInput field={field} input={input} disabled={disabled} />
}

function NumberPercentWidget({ field, value, onChange, disabled }: WidgetProps) {
  // base 'ratio' (default): 0.25 stored, "25 %" shown. base 'percent': stored as-is.
  const scale = field.widgetOptions?.base === 'percent' ? 1 : 100
  const decimals =
    typeof field.widgetOptions?.decimals === 'number' ? field.widgetOptions.decimals : 2
  const input = useNumericInput({ value, onChange, decimals, scale })
  return <NumberInput field={field} input={input} endAdornment="%" disabled={disabled} />
}

/**
 * Integer minutes edited as hours : minutes (slot length, buffer). The stored
 * value stays a plain minute count; minutes clamp to 0-59 and emptying minutes
 * with no hours (or both inputs) clears the field. Read-only shows "1 h 30 min".
 */
function NumberDurationWidget({ field, value, onChange, disabled }: WidgetProps) {
  const t = useT()
  const fieldError = useFieldError(field.name)
  const total =
    typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : null
  const hours = total === null ? '' : String(Math.floor(total / 60))
  const minutes = total === null ? '' : String(total % 60)
  const hUnit = t('h')
  const mUnit = t('min')
  const clock = byPrefixAndName.fas['clock']
  if (disabled) {
    return (
      <Box>
        <FieldLabel field={field} disabled />
        <Typography variant="body1" aria-invalid={Boolean(fieldError)}>
          {total === null ? '' : `${hours} ${hUnit} ${minutes} ${mUnit}`}
        </Typography>
        {fieldError && (
          <FormHelperText error>{fieldError}</FormHelperText>
        )}
      </Box>
    )
  }
  const emit = (h: string, m: string) => {
    if (m === '' && (h === '' || Number(h) === 0)) return onChange(null)
    const hh = Math.max(0, Math.trunc(Number(h) || 0))
    const mm = Math.min(59, Math.max(0, Math.trunc(Number(m) || 0)))
    onChange(hh * 60 + mm)
  }
  const helperId = useId()
  return (
    <Box>
      <FieldLabel field={field} />
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
        {clock && <FontAwesomeIcon icon={clock} />}
        <TextField
          size="small"
          type="number"
          sx={{ width: 80 }}
          value={hours}
          error={Boolean(fieldError)}
          onChange={(e) => emit(e.target.value, minutes)}
          slotProps={{
            htmlInput: {
              min: 0,
              step: 1,
              'aria-label': t('Hours'),
              'aria-describedby': fieldError ? helperId : undefined,
            },
          }}
        />
        <span>{hUnit}</span>
        <span>:</span>
        <TextField
          size="small"
          type="number"
          sx={{ width: 80 }}
          value={minutes}
          error={Boolean(fieldError)}
          onChange={(e) => emit(hours, e.target.value)}
          slotProps={{
            htmlInput: {
              min: 0,
              max: 59,
              step: 1,
              'aria-label': t('Minutes'),
              'aria-describedby': fieldError ? helperId : undefined,
            },
          }}
        />
        <span>{mUnit}</span>
      </Box>
      {fieldError && (
        <FormHelperText id={helperId} error sx={{ mt: '4px' }}>
          {fieldError}
        </FormHelperText>
      )}
    </Box>
  )
}

function NumberStarsWidget({ field, value, onChange, disabled }: WidgetProps) {
  const t = useT()
  const max = typeof field.widgetOptions?.max === 'number' ? field.widgetOptions.max : 3
  const helperId = useId()
  const fieldError = useFieldError(field.name)
  return (
    <Box
      role="group"
      aria-label={t(fieldLabel(field))}
      aria-invalid={Boolean(fieldError)}
      aria-describedby={fieldError ? helperId : undefined}
    >
      <FieldLabel field={field} />
      <Rating
        max={max}
        precision={0.5}
        readOnly={disabled}
        name={field.name}
        value={typeof value === 'number' ? value : 0}
        onChange={(_e, next) => onChange(next ?? 0)}
      />
      {fieldError && (
        <FormHelperText id={helperId} error>
          {fieldError}
        </FormHelperText>
      )}
    </Box>
  )
}

/** One star for a boolean (e.g. a task's priority): clicking it again clears it. */
function BooleanStarsWidget({ field, value, onChange, disabled }: WidgetProps) {
  const t = useT()
  const helperId = useId()
  const fieldError = useFieldError(field.name)
  return (
    <Box
      role="group"
      aria-label={t(fieldLabel(field))}
      aria-invalid={Boolean(fieldError)}
      aria-describedby={fieldError ? helperId : undefined}
    >
      <FieldLabel field={field} />
      <Rating
        max={1}
        readOnly={disabled}
        name={field.name}
        value={value === true ? 1 : 0}
        onChange={(_e, next) => onChange(next === 1)}
      />
      {fieldError && (
        <FormHelperText id={helperId} error>
          {fieldError}
        </FormHelperText>
      )}
    </Box>
  )
}

// ── phone (allowed on text — recommended — and number) ────────────────────────

/**
 * The country indicator's dial-code table. Deliberately compact: dev-facing
 * defaults, not a libphonenumber replacement. Ordered longest-dial-first when
 * matching so '+1 ...' never shadows '+1242'-style codes we may add later.
 */
const PHONE_COUNTRIES: readonly { code: string; dial: string; flag: string }[] = [
  { code: 'FR', dial: '33', flag: '🇫🇷' },
  { code: 'BE', dial: '32', flag: '🇧🇪' },
  { code: 'CH', dial: '41', flag: '🇨🇭' },
  { code: 'DE', dial: '49', flag: '🇩🇪' },
  { code: 'ES', dial: '34', flag: '🇪🇸' },
  { code: 'IT', dial: '39', flag: '🇮🇹' },
  { code: 'PT', dial: '351', flag: '🇵🇹' },
  { code: 'NL', dial: '31', flag: '🇳🇱' },
  { code: 'GB', dial: '44', flag: '🇬🇧' },
  { code: 'IE', dial: '353', flag: '🇮🇪' },
  { code: 'US', dial: '1', flag: '🇺🇸' },
  { code: 'CA', dial: '1', flag: '🇨🇦' },
  { code: 'BR', dial: '55', flag: '🇧🇷' },
  { code: 'MA', dial: '212', flag: '🇲🇦' },
  { code: 'DZ', dial: '213', flag: '🇩🇿' },
  { code: 'TN', dial: '216', flag: '🇹🇳' },
  { code: 'SN', dial: '221', flag: '🇸🇳' },
  { code: 'CI', dial: '225', flag: '🇨🇮' },
  { code: 'JP', dial: '81', flag: '🇯🇵' },
  { code: 'CN', dial: '86', flag: '🇨🇳' },
  { code: 'IN', dial: '91', flag: '🇮🇳' },
  { code: 'AU', dial: '61', flag: '🇦🇺' },
]

/** Split a stored phone value into the matched country + national digits. */
function splitPhone(value: unknown): {
  country: (typeof PHONE_COUNTRIES)[number] | null
  national: string
} {
  const digits = String(value ?? '')
    .replace(/^\+/, '')
    .replace(/\D/g, '')
  if (!digits) return { country: null, national: '' }
  const match = [...PHONE_COUNTRIES]
    .sort((a, b) => b.dial.length - a.dial.length)
    .find((c) => digits.startsWith(c.dial))
  return match
    ? { country: match, national: digits.slice(match.dial.length) }
    : { country: null, national: digits }
}

function PhoneWidget({ field, value, onChange, disabled }: WidgetProps) {
  const t = useT()
  const defaultCode =
    typeof field.widgetOptions?.defaultCountry === 'string'
      ? field.widgetOptions.defaultCountry
      : 'FR'
  const parsed = splitPhone(value)
  // The picked country only needs local state while the number is still empty;
  // once digits exist the stored E.164 value is the single source of truth.
  const [pickedCode, setPickedCode] = useState(defaultCode)
  const country =
    parsed.country ?? PHONE_COUNTRIES.find((c) => c.code === pickedCode) ?? PHONE_COUNTRIES[0]

  const commit = (dial: string, national: string) => {
    const digits = national.replace(/\D/g, '')
    if (!digits) {
      onChange(null)
      return
    }
    // text columns get E.164 ('+33612…'); numeric columns can't hold the '+'
    // (nor leading zeros — the roadmap documents why text is recommended).
    onChange(field.type === 'number' ? Number(`${dial}${digits}`) : `+${dial}${digits}`)
  }

  const id = useId()
  const errorProps = useFieldErrorProps(field)
  return (
    <Box>
      <FieldLabel field={field} htmlFor={id} disabled={disabled} />
      <Box sx={{ display: 'flex', gap: 1, alignItems: 'flex-start' }}>
        <TextField
          select
          aria-label={t('Country')}
          disabled={disabled}
          value={country.code}
          onChange={(e) => {
            setPickedCode(e.target.value)
            const next = PHONE_COUNTRIES.find((c) => c.code === e.target.value)
            if (next && parsed.national) commit(next.dial, parsed.national)
          }}
          slotProps={{ select: { inputProps: { 'aria-label': t('Country') } } }}
          sx={{ minWidth: 110, flexShrink: 0, ...standardFieldSx }}
        >
          {PHONE_COUNTRIES.map((c) => (
            <MenuItem key={c.code} value={c.code}>
              {c.flag} +{c.dial}
            </MenuItem>
          ))}
        </TextField>
        <Box sx={{ flexGrow: 1, minWidth: 0 }}>
          <TextField
            id={id}
            disabled={disabled}
            fullWidth
            value={parsed.national}
            onChange={(e) => commit(country.dial, e.target.value)}
            {...errorProps}
            slotProps={{ htmlInput: fieldHtmlInput(field, { inputMode: 'tel' }) }}
            sx={{ ...standardFieldSx, '& .MuiInputBase-input': { fontVariantNumeric: tabularNums, '@media (pointer: coarse)': { fontSize: '1rem', lineHeight: '1.5rem' } } }}
          />
        </Box>
      </Box>
    </Box>
  )
}

// ── dispatch ──────────────────────────────────────────────────────────────────

const WIDGET_COMPONENTS: Record<string, ComponentType<WidgetProps>> = {
  'text/simple': TextSimpleWidget,
  'text/long': TextLongWidget,
  'text/html': TextHtmlWidget,
  'text/phone': PhoneWidget,
  'text/table': TableWidget,
  'text/color': TextColorWidget,
  'text/pastel': TextPastelWidget,
  'text/url': TextUrlWidget,
  'text/password': TextPasswordWidget,
  'text/username': TextUsernameWidget,
  'number/float': NumberFloatWidget,
  'number/monetary': NumberMonetaryWidget,
  'number/int': NumberIntWidget,
  'number/percent': NumberPercentWidget,
  'number/stars': NumberStarsWidget,
  'number/duration': NumberDurationWidget,
  'number/phone': PhoneWidget,
  'boolean/switch': BooleanSwitchWidget,
  'boolean/stars': BooleanStarsWidget,
  'boolean/picture': BooleanPictureWidget,
  'boolean/file': BooleanFileWidget,
  'boolean/signature': BooleanSignatureWidget,
  'date/simple': DateWidget,
  'date/datetime': DateTimeWidget,
  'selection/select': SelectionWidget,
  'selection/linked': SelectionLinkedWidget,
  'selection/radio': SelectionRadioWidget,
  'relation/search': RelationSearchWidget,
  'relation/tags': RelationTagsWidget,
  'relation/list': RelationListWidget,
  'relation/carousel': RelationCarouselWidget,
  'relation/colortags': RelationColorTagsWidget,
  'relation/dependencies': RelationDependenciesWidget,
  'relation/summary': RelationSummaryWidget,
  'totals/recap': TaxTotalsWidget,
  'text/mindmap': MindmapWidget,
  'text/code': CodeWidget,
  'text/schedule': ScheduleWidget,
  'address/form': AddressWidget,
  'distance/meters': DistanceWidget,
  'geo/point': GeoPointWidget,
  'geo/shape': GeoShapeWidget,
}

/**
 * Resolve a field to its widget component. resolveWidget() already enforces the
 * matrix (and registration validated it), so a miss here is an engine bug — a
 * matrix entry without a component — and throws accordingly.
 */
export function fieldWidget(field: FieldDescriptor): ComponentType<WidgetProps> {
  const widget = resolveWidget(field)
  const component = WIDGET_COMPONENTS[`${field.type}/${widget}`]
  if (!component) {
    throw new Error(`engine bug: no component for widget "${field.type}/${widget}"`)
  }
  return component
}
