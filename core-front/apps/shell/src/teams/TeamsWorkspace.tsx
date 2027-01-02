'use client'
import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import Drawer from '@mui/material/Drawer'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import {
  byPrefixAndName,
  FontAwesomeIcon,
  layout,
  onChatFrame,
  onLiveReconnect,
  T,
  usePhone,
  useRecordLabelStore,
  useSessionStore,
  useT,
} from '@eerp/core-front'
import {
  getTeam,
  listChannels,
  listDirect,
  listMembers,
  listPersonalTodoLists,
  listShared,
  listTeamTodoLists,
  type Channel,
  type DirectChat,
  type Member,
  type Team,
  type TodoList,
} from './client'
import {
  useChatStore,
  type ChatMessageFrame,
  type ChatDeletedFrame,
  type ChatReactionFrame,
  type ChatUpdatedFrame,
} from './chat-store'
import { ChatPane } from './ChatPane'
import { FilesPane } from './FilesPane'
import { SharedPane } from './SharedPane'
import { TodoPane } from './TodoPane'
import { Sidebar, type WorkspaceView } from './Sidebar'

// The shell's top bar is a dense MUI Toolbar (AppTopBar.tsx), 48px tall.
const TOP_BAR = 48
const SIDEBAR_WIDTH = 260

export function TeamsWorkspace({ teamId, view }: { teamId?: string; view: WorkspaceView }) {
  const t = useT()
  const me = useSessionStore((s) => s.identity?.userId)
  // The one shared phone switch (599.95 px): temporary drawer below 600 px.
  const phone = usePhone()
  const [drawer, setDrawer] = useState(false)
  const openerRef = useRef<HTMLButtonElement>(null)
  const drawerWasOpen = useRef(false)
  const [team, setTeam] = useState<Team | null>(null)
  const [members, setMembers] = useState<Member[]>([])
  const [channels, setChannels] = useState<Channel[]>([])
  const [directs, setDirects] = useState<DirectChat[]>([])
  const [teamTodos, setTeamTodos] = useState<TodoList[]>([])
  const [myTodos, setMyTodos] = useState<TodoList[]>([])
  // Attachments need file storage; Go mounts /shared only when S3 is configured.
  const [canAttach, setCanAttach] = useState(false)
  // foldersRev reloads the sidebar's folder tree; panelRev also remounts the chat's folder panel.
  const [foldersRev, setFoldersRev] = useState(0)
  const [panelRev, setPanelRev] = useState(0)
  const [folderName, setFolderName] = useState<string | null>(null)
  const unread = useChatStore((s) => s.unread)
  const directIds = useRef(new Set<string>())

  const reloadDirects = useCallback(() => {
    listDirect()
      .then((d) => {
        setDirects(d)
        directIds.current = new Set(d.map((x) => x.id))
        useChatStore.getState().setUnread(Object.fromEntries(d.map((x) => [x.id, x.unread])))
      })
      .catch(() => {})
  }, [])

  // Which scopes ('me', or a team id) have had their lists read: a list id missing from a read
  // scope is gone (or not ours), not still loading.
  const [todosRead, setTodosRead] = useState<Set<string>>(() => new Set())
  const markRead = (scope: string) =>
    setTodosRead((s) => (s.has(scope) ? s : new Set(s).add(scope)))
  const reloadTodos = useCallback(() => {
    listPersonalTodoLists()
      .then((lists) => {
        setMyTodos(lists)
        markRead('me')
      })
      .catch(() => {})
    if (teamId)
      listTeamTodoLists(teamId)
        .then((lists) => {
          setTeamTodos(lists)
          markRead(teamId)
        })
        .catch(() => {})
    else setTeamTodos([])
  }, [teamId])

  const reload = useCallback(() => {
    reloadDirects()
    reloadTodos()
    if (!teamId) return
    getTeam(teamId)
      .then(setTeam)
      .catch(() => setTeam(null))
    listMembers(teamId)
      .then(setMembers)
      .catch(() => setMembers([]))
    listChannels(teamId)
      .then((c) => {
        setChannels(c)
        useChatStore.getState().setUnread(Object.fromEntries(c.map((x) => [x.id, x.unread])))
      })
      .catch(() => setChannels([]))
  }, [teamId, reloadDirects, reloadTodos])

  useEffect(reload, [reload])
  // A linked folder, or one Go created for files sent: re-read folder_id and the sidebar's folder tree.
  const folderChanged = useCallback(() => {
    reload()
    setFoldersRev((n) => n + 1)
    setPanelRev((n) => n + 1)
  }, [reload])
  useEffect(() => {
    listShared().then(
      () => setCanAttach(true),
      () => setCanAttach(false),
    )
  }, [])

  useEffect(
    () =>
      onChatFrame((f) => {
        // A list created, renamed or deleted (by anyone): the sidebar re-reads; the open TodoPane takes item frames.
        if (f.type === 'todo_list') return reloadTodos()
        if (f.type === 'todo_item') return
        const store = useChatStore.getState()
        if (f.type === 'chat_reaction')
          return store.applyReactions(f as unknown as ChatReactionFrame)
        if (f.type === 'chat_message_deleted') return store.remove(f as unknown as ChatDeletedFrame)
        if (f.type === 'chat_message_updated') return store.update(f as unknown as ChatUpdatedFrame)
        const frame = f as unknown as ChatMessageFrame
        store.receive(frame)
        // A first message in a conversation this sidebar doesn't list yet.
        if (!frame.team_id && !directIds.current.has(frame.channel_id)) reloadDirects()
      }),
    [reloadDirects, reloadTodos],
  )

  // Frames sent while the socket was down are not replayed: re-read the sidebar and the open channel.
  useEffect(
    () =>
      onLiveReconnect(() => {
        reload()
        const open = useChatStore.getState().open
        if (open)
          useChatStore
            .getState()
            .load(open)
            .catch(() => {})
      }),
    [reload],
  )

  const closeDrawer = useCallback(() => {
    drawerWasOpen.current = false
    setDrawer(false)
    openerRef.current?.focus()
  }, [])

  // Close the drawer after navigating from it, returning focus to the opener.
  // teamId belongs here: switching team alone (same kind/id) must close it too.
  useEffect(() => {
    if (!drawerWasOpen.current) return
    drawerWasOpen.current = false
    setDrawer(false)
    openerRef.current?.focus()
  }, [teamId, view.kind, view.id])

  const direct = view.kind === 'direct' ? directs.find((d) => d.id === view.id) : undefined
  const todo = (view.kind === 'todo' ? [...myTodos, ...teamTodos] : []).find(
    (l) => l.id === view.id,
  )
  const channel = view.kind === 'channel' ? channels.find((c) => c.id === view.id) : undefined
  const candidates = (
    direct
      ? [{ user_id: direct.other_user.id, display_name: direct.other_user.display_name }]
      : members
  ).filter((m) => m.user_id !== me)

  // The breadcrumb's last crumb is the URL's last segment (a channel id, or "files") unless a
  // label is reported for it — the same store a record form reports its title to.
  const crumbKey = view.kind === 'files' ? 'files' : view.id
  const crumbLabel = todo
    ? teamId && team
      ? `${team.name} / ${todo.name}`
      : todo.name
    : direct
      ? direct.other_user.display_name || t('Disabled user')
      : !team
        ? null
        : channel
          ? `${team.name} / # ${channel.name}`
          : view.kind === 'files'
            ? `${team.name} / ${t('Files')}${view.id && folderName ? ` / ${folderName}` : ''}`
            : null
  useEffect(() => {
    if (!crumbKey || !crumbLabel) return
    useRecordLabelStore.getState().setLabel(crumbKey, crumbLabel)
    return () => useRecordLabelStore.getState().setLabel(crumbKey, null)
  }, [crumbKey, crumbLabel])

  // A file dropped where nothing accepts it must not make the browser open it and leave the app;
  // the chat pane (and the files pane) handle the drops they do accept first.
  const cancelFileDrop = {
    onDragOver: (e: DragEvent) => {
      if (e.dataTransfer.types.includes('Files')) e.preventDefault()
    },
    onDrop: (e: DragEvent) => {
      if (e.dataTransfer.types.includes('Files')) e.preventDefault()
    },
  }

  let main
  if ((view.kind === 'channel' || view.kind === 'direct') && view.id) {
    main = (
      <ChatPane
        key={view.id}
        channelId={view.id}
        title={direct ? direct.other_user.display_name : channel ? `# ${channel.name}` : ''}
        members={candidates}
        canAttach={canAttach}
        readOnly={view.kind === 'channel' && team?.role === 'guest'}
        teamId={channel ? teamId : undefined}
        folderId={channel?.folder_id}
        role={team?.role}
        foldersRev={panelRev}
        onFolderChanged={folderChanged}
        onFoldersChanged={() => setFoldersRev((n) => n + 1)}
      />
    )
  } else if (view.kind === 'files' && teamId) {
    // Remounted when the sidebar's folder menu changes a folder, so the listing re-reads.
    main = (
      <FilesPane
        key={`${view.id ?? ''}:${foldersRev}`}
        teamId={teamId}
        folderId={view.id}
        role={team?.role}
        onFoldersChanged={() => setFoldersRev((n) => n + 1)}
        onFolderName={setFolderName}
      />
    )
  } else if (view.kind === 'shared') {
    main = <SharedPane />
  } else if (todo) {
    // A personal list is the caller's own: they hold every right on it.
    main = (
      <TodoPane
        key={todo.id}
        list={todo}
        role={todo.team_id ? team?.role : 'owner'}
        members={todo.team_id ? members : []}
        onListChanged={reloadTodos}
      />
    )
  } else if (view.kind === 'todo') {
    // The workspace cancels the .erp-page inset for full-bleed panes; this
    // placeholder is not one, so restore the page inset here and present the
    // message as a structured empty state.
    main = (
      <Box
        data-testid="teams-todo-empty"
        sx={{
          px: { xs: layout.pageInsetPhone, sm: layout.pageInsetTablet, lg: layout.pageInsetX },
          py: { xs: layout.pageInsetPhone, sm: layout.pageInsetTablet, lg: layout.pageInsetY },
        }}
      >
        <Card variant="outlined" sx={{ p: 4 }}>
          <Stack spacing={1}>
            <Typography variant="h2" component="h2">
              <T text="To do lists" />
            </Typography>
            <Typography color="text.secondary">
              <T
                text={
                  !view.id
                    ? 'Create a list with the + next to To do lists.'
                    : todosRead.has(teamId ?? 'me')
                      ? 'This list no longer exists.'
                      : 'Loading…'
                }
              />
            </Typography>
          </Stack>
        </Card>
      </Box>
    )
  } else {
    main = (
      <Box
        sx={{
          px: { xs: layout.pageInsetPhone, sm: layout.pageInsetTablet, lg: layout.pageInsetX },
          py: { xs: layout.pageInsetPhone, sm: layout.pageInsetTablet, lg: layout.pageInsetY },
        }}
      >
        <Card variant="outlined" sx={{ p: 4 }}>
          <Stack spacing={1}>
            <Typography variant="h2" component="h2">
              <T text={view.kind === 'direct' ? 'Direct messages' : 'Channels'} />
            </Typography>
            <Typography color="text.secondary">
              <T
                text={
                  view.kind === 'direct'
                    ? 'Start a conversation with the + next to Direct messages.'
                    : 'This team has no channel yet.'
                }
              />
            </Typography>
          </Stack>
        </Card>
      </Box>
    )
  }

  const sidebar = (
    <Sidebar
      teamId={teamId}
      team={team}
      role={team?.role}
      foldersRev={foldersRev}
      teamTodos={teamTodos}
      myTodos={myTodos}
      members={members}
      channels={channels}
      directs={directs}
      unread={unread}
      view={view}
      onChanged={reload}
      onFoldersChanged={() => {
        setFoldersRev((n) => n + 1)
        setPanelRev((n) => n + 1)
      }}
    />
  )

  return (
    <Box
      sx={{
        // Full bleed: cancel the ERP page inset (xs/sm/lg, mirroring layout.tsx)
        // and fill the viewport under the top bar.
        mx: { xs: `calc(-1 * ${layout.pageInsetPhone})`, sm: `calc(-1 * ${layout.pageInsetTablet})`, lg: `calc(-1 * ${layout.pageInsetX})` },
        my: { xs: `calc(-1 * ${layout.pageInsetPhone})`, sm: `calc(-1 * ${layout.pageInsetTablet})`, lg: `calc(-1 * ${layout.pageInsetY})` },
        height: `calc(100dvh - ${TOP_BAR}px)`,
        display: 'flex',
        flexDirection: phone ? 'column' : 'row',
      }}
      {...cancelFileDrop}
    >
      {phone ? (
        <>
          <Box
            sx={{ borderBottom: 1, borderColor: 'divider', px: 1, minHeight: TOP_BAR, display: 'flex', alignItems: 'center' }}
          >
            <Button
              ref={openerRef}
              onClick={() => {
                drawerWasOpen.current = true
                setDrawer(true)
              }}
              aria-label={t('Open the sidebar')}
              aria-expanded={drawer}
              aria-controls="teams-sidebar-drawer"
              sx={{ height: 44, minWidth: 44, justifyContent: 'flex-start', gap: 1 }}
            >
              <FontAwesomeIcon icon={byPrefixAndName.fas.bars} aria-hidden />
              {team?.name ?? t('Teams')}
            </Button>
          </Box>
          <Drawer
            id="teams-sidebar-drawer"
            variant="temporary"
            open={drawer}
            onClose={closeDrawer}
            slotProps={{
              paper: {
                // Inline style, not sx: the theme's MuiDrawer.paper rule sets
                // width 360 on side anchors with higher specificity than an
                // sx class, which would override the 260 px Teams width.
                style: { width: `min(${SIDEBAR_WIDTH}px, calc(100vw - 32px))` },
                sx: {
                  top: TOP_BAR,
                  height: `calc(100% - ${TOP_BAR}px)`,
                },
              },
            }}
          >
            {sidebar}
          </Drawer>
        </>
      ) : (
        <Box sx={{ width: SIDEBAR_WIDTH, flexShrink: 0, borderRight: 1, borderColor: 'divider' }}>
          {sidebar}
        </Box>
      )}
      <Box sx={{ flex: 1, minWidth: 0, minHeight: 0 }}>{main}</Box>
    </Box>
  )
}
