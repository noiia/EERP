'use client'
import { useState } from 'react'
import Badge from '@mui/material/Badge'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Divider from '@mui/material/Divider'
import IconButton from '@mui/material/IconButton'
import Menu from '@mui/material/Menu'
import MenuItem from '@mui/material/MenuItem'
import { useT } from '../i18n/translate'
import { ViewBanner } from './banner'
import type { MenuNode } from './descriptor'
import { MenuNodeItem } from './form-actions-menu'
import { byPrefixAndName, FontAwesomeIcon } from './icons'
import { menuActionRegistry } from './menu-actions'
import { usePhone } from './use-phone'

// The list view's row-selection toolbar — right of the search bar (only for
// the flat DataGrid branch, which is also where TreeRenderer turns on
// checkboxSelection). Two pieces:
//   - A "Select all" button badged with how many of the currently loaded
//     rows are checked. Clicking it toggles between selecting every row the
//     filter/search currently returned (liveRecords — there's no separate
//     "every row across every page" fetch: paging IS the search bar's own
//     rows-per-page control, so "all" means all of what that fetch already
//     loaded) and clearing the selection.
//   - A bulk actions menu, appearing once at least one row is selected,
//     reusing the SAME ViewDescriptor.actions / menuActionRegistry a form's
//     own FormActionsMenu already runs (menu-actions.ts) — just invoked once
//     per selected id instead of once for the single record a form edits.

export interface SelectionBarProps {
  entity: string
  actions: MenuNode[]
  selectedIds: string[]
  /** How many rows are currently loaded (liveRecords.length) — the "all" in
   * "Select all" toggles against this count, not some cross-page total. */
  totalLoaded: number
  onSelectAll: () => void
  /**
   * Built-in Delete entry — engine chrome, not a module-declared
   * ViewDescriptor.action, mirroring FormActionsMenu's own `onDelete` (same
   * doc comment there has the full rationale). Omitted hides the entry: the
   * caller (TreeRenderer) only passes one when both
   * `${entity}:${entity}:delete` is granted AND EntityActions.remove is
   * bound. Receives the currently selected ids — TreeRenderer owns
   * liveRecords, so it's the one that actually hides/restores rows and runs
   * the undo-toast dance; this component only surfaces the click.
   */
  onDelete?: (ids: string[]) => void
  /** Built-in Edit entry — the bulk editor (bulk-edit.tsx); omitted hides it
   * (TreeRenderer passes it only with write permission and `actions.update`). */
  onEdit?: (ids: string[]) => void
}

export function SelectionBar({
  entity,
  actions,
  selectedIds,
  totalLoaded,
  onSelectAll,
  onDelete,
  onEdit,
}: SelectionBarProps) {
  const t = useT()
  const phone = usePhone()
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (totalLoaded === 0) return null

  const allSelected = selectedIds.length > 0 && selectedIds.length === totalLoaded

  const run = async (name: string) => {
    setAnchorEl(null)
    const action = menuActionRegistry.get(name)
    if (!action) return
    setBusy(true)
    setError(null)
    try {
      await Promise.all(selectedIds.map((recordId) => action.handler({ entity, recordId })))
    } catch {
      setError(t('Action failed.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexShrink: 0, minWidth: 0 }}>
      {/* Shown in the view's banner slot (banner.tsx), not inline. */}
      <ViewBanner status="error" open={Boolean(error)}>
        {error}
      </ViewBanner>
      <Badge badgeContent={selectedIds.length} color="primary" max={999}>
        <Button
          size="small"
          variant={allSelected ? 'contained' : 'outlined'}
          sx={phone ? { minHeight: 40 } : undefined}
          onClick={onSelectAll}
        >
          {t('Select all')}
        </Button>
      </Badge>
      {selectedIds.length > 0 && (
        <>
          <IconButton
            aria-label={t('Actions')}
            disabled={(actions.length === 0 && !onDelete && !onEdit) || busy}
            onClick={(e) => setAnchorEl(e.currentTarget)}
            sx={phone ? { minWidth: 44, minHeight: 44 } : undefined}
          >
            <FontAwesomeIcon icon={byPrefixAndName.fas['ellipsis-vertical']} />
          </IconButton>
          <Menu anchorEl={anchorEl} open={Boolean(anchorEl)} onClose={() => setAnchorEl(null)}>
            {actions.map((node, i) => (
              <MenuNodeItem key={i} node={node} onRun={(name) => void run(name)} />
            ))}
            {onEdit
              ? [
                  actions.length > 0 ? <Divider key="edit-divider" /> : null,
                  <MenuItem
                    key="edit"
                    onClick={() => {
                      setAnchorEl(null)
                      onEdit(selectedIds)
                    }}
                  >
                    <FontAwesomeIcon icon={byPrefixAndName.fas['pen']} size="sm" style={{ marginRight: 8 }} />
                    {t('Edit')}
                  </MenuItem>,
                ]
              : null}
            {onDelete
              ? [
                  actions.length > 0 || onEdit ? <Divider key="delete-divider" /> : null,
                  <MenuItem
                    key="delete"
                    onClick={() => {
                      setAnchorEl(null)
                      onDelete(selectedIds)
                    }}
                    sx={{ color: 'error.main' }}
                  >
                    <FontAwesomeIcon icon={byPrefixAndName.fas['trash']} size="sm" style={{ marginRight: 8 }} />
                    {t('Delete')}
                  </MenuItem>,
                ]
              : null}
          </Menu>
        </>
      )}
    </Box>
  )
}
