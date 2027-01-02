'use client'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import List from '@mui/material/List'
import ListItemButton from '@mui/material/ListItemButton'
import ListItemText from '@mui/material/ListItemText'
import Typography from '@mui/material/Typography'
import { T } from '@eerp/core-front'
import { listFiles, type FolderListing } from './client'

/** Browse the team's folders and pick a destination; onPick('') means the root (only when allowRoot). */
export function FolderPicker({ open, teamId, exclude, moveError, onPick, onClose, title = <T text="Move to" />, confirm = <T text="Move here" />, allowRoot = true }: {
  open: boolean; teamId: string; exclude?: string; moveError?: string; onPick: (folderId: string) => void; onClose: () => void
  title?: ReactNode; confirm?: ReactNode; allowRoot?: boolean
}) {
  const [current, setCurrent] = useState<string | undefined>()
  const [listing, setListing] = useState<FolderListing | null>(null)
  const [error, setError] = useState('')
  const firstItem = useRef<HTMLDivElement>(null)
  // The listing loads after the dialog opens, so focus the first destination once it arrives.
  useEffect(() => {
    if (open && listing) firstItem.current?.focus()
  }, [open, listing])

  useEffect(() => {
    if (open) setCurrent(undefined)
  }, [open])
  useEffect(() => {
    if (open) listFiles(teamId, current).then((l) => { setListing(l); setError('') }).catch((e: unknown) => { setListing(null); setError(e instanceof Error ? e.message : '') })
  }, [open, teamId, current])

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="xs">
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary">/ {listing?.path.map((p) => p.name).join(' / ')}</Typography>
        {(error || moveError) && <Typography color="error" variant="body2">{error || moveError}</Typography>}
        <Box sx={{ overflow: 'auto', maxHeight: 320 }}>
          <List dense>
            {current && <ListItemButton ref={firstItem} sx={{ minHeight: 44 }} onClick={() => setCurrent(listing?.folder?.parent_id ?? undefined)}><ListItemText primary=".." /></ListItemButton>}
            {listing?.folders.filter((f) => f.id !== exclude).map((f, i) => (
              <ListItemButton key={f.id} ref={!current && i === 0 ? firstItem : undefined} sx={{ minHeight: 44 }} onClick={() => setCurrent(f.id)}><ListItemText primary={f.name} sx={{ overflowWrap: 'anywhere' }} /></ListItemButton>
            ))}
          </List>
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}><T text="Cancel" /></Button>
        <Button variant="contained" disabled={!listing || (!allowRoot && !current)} onClick={() => onPick(current ?? '')}>{confirm}</Button>
      </DialogActions>
    </Dialog>
  )
}
