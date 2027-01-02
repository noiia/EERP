'use client'
import { useCallback, useEffect, useState } from 'react'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Chip from '@mui/material/Chip'
import IconButton from '@mui/material/IconButton'
import List from '@mui/material/List'
import ListItem from '@mui/material/ListItem'
import ListItemText from '@mui/material/ListItemText'
import Tooltip from '@mui/material/Tooltip'
import Typography from '@mui/material/Typography'
import { usePermission } from '../auth/Can'
import { serializeError, toApiError, type SerializedError } from '../api/errors'
import { useT } from '../i18n/translate'
import { fieldLabel } from './descriptor'
import { DependencyWizard, RELATION_LABELS, type WizardLink, type WizardRole, type WizardTask, type WizardValue } from './dependency-wizard'
import { ErrorAlert } from './error-alert'
import { byPrefixAndName, FontAwesomeIcon } from './icons'
import { junctionColumns, MissingOpsHint, relationOf } from './relation-widgets'
import { useRelationOps, type RelationRecord } from './relation-ops'
import type { WidgetProps } from './widgets'

// relation/dependencies (many2many over a link table): a task's predecessors and successors,
// grouped, each with its relation type and lag, added and edited through DependencyWizard and
// written at once (like the tags widget). `relation.viaFields.own` is the successor column,
// `related` the predecessor one; `widgetOptions` names the link's `typeField`/`lagField` and the
// `scopeField` both tasks share (the wizard offers only tasks with this record's value).

/** The most tasks the wizard's picker reads (ADR-032: never an unbounded read). */
const CANDIDATE_CAP = 1000
const PAGE = 200

interface Row {
  id: string
  /** The other task. */
  other: string
  type: string
  lag: number
  role: WizardRole
}

function lagText(lag: number): string {
  return lag ? `${lag > 0 ? '+' : ''}${lag} d` : ''
}

