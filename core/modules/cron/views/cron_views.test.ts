import { describe, expect, it, vi } from 'vitest'
import { headerButtonRegistry, ModuleRegistry } from '@eerp/core-front'
import cron, { CODE_TEMPLATE } from './cron_views'

const form = () => cron.routes.find((r) => r.path === '/cron/:id')!.descriptor
const fieldOf = (name: string) => form().fields.find((f) => f.name === name)

describe('cron FrontModule', () => {
  it('is named "cron" and registers both entities routes', () => {
    expect(cron.name).toBe('cron')
    expect(cron.routes.map((r) => r.path)).toEqual([
      '/cron',
      '/cron/:id',
      '/cron_history',
      '/cron_history/:id',
    ])
  })

  it('wires a tree list and a form over the cron entity', () => {
    const list = cron.routes.find((r) => r.path === '/cron')!
    const form = cron.routes.find((r) => r.path === '/cron/:id')!
    expect(list.descriptor.viewType).toBe('tree')
    expect(form.descriptor.viewType).toBe('form')
    expect([list, form].every((r) => r.descriptor.entity === 'cron')).toBe(true)
  })

  it('defaults Kanban to the status field and Calendar to execution_date', () => {
    const list = cron.routes.find((r) => r.path === '/cron')!
    expect(list.descriptor.viewModeDefaults).toEqual({
      kanbanStatusField: 'status',
      calendarDateField: 'execution_date',
    })
  })

  it('gates the Create button on cron:cron:write', () => {
    const list = cron.routes.find((r) => r.path === '/cron')!
    expect(list.descriptor.createPermission).toBe('cron:cron:write')
  })

  it('exposes action_code as a read-only long field (lands on the notebook first page)', () => {
    const form = cron.routes.find((r) => r.path === '/cron/:id')!
    const field = form.descriptor.fields.find((f) => f.name === 'action_code')
    expect(field?.widget).toBe('long')
    expect(field?.readOnly).toBe(true)
  })

  it('exposes the cron history as a read-only one2many relation on the form', () => {
    const form = cron.routes.find((r) => r.path === '/cron/:id')!
    const field = form.descriptor.fields.find((f) => f.name === 'history')
    expect(field?.type).toBe('relation')
    expect(field?.relation).toEqual({
      entity: 'cron_history',
      kind: 'one2many',
      inverseField: 'cron_id',
      labelField: 'created_at',
    })
  })

  it('cron_history has no createPermission (system-written only) and colors failed runs red on Calendar', () => {
    const list = cron.routes.find((r) => r.path === '/cron_history')!
    expect(list.descriptor.createPermission).toBeUndefined()
    expect(list.descriptor.viewModeDefaults).toEqual({
      calendarDateField: 'created_at',
      calendarColorField: 'failed',
    })
  })

  it('cron_history form offers a Download log action', () => {
    const form = cron.routes.find((r) => r.path === '/cron_history/:id')!
    expect(form.descriptor.actions).toEqual([
      { kind: 'action', label: 'Download log', action: 'cron_history.downloadLog' },
    ])
  })

  it('offers a kind radio and shows code or action fields by kind', () => {
    expect(fieldOf('kind')).toMatchObject({
      widget: 'radio',
      default: 'action',
      selection: { options: ['action', 'code'], labels: { action: 'Built-in action', code: 'Code' } },
    })
    const code = fieldOf('code')!
    expect(code).toMatchObject({ widget: 'code', widgetOptions: { markersField: 'build_output' } })
    expect(code.default).toBe(CODE_TEMPLATE)
    expect(CODE_TEMPLATE).toContain('func Run(ctx *eerp.Context) error')
    expect(code.states?.visible).toEqual({ field: 'kind', op: 'eq', value: 'code' })
    for (const name of ['action_id', 'action_code']) {
      expect(fieldOf(name)?.states?.visible).toEqual({ field: 'kind', op: 'ne', value: 'code' })
    }
    for (const name of ['build_status', 'build_output', 'built_at']) {
      expect(fieldOf(name)?.readOnly).toBe(true)
    }
    expect(fieldOf('schedule')?.widget).toBe('schedule')
    expect(fieldOf('timezone')?.type).toBe('text')
    expect(fieldOf('status')?.selection?.options).toEqual(['deactivated', 'active', 'stopped', 'archived'])
  })

  it('has Lint and Build for code writers on code crons, and Execute now', () => {
    const buttons = form().headerButtons ?? []
    expect(buttons.map((b) => b.name)).toEqual(['cron.lint', 'cron.build', 'cron.execute'])
    expect(buttons[0].permission).toBe('cron:code:write')
    expect(buttons[1].permission).toBe('cron:code:write')
    expect(buttons[2].permission).toBe('cron:cron:write')
  })

  it('saves the draft, then runs the server action', async () => {
    const runAction = vi.fn(async () => ({}))
    const setFieldAndCommit = vi.fn(async () => ({}))
    const ctx = { entity: 'cron', recordId: 'c1', draft: {}, relationOps: null, setFieldAndCommit, runAction }
    await headerButtonRegistry.get('cron.build')!.handler(ctx)
    expect(runAction).toHaveBeenCalledWith('build', { revalidate: undefined })
    await headerButtonRegistry.get('cron.execute')!.handler(ctx)
    expect(runAction).toHaveBeenCalledWith('execute', { revalidate: ['cron_history'] })

    const blocked = vi.fn(async () => ({}))
    await headerButtonRegistry.get('cron.lint')!.handler({ ...ctx, setFieldAndCommit: vi.fn(async () => null), runAction: blocked })
    expect(blocked).not.toHaveBeenCalled()
  })

  it('passes registry validation (layout, widgets, header buttons)', () => {
    expect(() => new ModuleRegistry().register(cron)).not.toThrow()
  })
})
