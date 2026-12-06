import {
  registerHeaderButtonAction,
  type FrontModule,
  type FrontRoute,
  type HeaderButtonDescriptor,
  type ViewDescriptor,
} from '@eerp/core-front'
import { cronHistoryRoutes } from './cron_history_views'

// Cron frontend — DESCRIPTORS ONLY (same discipline as core/modules/crm's
// views file). Two entities, both on the GENERIC CRUD surface (see
// core/modules/cron/module.go): 'cron' (the scheduled action itself, this
// file) and 'cron_history' (one row per execution attempt,
// cron_history_views.ts). Riding the generic surface is what gives 'cron'
// its List/Kanban/Calendar/Graph views for free through the standard engine
// — no custom list/kanban/calendar component was written for this feature
// (docs/adr/ADR-016-cron-scheduler.md).
//
// This file doubles as the module's ASSEMBLER (the one default-exported
// FrontModule module.json points to) because the 'cron' entity happens to
// share its name with the module itself — ModuleRegistry.register() is
// idempotent by module NAME (registry.ts), so only one file may ever
// default-export the FrontModule; naming a separate empty aggregator
// "cron_views.ts" alongside this file's own natural name would collide.
// cron_history_views.ts stays a plain pieces-only file, imported below.

/** The Cron record as served by Go's /cron endpoints (BaseModel + business fields). */
export interface Cron {
  id: string
  name: string
  /** Names a registered core/internal/cron.Action by id — see action_code. */
  action_id?: string
  /** Read-only: the resolved Action's Go source, populated server-side
   * (core/modules/cron/handler.go's Create/Update override) whenever
   * action_id is set — never edited here. */
  action_code?: string
  /** ISO datetime; the scheduler clears this back to null once it has run. */
  execution_date?: string | null
  /** One of the selection field's options: deactivated/active/archived. */
  status?: string
  run_as_user_id?: string | null
  /** Years of cron_history this cron's own runs survive before the
   * retention sweep removes them; 0/unset = the sweep's own default (1). */
  history_retention_years?: number
}

/** What a new code cron starts from: the eerp SDK (tools/cron-builder/sdk/eerp). */
export const CODE_TEMPLATE = `package main

import "eerp"

// Run is called once per run, as the cron's "Run as" user: every API call
// goes through that user's permissions.
func Run(ctx *eerp.Context) error {
	leads, err := ctx.List("crm", eerp.Query{"page_size": "100"})
	if err != nil {
		return err
	}
	for _, l := range leads.Data {
		ctx.Log("lead %v", l["name"])
	}
	return nil
}
`

const isCode = { field: 'kind', op: 'eq', value: 'code' } as const
const isAction = { field: 'kind', op: 'ne', value: 'code' } as const

const statusField: ViewDescriptor['fields'][number] = {
  name: 'status',
  label: 'Status',
  type: 'selection',
  // Declared order is Kanban's own column order — "archived" trailing
  // last is the closest available approximation of "hidden by default"
  // (docs/adr/ADR-016-cron-scheduler.md's Deliberate cuts section).
  // "stopped": a cron that can't run as it is (no build, broken code, a
  // vanished action) — set by Go, ADR-046.
  selection: { options: ['deactivated', 'active', 'stopped', 'archived'] },
}

const cronListFields: ViewDescriptor['fields'] = [
  { name: 'name', label: 'Name', type: 'text', required: true },
  {
    name: 'kind',
    label: 'Kind',
    type: 'selection',
    widget: 'radio',
    selection: { options: ['action', 'code'], labels: { action: 'Built-in action', code: 'Code' } },
    default: 'action',
  },
  { name: 'action_id', label: 'Action', type: 'text', required: true, states: { visible: isAction } },
  { name: 'execution_date', label: 'Execution date', type: 'date', widget: 'datetime' },
  statusField,
]

