'use client'

import { useEffect, useState } from 'react'
import { Alert, Box, Button, MenuItem, TextField, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Typography } from '@mui/material'
import { useTheme } from '@mui/material/styles'
import { useRouter } from 'next/navigation'
import { erpPath, unwrapActionResult, usePhone, useT, type EntityListOptions } from '@eerp/core-front'
import { listRecords } from '@/lib/relation-actions'
import { addDaysIso, loadLevel, mondayOf, spreadWorkload } from './workload'

const PAGE_SIZE = 200
/** Hard read cap: loops page until a short page, and stops at 1000. */
const READ_CAP = 1000
/** Capacity a cell compares against when the user has no project_capacity row. */
const DEFAULT_CAPACITY = 40
/** in[] chunks: 100 ids per relation read (query-length bound). */
const CHUNK = 100

/** An open task in the window, as the list endpoint returns it (the window
 * filters keep date_start and deadline set, and planned hours above 0). */
type TaskRow = { id: string; date_start: string; deadline: string; planned_hours: number }
type Project = { id: string; name: string }
type User = { id: string; email: string }

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/**
 * Page through a list endpoint until a short page, capped at READ_CAP rows
 * (the rest is dropped). capped reports that the read hit the cap — at
 * exactly READ_CAP rows the server may hold more, so the caption still shows.
 */
async function pageAll<T>(
  entity: string,
  base: Omit<EntityListOptions, 'page' | 'pageSize'>,
): Promise<{ records: T[]; capped: boolean }> {
  const all: T[] = []
  for (let page = 1; ; page += 1) {
    const rows = unwrapActionResult(await listRecords(entity, { ...base, page, pageSize: PAGE_SIZE })) as T[]
    all.push(...rows)
    if (rows.length < PAGE_SIZE || all.length >= READ_CAP) break
  }
  return { records: all.slice(0, READ_CAP), capped: all.length >= READ_CAP }
}

/** Read every row the `in` query matches, 100 ids per request. */
async function chunkedAll<T>(entity: string, idField: string, ids: string[]): Promise<T[]> {
  const all: T[] = []
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { records } = await pageAll<T>(entity, { in: { [idField]: ids.slice(i, i + CHUNK) } })
    all.push(...records)
  }
  return all
}

/** Show the hours of a cell (integers stay integers, 2.5 stays "2.5"). */
function cellText(hours: number): string {
  return String(Math.round(hours * 100) / 100)
}

/** Tabular lining figures so week hours align by digit. */
const FIGURE = { fontFeatureSettings: '"tnum" 1, "lnum" 1' } as const

