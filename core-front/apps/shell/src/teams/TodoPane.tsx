'use client'
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Checkbox from '@mui/material/Checkbox'
import Chip from '@mui/material/Chip'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import IconButton from '@mui/material/IconButton'
import Menu from '@mui/material/Menu'
import MenuItem from '@mui/material/MenuItem'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import ToggleButton from '@mui/material/ToggleButton'
import Typography from '@mui/material/Typography'
import { erpPath, onChatFrame, onLiveReconnect, T, useSessionStore, useT } from '@eerp/core-front'
import {
  createTodoItem,
  deleteTodoItem,
  deleteTodoList,
  listTodoItems,
  orderTodoItems,
  renameTodoList,
  updateTodoItem,
  type Member,
  type Role,
  type TodoItem,
  type TodoItemPatch,
  type TodoList,
} from './client'
import { useReorder } from '@/lib/use-reorder'

/** "YYYY-MM-DDTHH:mm" in local time, as a datetime-local input wants it. */
function toLocalInput(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

// Saved when the field is left (or on Enter): a datetime-local fires a change per typed part,
// and saving each one would store half-typed dates and reset the reminder every time.
function DueField({
  value,
  disabled,
  late,
  onSave,
}: {
  value: string | null
  disabled: boolean
  late: boolean
  onSave: (due: string | null) => void
}) {
  const t = useT()
  const [draft, setDraft] = useState(toLocalInput(value))
  useEffect(() => setDraft(toLocalInput(value)), [value])
  const commit = () => {
    if (draft === toLocalInput(value)) return
    const due = draft ? new Date(draft) : null
    if (due && Number.isNaN(due.getTime())) return setDraft(toLocalInput(value))
    onSave(due ? due.toISOString() : null)
  }
  return (
    <TextField
      type="datetime-local"
      size="small"
      label={t('Due')}
      value={draft}
      disabled={disabled}
      error={late}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit()
      }}
      slotProps={{ inputLabel: { shrink: true } }}
      sx={{ width: 210 }}
    />
  )
}

const isLate = (it: TodoItem, now: number) =>
  !it.checked && !!it.due_at && new Date(it.due_at).getTime() < now

// The filters stay for the browser session, like the Teams sidebar's other per-tab state.
function useSessionFlag(key: string): [boolean, (v: boolean) => void] {
  const [v, setV] = useState(
    () => typeof sessionStorage !== 'undefined' && sessionStorage.getItem(key) === '1',
  )
  return [
    v,
    (next) => {
      setV(next)
      sessionStorage.setItem(key, next ? '1' : '0')
    },
  ]
}

function ItemText({
  item,
  editable,
  onSave,
}: {
  item: TodoItem
  editable: boolean
  onSave: (text: string) => void
}) {
  const t = useT()
  const [draft, setDraft] = useState<string | null>(null)
  if (draft === null) {
    return (
      <Typography
        component={editable ? 'button' : 'span'}
        onClick={editable ? () => setDraft(item.text) : undefined}
        sx={{
          flex: 1,
          minWidth: 0,
          textAlign: 'left',
          border: 0,
          bgcolor: 'transparent',
          p: 0,
          font: 'inherit',
          color: 'inherit',
          cursor: editable ? 'text' : 'default',
          textDecoration: item.checked ? 'line-through' : 'none',
          opacity: item.checked ? 0.6 : 1,
          overflowWrap: 'anywhere',
        }}
      >
        {item.text}
      </Typography>
    )
  }
  const commit = () => {
    const text = draft.trim()
    setDraft(null)
    if (text && text !== item.text) onSave(text)
  }
  return (
    <TextField
      autoFocus
      size="small"
      fullWidth
      label={t('Text')}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit()
        if (e.key === 'Escape') setDraft(null)
      }}
      sx={{ flex: 1 }}
    />
  )
}

