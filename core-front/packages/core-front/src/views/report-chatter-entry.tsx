'use client'
import { useState } from 'react'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import ButtonBase from '@mui/material/ButtonBase'
import Dialog from '@mui/material/Dialog'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { styled } from '@mui/material/styles'
import { usePermission } from '../auth/Can'
import { useT } from '../i18n/translate'
import type { ChatterMessageRecord } from './chatter-ops'
import { byPrefixAndName, FontAwesomeIcon } from './icons'
import { PdfThumbnail } from './pdf-thumbnail'
import { AutoHideBar } from './auto-hide-bar'

// A chatter "report" entry: a PDF Go recorded when a report was generated
// (downloaded, or sent by email — then its body lists the recipients). The
// thumbnail opens the whole document in a dialog (the browser's own PDF
// viewer); Download saves it. Both need report:<name>:read, the right to
// generate it — Go checks it again on every read.

/** "sale.invoice" → "Invoice", "propertymanagement.rentReceipt" → "Rent receipt"
 * (a msgid, translated by the caller). */
const Frame = styled('iframe')({ flex: 1, border: 0, width: '100%' })

export function reportLabel(name: string): string {
  const last = name.slice(name.lastIndexOf('.') + 1)
  const words = last.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** The BFF path of a recorded PDF. */
export function reportOutputURL(id: string, download = false): string {
  return `/api/reports/outputs/${encodeURIComponent(id)}${download ? '?download=1' : ''}`
}

export function ReportChatterEntry({ message }: { message: ChatterMessageRecord }) {
  const t = useT()
  const report = message.report
  const allowed = usePermission(`report:${report?.name ?? ''}:read`)
  const [open, setOpen] = useState(false)
  if (!report) return null
  const label = t(reportLabel(report.name))
  const url = reportOutputURL(report.id)

  return (
    <Stack direction="row" spacing={1.5} className="erp-appear" sx={{ minWidth: 0 }}>
      {allowed ? (
        <ButtonBase
          onClick={() => setOpen(true)}
          aria-label={`${t('Preview')}: ${label}`}
          sx={(theme) => ({
            borderRadius: 1,
            flexShrink: 0,
            alignSelf: 'flex-start',
            '&:focus-visible': {
              outline: `2px solid ${theme.erp?.focus ?? theme.palette.primary.main}`,
              outlineOffset: 2,
            },
          })}
        >
          <PdfThumbnail url={url} width={72} />
        </ButtonBase>
      ) : (
        <Box sx={{ width: 72, flexShrink: 0, textAlign: 'center', color: 'text.secondary', pt: 1 }}>
          <FontAwesomeIcon icon={byPrefixAndName.fas['file-pdf']} size="2x" />
        </Box>
      )}
      <Box sx={{ minWidth: 0, flex: 1 }}>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          {label}
        </Typography>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', overflowWrap: 'anywhere' }}>
          {message.author} · {new Date(message.createdAt).toLocaleString()}
        </Typography>
        {message.body ? (
          <Typography variant="caption" sx={{ display: 'block', overflowWrap: 'anywhere' }}>
            {t('Sent to')}: {message.body}
          </Typography>
        ) : null}
        {allowed ? (
          <Stack direction="row" spacing={1} sx={{ mt: 0.5 }}>
            <Button size="small" variant="outlined" onClick={() => setOpen(true)}>
              {t('Preview')}
            </Button>
            <Button size="small" variant="contained" component="a" href={reportOutputURL(report.id, true)} download>
              {t('Download')}
            </Button>
          </Stack>
        ) : (
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
            {t("You don't have access to this document.")}
          </Typography>
        )}
      </Box>
      <Dialog open={open} onClose={() => setOpen(false)} fullScreen aria-labelledby={`report-${report.id}`}>
        {open ? <PreviewBody label={label} id={report.id} onClose={() => setOpen(false)} /> : null}
      </Dialog>
    </Stack>
  )
}

// The document fills the screen; its bar (Euro-Office's, AutoHideBar) stays
// while the PDF loads, then slides away until pointed at.
function PreviewBody({ label, id, onClose }: { label: string; id: string; onClose: () => void }) {
  const t = useT()
  const [loaded, setLoaded] = useState(false)
  return (
    <Box sx={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <AutoHideBar pinned={!loaded}>
        <Typography id={`report-${id}`} sx={{ flex: 1, minWidth: 0, fontWeight: 600 }} noWrap>
          {label}
        </Typography>
        <Button component="a" href={reportOutputURL(id, true)} download>
          {t('Download')}
        </Button>
        <Button onClick={onClose}>{t('Close')}</Button>
      </AutoHideBar>
      <Frame src={reportOutputURL(id)} title={label} onLoad={() => setLoaded(true)} />
    </Box>
  )
}
