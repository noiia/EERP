'use client'

import { useId, useRef, type ChangeEvent, type KeyboardEvent } from 'react'
import Box from '@mui/material/Box'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useT } from '../i18n/translate'
import { fieldLabel } from './descriptor'
import { describeSchedule } from './schedule-preview'
import type { WidgetProps } from './widgets'

export interface BuildMarker {
  line: number
  col: number
  message: string
}

/** Compiler/vet lines `file.go:<line>:<col>: <message>` → markers; other lines are ignored. */
export function parseBuildOutput(output: string): BuildMarker[] {
  const out: BuildMarker[] = []
  for (const raw of (output ?? '').split('\n')) {
    const m = /^(?:\S*?)\.go:(\d+):(\d+):\s*(.*)$/.exec(raw.trim())
    if (m) out.push({ line: Number(m[1]), col: Number(m[2]), message: m[3] })
  }
  return out
}

const mono = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

/**
 * text/code: source code in a monospace editor with line numbers. Tab inserts
 * a tab. `widgetOptions.markersField` names a sibling field holding build
 * output (e.g. `build_output`): its `file.go:line:col: msg` lines mark their
 * line in the gutter and are listed under the editor.
 * shortcut: no syntax highlighting (a plain textarea, no editor dependency) — switch to CodeMirror if users ask for it.
 */
export function CodeWidget({ field, value, onChange, disabled, draft }: WidgetProps) {
  const t = useT()
  const ref = useRef<HTMLTextAreaElement>(null)
  const text = (value as string) ?? ''
  const markersField = field.widgetOptions?.markersField as string | undefined
  const markers = markersField ? parseBuildOutput(String(draft?.[markersField] ?? '')) : []
  const byLine = new Map(markers.map((m) => [m.line, m.message]))
  const lines = text.split('\n').length

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Tab' || e.shiftKey || disabled) return
    e.preventDefault()
    const el = e.currentTarget
    const { selectionStart: s, selectionEnd: end } = el
    onChange(text.slice(0, s) + '\t' + text.slice(end))
    requestAnimationFrame(() => ref.current?.setSelectionRange(s + 1, s + 1))
  }

  return (
    <Box>
      {!field.hideLabel && (
        <Typography
          variant="subtitle2"
          component="div"
          sx={{
            mb: 0.5,
            fontSize: '0.8125rem',
            lineHeight: '1.125rem',
            fontWeight: 600,
            color: disabled ? 'text.secondary' : 'text.primary',
          }}
        >
          {t(fieldLabel(field))}
        </Typography>
      )}
      <Box
        sx={(theme) => ({
          display: 'flex',
          minWidth: 0,
          maxWidth: '100%',
          minHeight: 120,
          maxHeight: 480,
          overflow: 'auto',
          border: 1,
          borderColor: 'divider',
          borderRadius: '6px',
          fontFamily: mono,
          fontSize: '0.875rem',
          lineHeight: '1.25rem',
          bgcolor: disabled ? (theme.erp?.subtle ?? theme.palette.action.disabledBackground) : theme.palette.background.paper,
          '&:focus-within': {
            borderColor: theme.erp?.outline ?? theme.palette.divider,
            outline: `2px solid ${theme.erp?.focus ?? theme.palette.primary.main}`,
            outlineOffset: 2,
          },
        })}
      >
        <Box aria-hidden sx={{ py: 1, px: 1, textAlign: 'right', color: 'text.secondary', userSelect: 'none', bgcolor: 'action.hover', flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
          {Array.from({ length: lines }, (_, i) => (
            <Box
              key={i}
              data-marked={byLine.has(i + 1) || undefined}
              title={byLine.get(i + 1)}
              sx={byLine.has(i + 1) ? { color: 'error.main', fontWeight: 700 } : undefined}
            >
              {i + 1}
            </Box>
          ))}
        </Box>
        <Box
          component="textarea"
          ref={ref}
          aria-label={t(fieldLabel(field))}
          spellCheck={false}
          readOnly={disabled}
          value={text}
          rows={lines}
          wrap="off"
          onChange={(e: ChangeEvent<HTMLTextAreaElement>) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
          sx={{
            flex: 1,
            minWidth: 0,
            py: 1,
            px: 1,
            border: 0,
            outline: 0,
            resize: 'none',
            overflowX: 'auto',
            overflowY: 'auto',
            whiteSpace: 'pre',
            font: 'inherit',
            lineHeight: 'inherit',
            tabSize: 4,
            color: 'text.primary',
            bgcolor: 'transparent',
            '&:focus-visible': { outline: 'none' },
          }}
        />
      </Box>
      {markers.length > 0 && (
        <Box component="ul" sx={{ m: 0, mt: 0.5, pl: 2, color: 'error.main', fontFamily: mono, fontSize: 12, maxWidth: '100%' }}>
          {markers.map((m, i) => (
            <li key={i} style={{ overflowWrap: 'anywhere', maxWidth: '100%' }}>
              {t('Line')} {m.line}:{m.col} — {m.message}
            </li>
          ))}
        </Box>
      )}
    </Box>
  )
}

/** text/schedule: a cron expression with its plain-language reading below. */
export function ScheduleWidget({ field, value, onChange, disabled }: WidgetProps) {
  const t = useT()
  const id = useId()
  const text = (value as string) ?? ''
  return (
    <Box>
      {!field.hideLabel && (
        <Box
          component="label"
          htmlFor={id}
          sx={{
            display: 'block',
            mb: 0.5,
            fontSize: '0.8125rem',
            lineHeight: '1.125rem',
            fontWeight: 600,
            color: disabled ? 'text.secondary' : 'text.primary',
          }}
        >
          {t(fieldLabel(field))}
          {field.required ? <span aria-hidden="true">{' *'}</span> : null}
        </Box>
      )}
      <TextField
        id={id}
        required={field.required}
        disabled={disabled}
        fullWidth
        value={text}
        placeholder="0 6 * * 1-5"
        onChange={(e) => onChange(e.target.value)}
        helperText={describeSchedule(text, t)}
        slotProps={{
          htmlInput: {
            style: { fontFamily: mono },
            ...(field.hideLabel ? { 'aria-label': t(fieldLabel(field)) } : {}),
          },
        }}
        sx={{ '& .MuiFormHelperText-root': { marginTop: '4px' } }}
      />
    </Box>
  )
}