/** One to-do list: a team's (team roles apply, guests read) or the caller's personal one (role "owner"). */
export function TodoPane({
  list,
  role,
  members,
  onListChanged,
}: {
  list: TodoList
  role?: Role
  members: Member[]
  /** The list was renamed or deleted here: the sidebar re-reads. */
  onListChanged: () => void
}) {
  const t = useT()
  const router = useRouter()
  const me = useSessionStore((s) => s.identity?.userId)
  const [items, setItems] = useState<TodoItem[]>([])
  const [error, setError] = useState('')
  const [adding, setAdding] = useState('')
  const [hideDone, setHideDone] = useSessionFlag('eerp.teams.todo.hideDone')
  const [mine, setMine] = useSessionFlag('eerp.teams.todo.mine')
  const [menu, setMenu] = useState<HTMLElement | null>(null)
  const [dialog, setDialog] = useState<'rename' | 'delete' | null>(null)
  const [name, setName] = useState('')
  const fail = (e: unknown) =>
    setError(e instanceof Error && e.message ? e.message : t('The change could not be saved.'))
  const canWrite = role === 'owner' || role === 'member'
  const canEditList = !list.team_id || role === 'owner' || list.owner_id === me
  const assignees = members.filter((m) => m.role === 'owner' || m.role === 'member')
  const home = list.team_id ? `/teams/${list.team_id}` : '/teams/todo'

  useEffect(() => {
    listTodoItems(list.id).then(setItems, fail)
  }, [list.id])
  // Frames sent while the socket was down are not replayed: re-read the items.
  useEffect(
    () => onLiveReconnect(() => void listTodoItems(list.id).then(setItems, fail)),
    [list.id],
  )

  // Live frames from other people's writes (and an echo of ours, applied idempotently).
  useEffect(
    () =>
      onChatFrame((f) => {
        const frame = f as unknown as {
          type: string
          action: string
          list_id?: string
          item?: TodoItem
          list?: TodoList
        }
        if (
          frame.type === 'todo_list' &&
          frame.action === 'deleted' &&
          frame.list?.id === list.id
        ) {
          router.push(erpPath(home))
          return
        }
        if (frame.type !== 'todo_item' || frame.list_id !== list.id || !frame.item) return
        const it = frame.item
        setItems((cur) =>
          frame.action === 'deleted'
            ? cur.filter((x) => x.id !== it.id)
            : cur.some((x) => x.id === it.id)
              ? cur.map((x) => (x.id === it.id ? it : x))
              : [...cur, it],
        )
      }),
    [list.id, home, router],
  )

  const reorder = useReorder(items, (ids) => orderTodoItems(list.id, ids), fail)
  const replace = (it: TodoItem) => setItems((cur) => cur.map((x) => (x.id === it.id ? it : x)))
  const patch = (id: string, p: TodoItemPatch) => updateTodoItem(id, p).then(replace, fail)
  const add = () => {
    const text = adding.trim()
    if (!text) return
    setAdding('')
    createTodoItem(list.id, { text }).then(
      (it) => setItems((cur) => (cur.some((x) => x.id === it.id) ? cur : [...cur, it])),
      fail,
    )
  }
  const remove = (id: string) =>
    deleteTodoItem(id).then(() => setItems((cur) => cur.filter((x) => x.id !== id)), fail)
  const confirm = async () => {
    if (dialog === 'rename') await renameTodoList(list.id, name.trim())
    else {
      await deleteTodoList(list.id)
      router.push(erpPath(home))
    }
    setDialog(null)
    onListChanged()
  }

  const now = Date.now()
  // Personal items never have an assignee: the filter is a team list's only.
  const onlyMine = mine && !!list.team_id
  const visible = reorder.list.filter(
    (it) => (!hideDone || !it.checked) && (!onlyMine || it.assignee_id === me),
  )

  return (
    <Box sx={{ height: '100%', overflowY: 'auto', p: { xs: 1.5, sm: 3 } }}>
      <Stack direction="row" sx={{ alignItems: 'center', gap: 1, mb: 1.5, flexWrap: 'wrap' }}>
        <Stack sx={{ flex: 1, minWidth: 0 }}>
          <Typography
            variant="h5"
            component="h1"
            sx={{ minWidth: 0, overflowWrap: 'anywhere' }}
          >
            {list.name}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {list.team_id ? <T text="Team list" /> : <T text="Personal list" />}
          </Typography>
        </Stack>
        {list.team_id && (
          <ToggleButton size="small" value="mine" selected={mine} onChange={() => setMine(!mine)}>
            <T text="Assigned to me" />
          </ToggleButton>
        )}
        <ToggleButton
          size="small"
          value="done"
          selected={hideDone}
          onChange={() => setHideDone(!hideDone)}
        >
          <T text="Hide done" />
        </ToggleButton>
        {canEditList && (
          <IconButton aria-label={t('List options')} onClick={(e) => setMenu(e.currentTarget)}>
            ⋮
          </IconButton>
        )}
      </Stack>
      {error && (
        <Alert severity="error" onClose={() => setError('')} sx={{ mb: 1 }}>
          {error}
        </Alert>
      )}
      {canWrite && (
        <TextField
          fullWidth
          size="small"
          label={t('Add an item')}
          value={adding}
          onChange={(e) => setAdding(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') add()
          }}
          sx={{ mb: 1 }}
        />
      )}
      <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {visible.map((it) => {
          const late = isLate(it, now)
          return (
            <Box
              component="li"
              key={it.id}
              {...(canWrite ? reorder.itemProps(it.id) : {})}
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 1,
                py: 0.5,
                borderBottom: 1,
                borderColor: 'divider',
                flexWrap: { xs: 'wrap', sm: 'nowrap' },
              }}
            >
              <Checkbox
                checked={it.checked}
                disabled={!canWrite}
                onChange={(e) => void patch(it.id, { checked: e.target.checked })}
                slotProps={{ input: { 'aria-label': it.text } }}
              />
              <ItemText
                item={it}
                editable={canWrite}
                onSave={(text) => void patch(it.id, { text })}
              />
              {late && <Chip size="small" color="error" label={t('Overdue')} />}
              {it.checked && (
                <Typography component="span" variant="body2" color="text.secondary">
                  <T text="Done" />
                </Typography>
              )}
              {list.team_id && (
                <TextField
                  select
                  size="small"
                  label={t('Assignee')}
                  value={it.assignee_id ?? ''}
                  disabled={!canWrite}
                  onChange={(e) => void patch(it.id, { assignee_id: e.target.value || null })}
                  sx={{ minWidth: 130 }}
                >
                  <MenuItem value="">
                    <T text="Nobody" />
                  </MenuItem>
                  {assignees.map((m) => (
                    <MenuItem key={m.user_id} value={m.user_id}>
                      {m.display_name || m.email}
                    </MenuItem>
                  ))}
                </TextField>
              )}
              <DueField
                value={it.due_at}
                disabled={!canWrite}
                late={late}
                onSave={(due_at) => void patch(it.id, { due_at })}
              />
              {canWrite && (
                <IconButton
                  size="small"
                  aria-label={`${t('Delete item')} ${it.text}`}
                  onClick={() => void remove(it.id)}
                >
                  ✕
                </IconButton>
              )}
            </Box>
          )
        })}
      </Box>
      {visible.length === 0 && (
        <Typography color="text.secondary" sx={{ mt: 2 }}>
          <T text={items.length ? 'No item matches the filters.' : 'This list is empty.'} />
        </Typography>
      )}
      <Menu anchorEl={menu} open={!!menu} onClose={() => setMenu(null)}>
        <MenuItem
          onClick={() => {
            setMenu(null)
            setName(list.name)
            setError('')
            setDialog('rename')
          }}
        >
          <T text="Rename list" />
        </MenuItem>
        <MenuItem
          onClick={() => {
            setMenu(null)
            setError('')
            setDialog('delete')
          }}
        >
          <T text="Delete list" />
        </MenuItem>
      </Menu>
      <Dialog open={!!dialog} onClose={() => setDialog(null)} fullWidth maxWidth="xs">
        <DialogTitle>{dialog === 'rename' ? t('Rename list') : t('Delete list')}</DialogTitle>
        <DialogContent>
          {dialog === 'rename' ? (
            <TextField
              autoFocus
              fullWidth
              label={t('Name')}
              value={name}
              onChange={(e) => setName(e.target.value)}
              sx={{ mt: 1 }}
            />
          ) : (
            <Typography>
              <T text="Are you sure?" /> {t('Its items are deleted with it.')}
            </Typography>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDialog(null)}>
            <T text="Cancel" />
          </Button>
          <Button
            variant="contained"
            color={dialog === 'rename' ? 'primary' : 'error'}
            disabled={dialog === 'rename' && !name.trim()}
            onClick={() =>
              void confirm().catch((e: unknown) => {
                setDialog(null)
                fail(e)
              })
            }
          >
            {dialog === 'rename' ? <T text="Save" /> : <T text="Confirm" />}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  )
}