export function Workload() {
  const t = useT()
  const theme = useTheme()
  const phone = usePhone()
  const router = useRouter()
  const [projects, setProjects] = useState<Project[] | null>(null)
  const [projectFilter, setProjectFilter] = useState('')
  const [rows, setRows] = useState<{ key: string; label: string; hours: number[]; capacity: number }[] | null>(null)
  const [weeks, setWeeks] = useState<string[]>([])
  const [capped, setCapped] = useState(false)
  const [error, setError] = useState('')
  // 8 weeks on desktop, 4 on a phone (the user column stays sticky, the weeks
  // scroll inside their own box).
  const weekCount = phone ? 4 : 8

  async function load() {
    setError('')
    try {
      const windowStart = mondayOf(new Date())
      const windowWeeks = Array.from({ length: weekCount }, (_, i) => addDaysIso(windowStart, i * 7))
      const windowEnd = addDaysIso(windowWeeks[windowWeeks.length - 1], 7)
      // Open tasks with planned hours overlapping the window (both dates set by
      // the gte/lt window filters, hours above 0).
      const [projectsRes, tasksRes] = await Promise.all([
        pageAll<Project>('project', { order: 'name' }),
        pageAll<TaskRow>('project_task', {
          filter: { closed: 'false', ...(projectFilter ? { project_id: projectFilter } : {}) },
          gte: { deadline: windowStart },
          lt: { date_start: windowEnd },
          gt: { planned_hours: '0' },
          order: 'date_start',
        }),
      ])
      setProjects(projectsRes.records)
      const { records: tasks, capped: isCapped } = tasksRes
      setCapped(isCapped)
      setWeeks(windowWeeks)
      const [assignees, capacitiesRes] = await Promise.all([
        chunkedAll<{ task_id: string; user_id: string }>('project_task_user', 'task_id', tasks.map((x) => x.id)),
        pageAll<{ user_id: string; hours_per_week: number }>('project_capacity', {}),
      ])
      const capacities = capacitiesRes.records
      const byTask = new Map<string, string[]>()
      for (const a of assignees) {
        const list = byTask.get(a.task_id) ?? []
        list.push(a.user_id)
        byTask.set(a.task_id, list)
      }
      const spread = spreadWorkload(
        tasks.map((x) => ({
          id: x.id,
          start: String(x.date_start).slice(0, 10),
          end: String(x.deadline).slice(0, 10),
          hours: Number(x.planned_hours),
          assignees: byTask.get(x.id) ?? [],
        })),
        windowWeeks,
      )
      const emails = new Map<string, string>()
      if (byTask.size > 0) {
        const ids = [...new Set(assignees.map((a) => a.user_id))]
        for (const u of await chunkedAll<User>('users', 'id', ids)) emails.set(u.id, u.email)
      }
      const capacityOf = new Map(capacities.map((c) => [c.user_id, Number(c.hours_per_week)]))
      const userKeys = [...spread.keys()].filter((k) => k !== '').sort((a, b) => (emails.get(a) ?? a).localeCompare(emails.get(b) ?? b))
      setRows([
        ...userKeys.map((k) => ({
          key: k,
          label: emails.get(k) ?? k,
          hours: spread.get(k) ?? new Array(windowWeeks.length).fill(0),
          capacity: capacityOf.get(k) ?? DEFAULT_CAPACITY,
        })),
        { key: '', label: t('Unassigned'), hours: spread.get('') ?? new Array(windowWeeks.length).fill(0), capacity: DEFAULT_CAPACITY },
      ])
    } catch (e) {
      setRows([])
      setWeeks([])
      setError(errorMessage(e))
    }
  }

  useEffect(() => {
    void load()
  }, [projectFilter, weekCount])

  if (rows === null || projects === null) {
    return (
      <Box>
        <Typography variant="h4" component="h1">
          {t('Workload')}
        </Typography>
      </Box>
    )
  }

  const headerBg = theme.erp?.subtle ?? theme.palette.action.hover
  const sticky = { position: 'sticky', left: 0, zIndex: 1, backgroundColor: theme.palette.background.paper } as const
  const stickyHead = { position: 'sticky', left: 0, zIndex: 2, backgroundColor: headerBg } as const
  const cellColors = (hours: number, capacity: number): { backgroundColor: string; color?: string } => {
    const level = loadLevel(hours, capacity)
    if (level === 'warning') {
      return {
        backgroundColor: theme.erp?.['warning-bg'] ?? theme.palette.warning.main,
        color: theme.erp?.warning ?? theme.palette.warning.contrastText,
      }
    }
    if (level === 'error') {
      return {
        backgroundColor: theme.erp?.['error-bg'] ?? theme.palette.error.main,
        color: theme.erp?.error ?? theme.palette.error.contrastText,
      }
    }
    return { backgroundColor: 'transparent' }
  }
  const occupancyLabel = (row: { label: string }, w: string, hours: number, capacity: number) =>
    `${row.label} ${w}: ${cellText(hours)} ${t('Hours')} (${capacity > 0 ? Math.round((hours / capacity) * 100) : 0}% ${t('Capacity')})`

  return (
    <Box>
      <Typography variant="h4" component="h1">
        {t('Workload')}
      </Typography>
      <Box sx={{ my: 2, maxWidth: { xs: '100%', md: 320 } }}>
        <TextField
          select
          fullWidth
          size="small"
          label={t('Project')}
          value={projectFilter}
          onChange={(e) => setProjectFilter(String(e.target.value))}
        >
          <MenuItem value="">{t('All projects')}</MenuItem>
          {projects.map((p) => (
            <MenuItem key={p.id} value={p.id}>
              {p.name}
            </MenuItem>
          ))}
        </TextField>
      </Box>
      {error ? <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert> : null}
      {capped ? (
        <Typography variant="caption" color="text.secondary">
          {t('First 1000 shown')}
        </Typography>
      ) : null}
      <TableContainer
        sx={{
          mt: 2,
          overflowX: 'auto',
          maxWidth: '100%',
          bgcolor: 'background.paper',
          border: '1px solid',
          borderColor: 'divider',
          borderRadius: '8px',
          '& .MuiTableHead-root .MuiTableCell-root': {
            backgroundColor: headerBg,
            fontWeight: 600,
          },
        }}
      >
        <Table size="small" sx={{ minWidth: 720 }}>
          <TableHead>
            <TableRow>
              <TableCell scope="col" style={stickyHead}>{t('User')}</TableCell>
              {weeks.map((w) => (
                <TableCell key={w} scope="col" align="right" sx={{ ...FIGURE, whiteSpace: 'nowrap' }}>
                  {w}
                </TableCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.key || 'unassigned'} aria-label={row.label}>
                <TableCell component="th" scope="row" style={sticky}>{row.label}</TableCell>
                {weeks.map((w, i) => {
                  const hours = row.hours[i] ?? 0
                  if (hours <= 0) return <TableCell key={w} align="right" sx={FIGURE} />
                  const level = loadLevel(hours, row.capacity)
                  const style = cellColors(hours, row.capacity)
                  if (row.key === '') {
                    // The Unassigned row has no user to filter the tasks by.
                    return (
                      <TableCell
                        key={w}
                        align="right"
                        sx={{ ...FIGURE, fontWeight: level === 'neutral' ? undefined : 600 }}
                        style={style}
                        title={occupancyLabel(row, w, hours, row.capacity)}
                      >
                        {cellText(hours)}
                      </TableCell>
                    )
                  }
                  return (
                    <TableCell key={w} align="right" sx={{ p: 0.5, ...FIGURE }}>
                      <Button
                        size="small"
                        aria-label={occupancyLabel(row, w, hours, row.capacity)}
                        title={occupancyLabel(row, w, hours, row.capacity)}
                        data-level={level}
                        style={style}
                        sx={{
                          width: '100%',
                          justifyContent: 'flex-end',
                          fontWeight: level === 'neutral' ? undefined : 600,
                          ...FIGURE,
                          // Focus is an inset outline inside the clipped cell,
                          // never a recolor: the load fill stays the occupancy.
                          '&:focus-visible': { outline: `2px solid ${theme.erp?.focus ?? theme.palette.primary.main}`, outlineOffset: -2 },
                        }}
                        onClick={() => router.push(erpPath(`/project/tasks?filter[assignees]=${row.key}`))}
                      >
                        {cellText(hours)}
                      </Button>
                    </TableCell>
                  )
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </Box>
  )
}