export function RelationDependenciesWidget({ field, disabled, entity, recordId, draft }: WidgetProps) {
  const t = useT()
  const ops = useRelationOps()
  const rel = relationOf(field)
  const via = rel.via as string
  const cols = junctionColumns(rel, entity ?? '')
  const labelField = rel.labelField ?? 'name'
  const opts = field.widgetOptions ?? {}
  const typeField = typeof opts.typeField === 'string' ? opts.typeField : null
  const lagField = typeof opts.lagField === 'string' ? opts.lagField : null
  const manualField = typeof opts.manualField === 'string' ? opts.manualField : null
  const scopeField = typeof opts.scopeField === 'string' ? opts.scopeField : null
  const scope = scopeField ? (draft?.[scopeField] as string | null | undefined) : undefined
  const canWrite = usePermission(`${via}:${via}:write`) && !disabled
  const [rows, setRows] = useState<Row[]>([])
  const [names, setNames] = useState<Record<string, string>>({})
  const [error, setError] = useState<SerializedError | null>(null)
  const [wizard, setWizard] = useState<{ row?: Row } | null>(null)
  const [candidates, setCandidates] = useState<WizardTask[] | null>(null)
  const [projectLinks, setProjectLinks] = useState<WizardLink[]>([])

  const toRow = useCallback(
    (r: RelationRecord, role: WizardRole): Row => ({
      id: String(r.id),
      other: String(role === 'successor' ? r[cols.related] : r[cols.own]),
      type: (typeField && String(r[typeField] ?? '')) || 'fs',
      lag: lagField ? Number(r[lagField]) || 0 : 0,
      role,
    }),
    [cols.own, cols.related, typeField, lagField],
  )

  const load = useCallback(async () => {
    if (!ops || !recordId) return
    // Predecessors: links whose successor is this task; successors the other way round.
    const [preds, succs] = await Promise.all([
      ops.list(via, { filter: { [cols.own]: recordId } }),
      ops.list(via, { filter: { [cols.related]: recordId } }),
    ])
    const next = [...preds.map((r) => toRow(r, 'successor')), ...succs.map((r) => toRow(r, 'predecessor'))]
    const ids = [...new Set(next.map((r) => r.other))]
    const related = ids.length ? await ops.list(rel.entity, { in: { id: ids } }) : []
    setNames((n) => ({ ...n, ...Object.fromEntries(related.map((r) => [String(r.id), String(r[labelField] ?? '')])) }))
    setRows(next)
  }, [ops, recordId, via, cols.own, cols.related, rel.entity, labelField, toRow])

  useEffect(() => {
    load().catch((e: unknown) => setError(serializeError(toApiError(e))))
  }, [load])

  // The picker's tasks and the scope's links, read when the wizard first opens.
  const openWizard = async (row?: Row) => {
    setError(null)
    if (!ops) return
    if (!row && candidates == null) {
      try {
        const scoped = scopeField && scope ? { filter: { [scopeField]: scope } } : {}
        const tasks: WizardTask[] = []
        const links: WizardLink[] = []
        for (let page = 1; tasks.length < CANDIDATE_CAP; page++) {
          const res = ops.listPage
            ? (await ops.listPage(rel.entity, { ...scoped, order: labelField, page, pageSize: PAGE })).records
            : await ops.list(rel.entity, { ...scoped, order: labelField, page, pageSize: PAGE })
          tasks.push(...res.map((r) => ({ id: String(r.id), name: String(r[labelField] ?? '') })))
          if (res.length < PAGE) break
        }
        for (let page = 1; links.length < CANDIDATE_CAP * 4; page++) {
          const res = await ops.list(via, { ...scoped, order: 'id', page, pageSize: PAGE })
          links.push(...res.map((r) => ({ from: String(r[cols.related]), to: String(r[cols.own]) })))
          if (res.length < PAGE) break
        }
        setCandidates(tasks.slice(0, CANDIDATE_CAP))
        setProjectLinks(links)
      } catch (e) {
        setError(serializeError(toApiError(e)))
        return
      }
    }
    setWizard({ row })
  }

  // A type picked on the form is a person's choice: the Gantt then only proposes others.
  const linkBody = (v: WizardValue, manual: boolean | null) => {
    const body: Record<string, unknown> = {}
    if (typeField) body[typeField] = v.type
    if (lagField) body[lagField] = v.lag
    if (manualField && manual != null) body[manualField] = manual
    return body
  }
  const create = async (v: WizardValue) => {
    await ops!.create(via, { [cols.own]: v.to, [cols.related]: v.from, ...linkBody(v, true) })
    setProjectLinks((ls) => [...ls, { from: v.from, to: v.to }])
    await load()
  }
  const update = async (row: Row, v: WizardValue) => {
    await ops!.update!(via, row.id, linkBody(v, v.type !== row.type ? true : null))
    await load()
  }
  const remove = async (row: Row) => {
    setError(null)
    try {
      await ops!.remove(via, row.id)
      setRows((rs) => rs.filter((r) => r.id !== row.id))
      setProjectLinks((ls) => ls.filter((l) => !(row.role === 'successor' ? l.from === row.other && l.to === recordId : l.from === recordId && l.to === row.other)))
    } catch (e) {
      setError(serializeError(toApiError(e)))
    }
  }

  const label = field.hideLabel ? null : t(fieldLabel(field))
  if (!ops) return <MissingOpsHint label={label} />
  if (!recordId) {
    return (
      <Box>
        {label ? <Typography variant="subtitle2">{label}</Typography> : null}
        <Typography variant="body2" color="text.secondary">
          {t('Available once the record has been saved.')}
        </Typography>
      </Box>
    )
  }
  const self: WizardTask = { id: recordId, name: String(draft?.[labelField] ?? '') }
  const group = (role: WizardRole, title: string) => {
    const list = rows.filter((r) => r.role === role)
    return (
      <Box>
        <Typography variant="overline" component="h3" color="text.secondary">
          {t(title)}
        </Typography>
        {list.length === 0 ? (
          <Typography variant="body2" color="text.secondary">
            {t('None')}
          </Typography>
        ) : (
          <List dense disablePadding aria-label={t(title)}>
            {list.map((r) => {
              const name = names[r.other] ?? r.other
              return (
                <ListItem
                  key={r.id}
                  disableGutters
                  data-testid={`dependency-row-${r.id}`}
                  secondaryAction={
                    canWrite ? (
                      <>
                        {ops.update && typeField ? (
                          <Tooltip title={t('Edit dependency')}>
                            <IconButton size="small" aria-label={`${t('Edit dependency')} ${name}`} onClick={() => void openWizard(r)} sx={{ width: 44, height: 44 }}>
                              <FontAwesomeIcon icon={byPrefixAndName.fas['pen']} />
                            </IconButton>
                          </Tooltip>
                        ) : null}
                        <Tooltip title={t('Remove dependency')}>
                          <IconButton size="small" aria-label={`${t('Remove dependency')} ${name}`} onClick={() => void remove(r)} sx={{ width: 44, height: 44 }}>
                            <FontAwesomeIcon icon={byPrefixAndName.fas['trash']} />
                          </IconButton>
                        </Tooltip>
                      </>
                    ) : null
                  }
                >
                  <ListItemText primary={name} sx={{ minWidth: 0, mr: 1 }} />
                  <Chip size="small" label={r.type.toUpperCase()} title={t(RELATION_LABELS[r.type] ?? RELATION_LABELS.fs)} sx={{ mr: 1, flexShrink: 0 }} />
                  <Typography variant="body2" color="text.secondary" sx={{ minWidth: 48, flexShrink: 0, mr: canWrite ? 11 : 0 }}>
                    {lagText(r.lag)}
                  </Typography>
                </ListItem>
              )
            })}
          </List>
        )}
      </Box>
    )
  }

  const editing = wizard?.row
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      {label ? <Typography variant="subtitle2">{label}</Typography> : null}
      {group('successor', 'Predecessors')}
      {group('predecessor', 'Successors')}
      {canWrite ? (
        <Box>
          <Button size="small" startIcon={<FontAwesomeIcon icon={byPrefixAndName.fas['plus']} />} onClick={() => void openWizard()}>
            {t('Add dependency')}
          </Button>
        </Box>
      ) : null}
      <ErrorAlert error={error} />
      {wizard ? (
        editing ? (
          <DependencyWizard
            key={editing.id}
            open
            editing
            task={self}
            tasks={[self, { id: editing.other, name: names[editing.other] ?? editing.other }]}
            links={[]}
            initial={{ type: editing.type, lag: editing.lag, role: editing.role, other: editing.other }}
            onSave={(v) => update(editing, v)}
            onDelete={() => remove(editing)}
            onClose={() => setWizard(null)}
          />
        ) : (
          <DependencyWizard
            open
            task={self}
            tasks={candidates ?? []}
            links={projectLinks}
            onSave={create}
            onClose={() => setWizard(null)}
          />
        )
      ) : null}
    </Box>
  )
}