// Relation/detail fields render on the FORM only — same split crm's own
// views file makes, for the same reason (the list DataGrid has no good way
// to show a relation FK or a long code blob).
const cronFormFields: ViewDescriptor['fields'] = [
  ...cronListFields,
  { name: 'schedule', label: 'Schedule', type: 'text', widget: 'schedule' },
  { name: 'timezone', label: 'Timezone', type: 'text' },
  {
    name: 'run_as_user_id',
    label: 'Run as',
    type: 'relation',
    // Users carries no separate display-name column (core/CLAUDE.md's
    // internal/settings note) — email is the closest thing to one.
    relation: { entity: 'users', kind: 'many2one', labelField: 'email' },
  },
  {
    name: 'history_retention_years',
    label: 'History retention (years)',
    type: 'number',
    widget: 'int',
  },
  {
    name: 'build_status',
    label: 'Build',
    type: 'selection',
    selection: {
      options: ['none', 'ok', 'failed', 'stale'],
      labels: { none: 'Not built', ok: 'Built', failed: 'Build failed', stale: 'Code changed since the build' },
    },
    readOnly: true,
    states: { visible: isCode },
  },
  { name: 'built_at', label: 'Built at', type: 'date', widget: 'datetime', readOnly: true, states: { visible: isCode } },
  {
    // The user's Go source (ADR-046); build_output's file:line:col errors
    // mark their line in the editor.
    name: 'code',
    label: 'Code',
    type: 'text',
    widget: 'code',
    widgetOptions: { markersField: 'build_output' },
    default: CODE_TEMPLATE,
    states: { visible: isCode },
  },
  {
    name: 'build_output',
    label: 'Lint and build output',
    type: 'text',
    widget: 'long',
    readOnly: true,
    states: { visible: isCode },
  },
  {
    // The registered action's Go source, resolved by Go — read-only.
    name: 'action_code',
    label: 'Action code',
    type: 'text',
    widget: 'long',
    readOnly: true,
    states: { visible: isAction },
  },
  {
    // Read-only embedded grid of this cron's own past runs — the natural
    // way to reach a cron's history without a separate top-level menu
    // entry (cron_history has no app_mode tile). Virtual: never part of
    // the cron commit payload.
    name: 'history',
    label: 'History',
    type: 'relation',
    relation: { entity: 'cron_history', kind: 'one2many', inverseField: 'cron_id', labelField: 'created_at' },
  },
]

const field = (name: string) => ({ kind: 'field' as const, name })

// Explicit layout: the code editor needs the full width of a notebook page.
const cronFormLayout: ViewDescriptor['layout'] = [
  { kind: 'row', id: '__form_header', children: [{ kind: 'field', name: 'name', variant: 'title' }] },
  {
    kind: 'group',
    id: '__form_columns',
    columns: 2,
    children: ['kind', 'action_id', 'status', 'run_as_user_id', 'schedule', 'timezone', 'execution_date',
      'history_retention_years', 'build_status', 'built_at'].map(field),
  },
  {
    kind: 'notebook',
    id: '__form_notebook',
    children: [
      { kind: 'page', id: 'cron_code', title: 'Code', children: ['code', 'build_output', 'action_code'].map(field) },
      { kind: 'page', id: 'cron_history', title: 'History', children: [field('history')] },
    ],
  },
]

// Lint/Build/Execute now run server-side (POST /cron/:id/<action>); the
// draft is saved first so they act on what the user sees.
for (const action of ['lint', 'build', 'execute'] as const) {
  registerHeaderButtonAction({
    entity: 'cron',
    name: `cron.${action}`,
    handler: async (ctx) => {
      if ((await ctx.setFieldAndCommit({})) === null) return
      await ctx.runAction?.(action, { revalidate: action === 'execute' ? ['cron_history'] : undefined })
    },
  })
}

const saved = { field: 'id', op: 'set' } as const
const cronHeaderButtons: HeaderButtonDescriptor[] = [
  { name: 'cron.lint', label: 'Lint', variant: 'secondary', permission: 'cron:code:write', states: { visible: { all: [saved, isCode] } } },
  { name: 'cron.build', label: 'Build', permission: 'cron:code:write', states: { visible: { all: [saved, isCode] } } },
  { name: 'cron.execute', label: 'Execute now', variant: 'secondary', permission: 'cron:cron:write', states: { visible: saved } },
]

const listView: ViewDescriptor = {
  entity: 'cron',
  viewType: 'tree',
  fields: cronListFields,
  formPath: '/cron/:id',
  createPermission: 'cron:cron:write',
  permissions: ['cron:cron:read'],
  viewModeDefaults: { kanbanStatusField: 'status', calendarDateField: 'execution_date' },
}

const formView: ViewDescriptor = {
  entity: 'cron',
  viewType: 'form',
  fields: cronFormFields,
  layout: cronFormLayout,
  headerButtons: cronHeaderButtons,
  permissions: ['cron:cron:read'],
}

const cronRoutes: FrontRoute[] = [
  { path: '/cron', descriptor: listView, permission: 'cron:cron:read' },
  { path: '/cron/:id', descriptor: formView, permission: 'cron:cron:read' },
]

const cron: FrontModule = {
  name: 'cron',
  routes: [...cronRoutes, ...cronHistoryRoutes],
}

export default cron
