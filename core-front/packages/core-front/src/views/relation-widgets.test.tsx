import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import Typography from '@mui/material/Typography'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'

// RelationListWidget navigates via the App Router when relation.formPath is declared.
const pushMock = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
}))

import type { FieldDescriptor, ViewDescriptor } from './descriptor'
import { moduleRegistry } from '../registry'
import { useCompanyStore } from './company-store'
import { useEntityRefreshStore } from './entity-refresh-store'
import { RelationOpsProvider, type RelationOps, type RelationRecord } from './relation-ops'
import { useHasLinksStore } from './required-relation-store'
import { setViewportWidth } from '../test/viewport'
import { fieldWidget, type WidgetProps } from './widgets'
import { ApiError } from '../api/errors'
import { useSaveFeedbackStore } from './save-feedback'

beforeEach(() => {
  useSaveFeedbackStore.setState({ pending: 0, savedAt: null })
})

// Relation widgets against stubbed RelationOps (the bound Server Actions the
// host provides): search set/unset, wizard select round-trip, tags add/remove
// over junction fixtures, o2m scoped rows.

const companies: RelationRecord[] = [
  { id: 'c1', name: 'Acme', status: 'customer' },
  { id: 'c2', name: 'Globex', status: 'lead' },
]

function stubOps(overrides: Partial<RelationOps> = {}): RelationOps {
  return {
    list: vi.fn(async () => companies),
    get: vi.fn(async (_entity: string, id: string) => companies.find((c) => c.id === id) ?? { id }),
    create: vi.fn(async (_entity: string, body: Record<string, unknown>) => ({ id: 'j-new', ...body })),
    remove: vi.fn(async () => undefined),
    ...overrides,
  }
}

function Harness({
  field,
  ops,
  onChange,
  onChangeField,
  initialValue,
  recordId,
  draft,
  disabled,
}: {
  field: FieldDescriptor
  ops: RelationOps
  onChange: (next: unknown) => void
  onChangeField: (name: string, value: unknown) => void
  initialValue: unknown
  recordId: string | null
  draft?: Record<string, unknown>
  disabled?: boolean
}) {
  const [value, setValue] = useState<unknown>(initialValue)
  const Widget = fieldWidget(field)
  return (
    <RelationOpsProvider ops={ops}>
      <Widget
        field={field}
        value={value}
        onChange={(next) => {
          onChange(next)
          setValue(next)
        }}
        onChangeField={onChangeField}
        entity="crm"
        recordId={recordId}
        draft={draft}
        disabled={disabled}
      />
    </RelationOpsProvider>
  )
}

function renderWidget(
  field: FieldDescriptor,
  ops: RelationOps,
  props: Partial<WidgetProps> = {},
) {
  const onChange = vi.fn()
  const onChangeField = vi.fn()
  render(
    <Harness
      field={field}
      ops={ops}
      onChange={onChange}
      onChangeField={onChangeField}
      initialValue={props.value ?? null}
      recordId={props.recordId !== undefined ? props.recordId : 'r1'}
      draft={props.draft}
      disabled={props.disabled}
    />,
  )
  return { onChange, onChangeField }
}

const searchField: FieldDescriptor = {
  name: 'contact_id',
  label: 'Company',
  type: 'relation',
  relation: { entity: 'contact', kind: 'many2one', labelField: 'name' },
}

const tagsField: FieldDescriptor = {
  name: 'tags',
  label: 'Tags',
  type: 'relation',
  relation: { entity: 'tag', kind: 'many2many', via: 'crm_tag', labelField: 'name' },
}

const listField: FieldDescriptor = {
  name: 'crm_records',
  label: 'CRM records',
  type: 'relation',
  relation: { entity: 'crm', kind: 'one2many', inverseField: 'contact_id', labelField: 'name' },
}

describe('relation/search (many2one)', () => {
  it('searches the related entity and sets the FK on pick', async () => {
    const ops = stubOps()
    const { onChange } = renderWidget(searchField, ops)

    const input = screen.getByRole('combobox')
    fireEvent.click(input)
    fireEvent.change(input, { target: { value: 'ac' } })

    // Debounced server-side search (Go authorizes; no client re-filtering).
    // 6 result rows — the create line is the dropdown's 7th entry.
    await waitFor(() =>
      expect(ops.list).toHaveBeenCalledWith('contact', {
        search: { name: 'ac' },
        pageSize: 6,
      }),
    )
    fireEvent.click(await screen.findByText('Acme'))
    expect(onChange).toHaveBeenCalledWith('c1')
    // The picked record renders as a tag.
    expect(await screen.findByText('Acme')).toBeInTheDocument()
  })

  it('labels the combobox with the field label', () => {
    renderWidget(searchField, stubOps())
    expect(screen.getByRole('combobox', { name: 'Company' })).toBeInTheDocument()
  })

  it('widgetOptions.fillFields: picking a record patches sibling fields via onChangeField (e.g. sale\'s customer_id -> customer_name/email)', async () => {
    const ops = stubOps()
    const { onChange, onChangeField } = renderWidget(
      { ...searchField, widgetOptions: { fillFields: { name: 'customer_name', status: 'customer_status' } } },
      ops,
    )

    const input = screen.getByRole('combobox')
    fireEvent.click(input)
    fireEvent.change(input, { target: { value: 'ac' } })
    fireEvent.click(await screen.findByText('Acme'))

    expect(onChange).toHaveBeenCalledWith('c1')
    // Both mapped columns come straight off the ALREADY-loaded search result
    // (companies' own 'Acme' row) — no second fetch.
    expect(onChangeField).toHaveBeenCalledWith('customer_name', 'Acme')
    expect(onChangeField).toHaveBeenCalledWith('customer_status', 'customer')
  })

  it('with no widgetOptions.fillFields declared, picking a record never touches onChangeField', async () => {
    const ops = stubOps()
    const { onChangeField } = renderWidget(searchField, ops)

    const input = screen.getByRole('combobox')
    fireEvent.click(input)
    fireEvent.change(input, { target: { value: 'ac' } })
    fireEvent.click(await screen.findByText('Acme'))

    expect(onChangeField).not.toHaveBeenCalled()
  })

  it('excludes the current record\'s own id from the results — by design, no per-field opt-in', async () => {
    const ops = stubOps()
    renderWidget(searchField, ops, { recordId: 'c1' })

    const input = screen.getByRole('combobox')
    fireEvent.click(input)
    fireEvent.change(input, { target: { value: 'a' } })

    await waitFor(() => expect(ops.list).toHaveBeenCalled())
    expect(await screen.findByText('Globex')).toBeInTheDocument()
    expect(screen.queryByText('Acme')).not.toBeInTheDocument()
  })

  it('renders the current FK as a tag and unlinks to null from its cross', async () => {
    const ops = stubOps()
    const { onChange } = renderWidget(searchField, ops, { value: 'c2' })

    // Label resolved through ops.get (the value is only the FK).
    expect(await screen.findByText('Globex')).toBeInTheDocument()
    expect(ops.get).toHaveBeenCalledWith('contact', 'c2')

    const tag = screen.getByText('Globex').closest('.MuiChip-root')!
    fireEvent.click(tag.querySelector('.MuiChip-deleteIcon')!)
    expect(onChange).toHaveBeenCalledWith(null)
    // Unlinked: back to the search input.
    expect(await screen.findByRole('combobox')).toBeInTheDocument()
  })

  it('create-from-search: the last option creates the record and sets the FK', async () => {
    const created = { id: 'c-new', name: 'Initech' }
    const ops = stubOps({ create: vi.fn(async () => created) })
    const { onChange } = renderWidget(searchField, ops)

    const input = screen.getByRole('combobox')
    fireEvent.click(input)
    fireEvent.change(input, { target: { value: 'Initech' } })

    // The 7th line, under the (up to 6) result rows.
    fireEvent.click(await screen.findByText('Create a new Contact'))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('Create a new Contact')

    // No form view is registered for 'contact' here → the labelField fallback
    // form, prefilled with the typed search text.
    const nameInput = within(dialog).getByDisplayValue('Initech')
    fireEvent.change(nameInput, { target: { value: 'Initech Ltd' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }))

    await waitFor(() =>
      expect(ops.create).toHaveBeenCalledWith('contact', expect.objectContaining({ name: 'Initech Ltd' })),
    )
    // The new record becomes the FK, exactly like a pick.
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('c-new'))
  })

  it('wizard: opens from the link icon, picking a row sets the value', async () => {
    const ops = stubOps()
    const { onChange } = renderWidget(searchField, ops)

    fireEvent.click(screen.getByRole('button', { name: 'Open selection wizard' }))
    expect(await screen.findByText('Select a record')).toBeInTheDocument()

    // The grid lists the related records; row click = select.
    fireEvent.click(await screen.findByText('Globex'))
    expect(onChange).toHaveBeenCalledWith('c2')
    await waitFor(() => expect(screen.queryByText('Select a record')).not.toBeInTheDocument())
  })

  it('hideLabel: true suppresses the caption but the search input still works', async () => {
    const ops = stubOps()
    renderWidget({ ...searchField, hideLabel: true }, ops)
    expect(screen.queryByText('Company')).not.toBeInTheDocument()
    expect(screen.getByRole('combobox')).toBeInTheDocument()
  })

  describe('relation.filter — static server-side scope (e.g. propertymanagement\'s uom_id: surface only)', () => {
    const scopedField: FieldDescriptor = {
      ...searchField,
      relation: { ...searchField.relation!, filter: { type: 'surface' } },
    }

    it('applies the filter to the dropdown\'s search read', async () => {
      const ops = stubOps()
      renderWidget(scopedField, ops)

      const input = screen.getByRole('combobox')
      fireEvent.click(input)
      fireEvent.change(input, { target: { value: 'ac' } })
      await waitFor(() =>
        expect(ops.list).toHaveBeenCalledWith(
          'contact',
          expect.objectContaining({ filter: { type: 'surface' } }),
        ),
      )
    })

    it('applies the filter to the link-icon wizard\'s own grid read', async () => {
      const ops = stubOps()
      renderWidget(scopedField, ops)

      fireEvent.click(screen.getByRole('button', { name: 'Open selection wizard' }))
      await waitFor(() =>
        expect(ops.list).toHaveBeenCalledWith(
          'contact',
          expect.objectContaining({ filter: { type: 'surface' } }),
        ),
      )
    })

    it('with no relation.filter declared, filter is omitted — unchanged for every existing many2one', async () => {
      const ops = stubOps()
      renderWidget(searchField, ops)

      const input = screen.getByRole('combobox')
      fireEvent.click(input)
      fireEvent.change(input, { target: { value: 'ac' } })
      await waitFor(() => expect(ops.list).toHaveBeenCalled())
      const [, options] = vi.mocked(ops.list).mock.calls[0]
      expect(options?.filter).toBeUndefined()
    })
  })

  describe('relation.filterFields — scope by a sibling field of the draft (project\'s stage_id by project_id)', () => {
    const scopedField: FieldDescriptor = {
      ...searchField,
      relation: { ...searchField.relation!, filter: { kind: 'x' }, filterFields: { project_id: 'project_id' } },
    }

    it('adds the draft value to the static filter, on the dropdown and the wizard', async () => {
      const ops = stubOps()
      renderWidget(scopedField, ops, { draft: { project_id: 'p1' } })

      const input = screen.getByRole('combobox')
      fireEvent.click(input)
      fireEvent.change(input, { target: { value: 'ac' } })
      await waitFor(() =>
        expect(ops.list).toHaveBeenCalledWith('contact', expect.objectContaining({ filter: { kind: 'x', project_id: 'p1' } })),
      )
      fireEvent.click(screen.getByRole('button', { name: 'Open selection wizard' }))
      await waitFor(() =>
        expect(ops.list).toHaveBeenLastCalledWith('contact', expect.objectContaining({ filter: { kind: 'x', project_id: 'p1' } })),
      )
    })

    it('leaves the column out while the sibling field is empty', async () => {
      const ops = stubOps()
      renderWidget(scopedField, ops, { draft: { project_id: null } })

      fireEvent.click(screen.getByRole('button', { name: 'Open selection wizard' }))
      await waitFor(() =>
        expect(ops.list).toHaveBeenCalledWith('contact', expect.objectContaining({ filter: { kind: 'x' } })),
      )
    })
  })

  describe('click-to-navigate', () => {
    beforeEach(() => {
      pushMock.mockClear()
      // moduleRegistry.formPathFor('contact') — resolved off the target
      // entity's own registered LIST view, same lookup FormListNav uses
      // (renderers.test.tsx's 'form record navigator' describe block).
      moduleRegistry.register({
        name: 'contact-nav-test-fixture',
        routes: [
          {
            path: '/contact/list',
            descriptor: { entity: 'contact', viewType: 'tree', fields: [], formPath: '/contact/:id' },
          },
        ],
      })
    })

    it('clicking the tag label navigates to the linked record\'s own form', async () => {
      const ops = stubOps()
      renderWidget(searchField, ops, { value: 'c2' })
      fireEvent.click(await screen.findByText('Globex'))
      expect(pushMock).toHaveBeenCalledWith('/app/contact/c2')
    })

    it('clicking the unlink cross unlinks instead of navigating', async () => {
      const ops = stubOps()
      const { onChange } = renderWidget(searchField, ops, { value: 'c2' })
      const tag = (await screen.findByText('Globex')).closest('.MuiChip-root')!
      fireEvent.click(tag.querySelector('.MuiChip-deleteIcon')!)
      expect(onChange).toHaveBeenCalledWith(null)
      expect(pushMock).not.toHaveBeenCalled()
    })
  })

  it('renders a persistent label above a bordered 40 px box matching a sibling TextField', async () => {
    const ops = stubOps()
    renderWidget(searchField, ops)
    const label = screen.getByText('Company')
    expect(getComputedStyle(label).position).not.toBe('absolute')
    const box = label.nextElementSibling as HTMLElement
    expect(getComputedStyle(box).minHeight).not.toBe('')
    expect(getComputedStyle(box).borderStyle).toBe('solid')
    expect(await screen.findByRole('combobox')).toBeInTheDocument()
  })

  it('hideLabel: true keeps the border (same as an unlabelled TextField still draws its outline) but omits the label text', async () => {
    const ops = stubOps()
    renderWidget({ ...searchField, hideLabel: true }, ops)
    expect(screen.queryByText('Company')).not.toBeInTheDocument()
    const row = (await screen.findByRole('combobox')).closest('.MuiStack-root')!
    expect(getComputedStyle(row.parentElement!).borderStyle).toBe('solid')
  })
})

describe('relation/tags (many2many)', () => {
  const junctions: RelationRecord[] = [
    { id: 'j1', crm_id: 'r1', tag_id: 'c1' },
    { id: 'j2', crm_id: 'r1', tag_id: 'c2' },
  ]

  it('labels the combobox with the field label', () => {
    renderWidget(tagsField, stubOps({
      list: vi.fn(async (entity: string) => (entity === 'crm_tag' ? [] : companies)),
    }))
    expect(screen.getByRole('combobox', { name: 'Tags' })).toBeInTheDocument()
  })

  it('excludes the current record\'s own id from the dropdown options — by design, no per-field opt-in', async () => {
    const ops = stubOps({
      list: vi.fn(async (entity: string) => (entity === 'crm_tag' ? [] : companies)),
    })
    renderWidget(tagsField, ops, { recordId: 'c1' })

    const input = screen.getByRole('combobox')
    fireEvent.click(input)
    fireEvent.change(input, { target: { value: 'a' } })

    await waitFor(() => expect(ops.list).toHaveBeenCalledWith('tag', expect.anything()))
    expect(await screen.findByText('Globex')).toBeInTheDocument()
    expect(screen.queryByText('Acme')).not.toBeInTheDocument()
  })

  it('optimistic add: renders the chip immediately before ops.create resolves and reconciles junctionId on success', async () => {
    let finishCreate!: (r: RelationRecord) => void
    const create = vi.fn(
      () => new Promise<RelationRecord>((resolve) => { finishCreate = resolve }),
    )
    const ops = stubOps({
      list: vi.fn(async (entity: string) => (entity === 'crm_tag' ? [] : companies)),
      create,
    })
    renderWidget(tagsField, ops)

    const input = screen.getByRole('combobox')
    fireEvent.click(input)
    fireEvent.change(input, { target: { value: 'glo' } })
    fireEvent.click(await screen.findByText('Globex'))

    expect(screen.getByText('Globex')).toBeInTheDocument()
    expect(create).toHaveBeenCalledWith('crm_tag', { crm_id: 'r1', tag_id: 'c2' })
    expect(ops.remove).not.toHaveBeenCalled()
    expect(useSaveFeedbackStore.getState().pending).toBe(1)

    finishCreate({ id: 'j-server', crm_id: 'r1', tag_id: 'c2' })
    await waitFor(() => expect(useSaveFeedbackStore.getState().pending).toBe(0))

    const tag = screen.getByText('Globex').closest('.MuiChip-root')!
    fireEvent.click(tag.querySelector('.MuiChip-deleteIcon')!)
    await waitFor(() => expect(ops.remove).toHaveBeenCalledWith('crm_tag', 'j-server'))
  })

  it('optimistic add: removes the chip and shows an error if ops.create rejects', async () => {
    let failCreate!: (e: Error) => void
    const create = vi.fn(
      () => new Promise<RelationRecord>((_resolve, reject) => { failCreate = reject }),
    )
    const ops = stubOps({
      list: vi.fn(async (entity: string) => (entity === 'crm_tag' ? [junctions[0]] : companies)),
      create,
    })
    renderWidget(tagsField, ops)
    expect(await screen.findByText('Acme')).toBeInTheDocument()

    const input = screen.getByRole('combobox')
    fireEvent.click(input)
    fireEvent.change(input, { target: { value: 'glo' } })
    fireEvent.click(await screen.findByText('Globex'))

    expect(screen.getByText('Globex')).toBeInTheDocument()
    expect(screen.getByText('Acme')).toBeInTheDocument()

    failCreate(new Error('create failed'))
    await waitFor(() => expect(screen.queryByText('Globex')).not.toBeInTheDocument())
    expect(screen.getByText('Acme')).toBeInTheDocument()
    expect(await screen.findByRole('alert')).toHaveTextContent('create failed')
    expect(useSaveFeedbackStore.getState().pending).toBe(0)
  })

  it('add-then-immediate-unlink race: keeps chip hidden and removes the orphan junction once ops.create resolves', async () => {
    let finishCreate!: (r: RelationRecord) => void
    const create = vi.fn(
      () => new Promise<RelationRecord>((resolve) => { finishCreate = resolve }),
    )
    const ops = stubOps({
      list: vi.fn(async (entity: string) => (entity === 'crm_tag' ? [] : companies)),
      create,
    })
    renderWidget(tagsField, ops)

    const input = screen.getByRole('combobox')
    fireEvent.click(input)
    fireEvent.change(input, { target: { value: 'glo' } })
    fireEvent.click(await screen.findByText('Globex'))

    const tag = screen.getByText('Globex').closest('.MuiChip-root')!
    fireEvent.click(tag.querySelector('.MuiChip-deleteIcon')!)

    expect(screen.queryByText('Globex')).not.toBeInTheDocument()
    expect(ops.remove).not.toHaveBeenCalled()

    finishCreate({ id: 'j-orphan', crm_id: 'r1', tag_id: 'c2' })
    await waitFor(() => expect(ops.remove).toHaveBeenCalledWith('crm_tag', 'j-orphan'))
    expect(screen.queryByText('Globex')).not.toBeInTheDocument()
    await waitFor(() => expect(useSaveFeedbackStore.getState().pending).toBe(0))
  })

  it('optimistic unlink: removes the chip immediately before ops.remove resolves and restores it in place with error on reject', async () => {
    let failRemove!: (e: Error) => void
    const remove = vi.fn(
      () => new Promise<void>((_resolve, reject) => { failRemove = reject }),
    )
    const ops = stubOps({
      list: vi.fn(async (entity: string) => (entity === 'crm_tag' ? junctions : companies)),
      remove,
    })
    renderWidget(tagsField, ops)

    expect(await screen.findByText('Acme')).toBeInTheDocument()
    expect(await screen.findByText('Globex')).toBeInTheDocument()

    const tag = screen.getByText('Acme').closest('.MuiChip-root')!
    fireEvent.click(tag.querySelector('.MuiChip-deleteIcon')!)

    expect(screen.queryByText('Acme')).not.toBeInTheDocument()
    expect(screen.getByText('Globex')).toBeInTheDocument()
    expect(remove).toHaveBeenCalledWith('crm_tag', 'j1')
    expect(useSaveFeedbackStore.getState().pending).toBe(1)

    failRemove(new Error('remove failed'))
    expect(await screen.findByText('Acme')).toBeInTheDocument()
    const labels = Array.from(document.querySelectorAll('.MuiChip-label')).map((el) => el.textContent)
    expect(labels).toEqual(['Acme', 'Globex'])
    expect(await screen.findByRole('alert')).toHaveTextContent('remove failed')
    expect(useSaveFeedbackStore.getState().pending).toBe(0)
  })

  it('ignores a rejected unlink from a previous record after switching recordId', async () => {
    let failRemove!: (e: Error) => void
    const remove = vi.fn(
      () => new Promise<void>((_resolve, reject) => { failRemove = reject }),
    )
    const ops = stubOps({
      list: vi.fn(async (entity: string, opts?: { filter?: Record<string, unknown> }) => {
        if (entity === 'crm_tag') {
          if (opts?.filter?.crm_id === 'r1') return [junctions[0]]
          if (opts?.filter?.crm_id === 'r2') return [{ id: 'j2', crm_id: 'r2', tag_id: 'c2' }]
          return []
        }
        return companies
      }),
      remove,
    })
    const Widget = fieldWidget(tagsField)
    const { rerender } = render(
      <RelationOpsProvider ops={ops}>
        <Widget
          field={tagsField}
          value={null}
          onChange={vi.fn()}
          onChangeField={vi.fn()}
          entity="crm"
          recordId="r1"
        />
      </RelationOpsProvider>,
    )

    expect(await screen.findByText('Acme')).toBeInTheDocument()
    const tag = screen.getByText('Acme').closest('.MuiChip-root')!
    fireEvent.click(tag.querySelector('.MuiChip-deleteIcon')!)
    expect(screen.queryByText('Acme')).not.toBeInTheDocument()
    expect(remove).toHaveBeenCalledWith('crm_tag', 'j1')

    rerender(
      <RelationOpsProvider ops={ops}>
        <Widget
          field={tagsField}
          value={null}
          onChange={vi.fn()}
          onChangeField={vi.fn()}
          entity="crm"
          recordId="r2"
        />
      </RelationOpsProvider>,
    )
    expect(await screen.findByText('Globex')).toBeInTheDocument()

    failRemove(new Error('r1 remove failed'))
    await waitFor(() => expect(useSaveFeedbackStore.getState().pending).toBe(0))
    expect(screen.queryByText('Acme')).not.toBeInTheDocument()
    expect(screen.getByText('Globex')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('loads junction rows as tags and unlinks by deleting the junction row', async () => {
    const ops = stubOps({
      list: vi.fn(async (entity: string) =>
        entity === 'crm_tag' ? junctions : companies,
      ),
    })
    renderWidget(tagsField, ops)

    expect(await screen.findByText('Acme')).toBeInTheDocument()
    expect(await screen.findByText('Globex')).toBeInTheDocument()
    // Junction read is scoped to this record via the convention columns.
    expect(ops.list).toHaveBeenCalledWith('crm_tag', {
      filter: { crm_id: 'r1' },
      pageSize: 100,
    })

    const tag = screen.getByText('Acme').closest('.MuiChip-root')!
    fireEvent.click(tag.querySelector('.MuiChip-deleteIcon')!)
    await waitFor(() => expect(ops.remove).toHaveBeenCalledWith('crm_tag', 'j1'))
    await waitFor(() => expect(screen.queryByText('Acme')).not.toBeInTheDocument())
  })

  it('adds a link by creating a junction row from the search input', async () => {
    const ops = stubOps({
      list: vi.fn(async (entity: string) =>
        entity === 'crm_tag' ? [] : companies,
      ),
    })
    renderWidget(tagsField, ops)

    const input = screen.getByRole('combobox')
    fireEvent.click(input)
    fireEvent.change(input, { target: { value: 'glo' } })
    fireEvent.click(await screen.findByText('Globex'))

    await waitFor(() =>
      expect(ops.create).toHaveBeenCalledWith('crm_tag', { crm_id: 'r1', tag_id: 'c2' }),
    )
    // The new link renders as a tag.
    expect(await screen.findByText('Globex')).toBeInTheDocument()
  })

  it('clears the typed text once a value is picked', async () => {
    const ops = stubOps({
      list: vi.fn(async (entity: string) => (entity === 'crm_tag' ? [] : companies)),
    })
    renderWidget(tagsField, ops)

    const input = screen.getByRole('combobox') as HTMLInputElement
    fireEvent.click(input)
    fireEvent.change(input, { target: { value: 'glo' } })
    fireEvent.click(await screen.findByText('Globex'))

    await waitFor(() => expect(ops.create).toHaveBeenCalled())
    expect(input.value).toBe('')
  })

  it('create-from-search: the last option creates the tag AND its junction row', async () => {
    const create = vi.fn(async (entity: string, body: Record<string, unknown>) =>
      entity === 'tag' ? { id: 't-new', ...body } : { id: 'j-new', ...body },
    )
    const ops = stubOps({
      list: vi.fn(async (entity: string) =>
        entity === 'crm_tag' ? [] : companies,
      ),
      create,
    })
    renderWidget(tagsField, ops)

    const input = screen.getByRole('combobox')
    fireEvent.click(input)
    fireEvent.change(input, { target: { value: 'vip' } })
    fireEvent.click(await screen.findByText('Create a new Tag'))

    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }))

    // First the tag itself (labelField prefilled with the typed text), then the
    // junction row linking it to this record.
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith('tag', expect.objectContaining({ name: 'vip' })),
    )
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith('crm_tag', { crm_id: 'r1', tag_id: 't-new' }),
    )
    expect(await screen.findByText('vip')).toBeInTheDocument()
  })

  it('shows a hint before the record exists', () => {
    renderWidget(tagsField, stubOps(), { recordId: null })
    expect(screen.getByText('Available once the record has been saved.')).toBeInTheDocument()
  })

  it('edits the records held in widgetOptions.unsavedField before the first save, no junction write', async () => {
    const field: FieldDescriptor = { ...tagsField, widgetOptions: { unsavedField: 'tax_ids' } }
    const ops = stubOps({ list: vi.fn(async () => companies) })
    const { onChangeField } = renderWidget(field, ops, {
      recordId: null,
      draft: { tax_ids: [{ id: 'c1', name: 'Acme' }] },
    })
    expect(screen.queryByText('Available once the record has been saved.')).not.toBeInTheDocument()
    expect(screen.getByText('Acme')).toBeInTheDocument()

    const input = screen.getByRole('combobox')
    fireEvent.click(input)
    fireEvent.change(input, { target: { value: 'glo' } })
    fireEvent.click(await screen.findByText('Globex'))
    expect(onChangeField).toHaveBeenLastCalledWith('tax_ids', [
      { id: 'c1', name: 'Acme' },
      expect.objectContaining({ id: 'c2', name: 'Globex' }),
    ])

    fireEvent.click(screen.getByText('Acme').closest('.MuiChip-root')!.querySelector('.MuiChip-deleteIcon')!)
    expect(onChangeField).toHaveBeenLastCalledWith('tax_ids', [])
    expect(ops.create).not.toHaveBeenCalled()
    expect(ops.remove).not.toHaveBeenCalled()
  })

  describe('widgetOptions.scopeFromParent — derive the filterFields scope from the parent record (a standalone move line\'s Taxes)', () => {
    const parentScopedTagsField: FieldDescriptor = {
      name: 'taxes',
      label: 'Taxes',
      type: 'relation',
      widgetOptions: {
        scopeFromParent: {
          fkField: 'move_id',
          entity: 'account_move',
          field: 'move_type',
          targetField: 'tax_use',
          values: {
            out_invoice: 'sale',
            out_refund: 'sale',
            in_invoice: 'purchase',
            in_refund: 'purchase',
          },
        },
      },
      relation: {
        entity: 'account_tax',
        kind: 'many2many',
        via: 'account_move_line_tax',
        viaFields: { own: 'move_line_id', related: 'tax_id' },
        labelField: 'name',
        filterFields: { type_tax_use: 'tax_use' },
      },
    }
    const taxes: RelationRecord[] = [
      { id: 't1', name: 'VAT 20% (sale)', type_tax_use: 'sale' },
      { id: 't2', name: 'VAT 20% (purchase)', type_tax_use: 'purchase' },
    ]
    const opsForMoveType = (moveType: string) =>
      stubOps({
        list: vi.fn(async (entity: string) => (entity === 'account_move_line_tax' ? [] : taxes)),
        get: vi.fn(async (_entity: string, id: string) => ({ id, move_type: moveType })),
      })

    it.each([
      ['out_invoice', 'sale'],
      ['out_refund', 'sale'],
      ['in_invoice', 'purchase'],
      ['in_refund', 'purchase'],
    ])('editing a line whose parent move is %s offers only %s taxes', async (moveType, taxUse) => {
      const ops = opsForMoveType(moveType)
      renderWidget(parentScopedTagsField, ops, { draft: { move_id: 'm1' } })

      // Let the parent fetch resolve and re-render scoped before searching:
      // the debounced search captures the rel of the render that schedules it.
      await waitFor(() => expect(ops.get).toHaveBeenCalledWith('account_move', 'm1'))
      await new Promise((resolve) => setTimeout(resolve, 0))

      const input = screen.getByRole('combobox')
      fireEvent.click(input)
      fireEvent.change(input, { target: { value: 'VAT' } })

      await waitFor(() =>
        expect(ops.list).toHaveBeenCalledWith(
          'account_tax',
          expect.objectContaining({ filter: { type_tax_use: taxUse } }),
        ),
      )
      expect(ops.get).toHaveBeenCalledWith('account_move', 'm1')
    })

    it('does not fetch the parent when the draft already carries the scope (preset path)', async () => {
      const ops = opsForMoveType('out_invoice')
      renderWidget(parentScopedTagsField, ops, { draft: { move_id: 'm1', tax_use: 'sale' } })

      const input = screen.getByRole('combobox')
      fireEvent.click(input)
      fireEvent.change(input, { target: { value: 'VAT' } })

      await waitFor(() =>
        expect(ops.list).toHaveBeenCalledWith(
          'account_tax',
          expect.objectContaining({ filter: { type_tax_use: 'sale' } }),
        ),
      )
      expect(ops.get).not.toHaveBeenCalled()
    })
  })

  it('resolves every linked tag in ONE batched list call, never one get() per row (was N+1)', async () => {
    const listMock = vi.fn(async (entity: string) => (entity === 'crm_tag' ? junctions : companies))
    const ops = stubOps({ list: listMock })
    renderWidget(tagsField, ops)

    expect(await screen.findByText('Acme')).toBeInTheDocument()
    expect(await screen.findByText('Globex')).toBeInTheDocument()
    // Exactly two calls total: junctions, then the batched related lookup —
    // regardless of how many rows were linked.
    expect(listMock).toHaveBeenCalledTimes(2)
    expect(listMock).toHaveBeenCalledWith('tag', { in: { id: ['c1', 'c2'] }, pageSize: 100 })
    expect(ops.get).not.toHaveBeenCalled()
  })

  it('a dangling junction (related record deleted) keeps the id as its own placeholder', async () => {
    const danglingJunctions: RelationRecord[] = [
      { id: 'j1', crm_id: 'r1', tag_id: 'c1' },
      { id: 'j2', crm_id: 'r1', tag_id: 'missing' },
    ]
    const ops = stubOps({
      list: vi.fn(async (entity: string) => (entity === 'crm_tag' ? danglingJunctions : companies)),
    })
    renderWidget(tagsField, ops)

    expect(await screen.findByText('Acme')).toBeInTheDocument()
    expect(await screen.findByText('missing')).toBeInTheDocument()
  })

  it('hideLabel: true suppresses the caption but tags still render', async () => {
    const ops = stubOps({
      list: vi.fn(async (entity: string) => (entity === 'crm_tag' ? junctions : companies)),
    })
    renderWidget({ ...tagsField, hideLabel: true }, ops)
    expect(screen.queryByText('Tags')).not.toBeInTheDocument()
    expect(await screen.findByText('Acme')).toBeInTheDocument()
  })

  describe('click-to-navigate', () => {
    beforeEach(() => {
      pushMock.mockClear()
      moduleRegistry.register({
        name: 'tag-nav-test-fixture',
        routes: [
          {
            path: '/tag/list',
            descriptor: { entity: 'tag', viewType: 'tree', fields: [], formPath: '/tag/:id' },
          },
        ],
      })
    })

    it('clicking a tag\'s label navigates to its linked record\'s own form', async () => {
      const ops = stubOps({
        list: vi.fn(async (entity: string) => (entity === 'crm_tag' ? junctions : companies)),
      })
      renderWidget(tagsField, ops)
      fireEvent.click(await screen.findByText('Acme'))
      expect(pushMock).toHaveBeenCalledWith('/app/tag/c1')
    })

    it('clicking the unlink cross unlinks instead of navigating', async () => {
      const ops = stubOps({
        list: vi.fn(async (entity: string) => (entity === 'crm_tag' ? junctions : companies)),
      })
      renderWidget(tagsField, ops)
      const tag = (await screen.findByText('Acme')).closest('.MuiChip-root')!
      fireEvent.click(tag.querySelector('.MuiChip-deleteIcon')!)
      await waitFor(() => expect(ops.remove).toHaveBeenCalledWith('crm_tag', 'j1'))
      expect(pushMock).not.toHaveBeenCalled()
    })
  })

  describe('widgetOptions.deferred — stage instead of writing junction rows immediately', () => {
    const deferredTagsField: FieldDescriptor = {
      ...tagsField,
      widgetOptions: { deferred: true },
    }

    it('adding a tag stages it (onChange with a pending diff) instead of calling ops.create', async () => {
      const ops = stubOps({
        list: vi.fn(async (entity: string) => (entity === 'crm_tag' ? [] : companies)),
      })
      const { onChange } = renderWidget(deferredTagsField, ops)

      const input = screen.getByRole('combobox')
      fireEvent.click(input)
      fireEvent.change(input, { target: { value: 'glo' } })
      fireEvent.click(await screen.findByText('Globex'))

      expect(await screen.findByText('Globex')).toBeInTheDocument()
      expect(ops.create).not.toHaveBeenCalled()
      expect(onChange).toHaveBeenCalledWith({
        toLink: [{ id: 'c2', name: 'Globex', status: 'lead' }],
        toUnlinkJunctionIds: [],
      })
    })

    it('removing an already-persisted tag stages its junction id for removal instead of calling ops.remove', async () => {
      const ops = stubOps({
        list: vi.fn(async (entity: string) => (entity === 'crm_tag' ? junctions : companies)),
      })
      const { onChange } = renderWidget(deferredTagsField, ops)
      expect(await screen.findByText('Acme')).toBeInTheDocument()

      const tag = screen.getByText('Acme').closest('.MuiChip-root')!
      fireEvent.click(tag.querySelector('.MuiChip-deleteIcon')!)

      await waitFor(() => expect(screen.queryByText('Acme')).not.toBeInTheDocument())
      expect(ops.remove).not.toHaveBeenCalled()
      expect(onChange).toHaveBeenCalledWith({ toLink: [], toUnlinkJunctionIds: ['j1'] })
    })

    it('stays usable on a brand-new, unsaved record (recordId: null) instead of showing the "saved first" hint', async () => {
      const ops = stubOps({
        list: vi.fn(async (entity: string) => (entity === 'crm_tag' ? [] : companies)),
      })
      const { onChange } = renderWidget(deferredTagsField, ops, { recordId: null })

      expect(screen.queryByText('Available once the record has been saved.')).not.toBeInTheDocument()
      const input = screen.getByRole('combobox')
      fireEvent.click(input)
      fireEvent.change(input, { target: { value: 'glo' } })
      fireEvent.click(await screen.findByText('Globex'))

      expect(await screen.findByText('Globex')).toBeInTheDocument()
      expect(ops.create).not.toHaveBeenCalled()
      expect(onChange).toHaveBeenCalledWith({
        toLink: [{ id: 'c2', name: 'Globex', status: 'lead' }],
        toUnlinkJunctionIds: [],
      })
    })

    it('removing a just-staged (not yet persisted) tag drops it back out of the pending diff entirely', async () => {
      const ops = stubOps({
        list: vi.fn(async (entity: string) => (entity === 'crm_tag' ? [] : companies)),
      })
      const { onChange } = renderWidget(deferredTagsField, ops)

      const input = screen.getByRole('combobox')
      fireEvent.click(input)
      fireEvent.change(input, { target: { value: 'glo' } })
      fireEvent.click(await screen.findByText('Globex'))
      expect(await screen.findByText('Globex')).toBeInTheDocument()

      const tag = screen.getByText('Globex').closest('.MuiChip-root')!
      fireEvent.click(tag.querySelector('.MuiChip-deleteIcon')!)

      await waitFor(() => expect(screen.queryByText('Globex')).not.toBeInTheDocument())
      expect(ops.create).not.toHaveBeenCalled()
      expect(onChange).toHaveBeenLastCalledWith({ toLink: [], toUnlinkJunctionIds: [] })
    })

    describe('required: reports live fill state to required-relation-store', () => {
      const requiredDeferredTagsField: FieldDescriptor = { ...deferredTagsField, required: true }

      beforeEach(() => useHasLinksStore.setState({ hasLinks: {} }))

      it('reports true once the existing links resolve', async () => {
        const ops = stubOps({
          list: vi.fn(async (entity: string) => (entity === 'crm_tag' ? junctions : companies)),
        })
        renderWidget(requiredDeferredTagsField, ops)
        await waitFor(() => expect(useHasLinksStore.getState().hasLinks.tags).toBe(true))
      })

      it('reports false once the last existing link is staged for removal', async () => {
        const ops = stubOps({
          list: vi.fn(async (entity: string) => (entity === 'crm_tag' ? [junctions[0]] : companies)),
        })
        renderWidget(requiredDeferredTagsField, ops)
        const tag = (await screen.findByText('Acme')).closest('.MuiChip-root')!
        fireEvent.click(tag.querySelector('.MuiChip-deleteIcon')!)
        await waitFor(() => expect(useHasLinksStore.getState().hasLinks.tags).toBe(false))
      })

      it('reports false with no links at all, true once one is staged to link', async () => {
        const ops = stubOps({
          list: vi.fn(async (entity: string) => (entity === 'crm_tag' ? [] : companies)),
        })
        renderWidget(requiredDeferredTagsField, ops)
        await waitFor(() => expect(useHasLinksStore.getState().hasLinks.tags).toBe(false))

        const input = screen.getByRole('combobox')
        fireEvent.click(input)
        fireEvent.change(input, { target: { value: 'glo' } })
        fireEvent.click(await screen.findByText('Globex'))
        await waitFor(() => expect(useHasLinksStore.getState().hasLinks.tags).toBe(true))
      })

      it('a non-required deferred field never reports', async () => {
        const ops = stubOps({
          list: vi.fn(async (entity: string) => (entity === 'crm_tag' ? [] : companies)),
        })
        renderWidget(deferredTagsField, ops)
        await waitFor(() => expect(ops.list).toHaveBeenCalled())
        expect(useHasLinksStore.getState().hasLinks.tags).toBeUndefined()
      })
    })
  })
})

describe('relation/list (one2many)', () => {
  it('embeds the inverse records, scoped by the inverse FK', async () => {
    const ops = stubOps()
    renderWidget(listField, ops)

    await waitFor(() =>
      expect(ops.list).toHaveBeenCalledWith('crm', {
        filter: { contact_id: 'r1' },
        pageSize: 100,
      }),
    )
    expect(await screen.findByText('Acme')).toBeInTheDocument()
    expect(await screen.findByText('Globex')).toBeInTheDocument()
  })

  it('with no relation.formPath declared, clicking a row does not navigate (sale_lines/quote_lines posture)', async () => {
    const ops = stubOps()
    renderWidget(listField, ops)
    fireEvent.click(await screen.findByText('Acme'))
    expect(pushMock).not.toHaveBeenCalled()
  })

  it('with relation.formPath declared, clicking a row navigates to that record\'s own form', async () => {
    const ops = stubOps()
    const navigableField: FieldDescriptor = {
      ...listField,
      relation: { ...listField.relation!, formPath: '/crm/lines/:id' },
    }
    renderWidget(navigableField, ops)
    fireEvent.click(await screen.findByText('Acme'))
    expect(pushMock).toHaveBeenCalledWith('/app/crm/lines/c1')
  })

  it('create line: creates with the inverse FK preset and hidden, row joins the grid', async () => {
    const created = { id: 'n1', name: 'New deal', contact_id: 'r1' }
    const ops = stubOps({ create: vi.fn(async () => created) })
    renderWidget(listField, ops)

    fireEvent.click(await screen.findByRole('button', { name: 'Create a new Crm' }))
    const dialog = await screen.findByRole('dialog')
    // The context owns the link: the inverse FK is preset, never asked for.
    expect(within(dialog).queryByText('contact_id')).not.toBeInTheDocument()

    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'New deal' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }))

    await waitFor(() =>
      expect(ops.create).toHaveBeenCalledWith(
        'crm',
        expect.objectContaining({ name: 'New deal', contact_id: 'r1' }),
      ),
    )
    // The new record lands in the embedded list.
    expect(await screen.findByText('New deal')).toBeInTheDocument()
  })

  describe('double-click a row: edit it in the same wizard', () => {
    it('opens the wizard on the row, saves through update and refreshes the row', async () => {
      const update = vi.fn(async (_entity: string, id: string, body: Record<string, unknown>) => ({ ...body, id }) as RelationRecord)
      const ops = stubOps({ update })
      renderWidget(listField, ops)

      fireEvent.doubleClick(await screen.findByText('Acme'))
      const dialog = await screen.findByRole('dialog')
      expect(dialog).toHaveTextContent('Edit Crm')
      // The inverse FK stays hidden, as on creation.
      expect(within(dialog).queryByText('contact_id')).not.toBeInTheDocument()
      const name = within(dialog).getByRole('textbox')
      expect(name).toHaveValue('Acme')

      fireEvent.change(name, { target: { value: 'Acme Corp' } })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

      await waitFor(() =>
        expect(update).toHaveBeenCalledWith('crm', 'c1', expect.objectContaining({ id: 'c1', name: 'Acme Corp' })),
      )
      expect(ops.create).not.toHaveBeenCalled()
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    })

    it('edits with the parent-draft preset, without overriding the row\'s own values (a move line\'s move_type)', async () => {
      moduleRegistry.register({
        name: 'edit-preset-test-fixture',
        routes: [
          {
            path: '/__test__/edit_child/:id',
            descriptor: {
              entity: 'edit_child',
              viewType: 'form',
              fields: [
                { name: 'name', type: 'text' },
                { name: 'direction', type: 'text' },
              ],
            },
          },
        ],
      })
      const update = vi.fn(async (_entity: string, id: string, body: Record<string, unknown>) => ({ ...body, id }) as RelationRecord)
      const ops = stubOps({ update })
      const editPresetListField: FieldDescriptor = {
        name: 'child_rows',
        label: 'Child rows',
        type: 'relation',
        relation: { entity: 'edit_child', kind: 'one2many', inverseField: 'parent_id', labelField: 'name' },
        // The fetched row lacks `direction` (store:false on the real line);
        // the parent draft also carries a `name` that must NOT win.
        widgetOptions: { presetFromDraft: ['direction', 'name'] },
      }
      renderWidget(editPresetListField, ops, { draft: { direction: 'out_invoice', name: 'Parent name' } })

      fireEvent.doubleClick(await screen.findByText('Acme'))
      const dialog = await screen.findByRole('dialog')
      fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

      await waitFor(() =>
        expect(update).toHaveBeenCalledWith(
          'edit_child',
          'c1',
          expect.objectContaining({ id: 'c1', name: 'Acme', direction: 'out_invoice' }),
        ),
      )
    })

    it('tells the rest of the form the lines changed, without leaving the current page', async () => {
      const update = vi.fn(async (_entity: string, id: string, body: Record<string, unknown>) => ({ ...body, id }) as RelationRecord)
      const ops = stubOps({ update })
      renderWidget(listField, ops)
      const before = useEntityRefreshStore.getState().bumps.crm ?? 0

      fireEvent.doubleClick(await screen.findByText('Acme'))
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save' }))

      await waitFor(() => expect(useEntityRefreshStore.getState().bumps.crm).toBe(before + 1))
      // ...and the table itself refetches its rows (server-computed totals).
      await waitFor(() => expect((ops.list as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(1))
    })

    it.each([
      ['the host binds no update', {}, {}],
      ['the form is read-only', { update: vi.fn() }, { disabled: true }],
    ])('stays off when %s', async (_why, opsOverrides, props) => {
      renderWidget(listField, stubOps(opsOverrides as Partial<RelationOps>), props as Partial<WidgetProps>)
      fireEvent.doubleClick(await screen.findByText('Acme'))
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    it('stays off on a table whose rows open their own form (relation.formPath)', async () => {
      const navigableField: FieldDescriptor = {
        ...listField,
        relation: { ...listField.relation!, formPath: '/crm/lines/:id' },
      }
      renderWidget(navigableField, stubOps({ update: vi.fn() }))
      fireEvent.doubleClick(await screen.findByText('Acme'))
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
  })

  describe('edit button (keyboard and touch affordance for the double-click edit)', () => {
    it('opens the edit wizard from the row Edit button and saves through update', async () => {
      const update = vi.fn(async (_entity: string, id: string, body: Record<string, unknown>) => ({ ...body, id }) as RelationRecord)
      const ops = stubOps({ update })
      renderWidget(listField, ops)
      await screen.findByText('Acme')

      fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0])
      const dialog = await screen.findByRole('dialog')
      expect(dialog).toHaveTextContent('Edit Crm')
      const name = within(dialog).getByRole('textbox')
      expect(name).toHaveValue('Acme')

      fireEvent.change(name, { target: { value: 'Acme Corp' } })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
      await waitFor(() =>
        expect(update).toHaveBeenCalledWith('crm', 'c1', expect.objectContaining({ name: 'Acme Corp' })),
      )
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    })

    it('renders no Edit button when the host binds no update', async () => {
      renderWidget(listField, stubOps())
      await screen.findByText('Acme')
      expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
    })

    it('renders no Edit button on a read-only form', async () => {
      renderWidget(listField, stubOps({ update: vi.fn() }), { disabled: true })
      await screen.findByText('Acme')
      expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
    })
  })

  describe('nested wizard save refusal stays inside the wizard', () => {
    const stockLineField: FieldDescriptor = {
      name: 'lines',
      label: 'Lines',
      type: 'relation',
      relation: { entity: 'stock_line', kind: 'one2many', inverseField: 'move_id', labelField: 'name' },
    }
    const stockLines: RelationRecord[] = [{ id: 's1', name: 'Line 1', move_id: 'r1' }]

    beforeEach(() => {
      moduleRegistry.register({
        name: 'stock-line-wizard-fixture',
        routes: [
          {
            path: '/__test__/stock_line/:id',
            descriptor: {
              entity: 'stock_line',
              viewType: 'form',
              fields: [
                { name: 'name', type: 'text' },
                {
                  name: 'destination_location_id',
                  label: 'Destination location',
                  type: 'relation',
                  relation: { entity: 'location', kind: 'many2one', labelField: 'name' },
                },
              ],
            },
          },
        ],
      })
    })

    it('a refused save shows a dialog-local alert on the destination_location_id input, commits nothing, and returns focus on dismiss', async () => {
      const ops = stubOps({
        list: vi.fn(async (entity: string) => (entity === 'stock_line' ? stockLines : [])),
        create: vi.fn(async () => {
          throw new ApiError({
            code: 'VALIDATION_ERROR',
            message: 'Missing required field(s): destination_location_id',
            status: 400,
            fields: ['destination_location_id'],
          })
        }),
      })
      renderWidget(stockLineField, ops)
      await screen.findByText('Line 1')

      const opener = await screen.findByRole('button', { name: 'Create a new Stock line' })
      // A real click focuses the opener before the dialog traps focus, which
      // is what MUI's focus restoration returns to on close.
      opener.focus()
      fireEvent.click(opener)
      const dialog = await screen.findByRole('dialog')
      expect(within(dialog).queryByText('move_id')).not.toBeInTheDocument()
      fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'New line' } })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }))

      // The error stays in the dialog, on the actual input, with no parent commit.
      expect(await within(dialog).findByRole('alert')).toBeVisible()
      expect(screen.queryByRole('dialog')).toBeInTheDocument()
      expect(ops.create).toHaveBeenCalledTimes(1)
      const input = within(dialog).getByRole('combobox', { name: 'Destination location' })
      expect(input).toHaveAttribute('aria-invalid', 'true')
      expect(input).toHaveAccessibleDescription()
      expect(screen.getByText('Line 1')).toBeInTheDocument()
      expect(screen.queryByText('New line')).not.toBeInTheDocument()

      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(opener).toHaveFocus()
    })
  })

  it('shows a hint before the record exists', () => {
    renderWidget(listField, stubOps(), { recordId: null })
    expect(screen.getByText('Available once the record has been saved.')).toBeInTheDocument()
  })

  it('hideLabel: true suppresses the caption but the embedded grid still loads', async () => {
    const ops = stubOps()
    renderWidget({ ...listField, hideLabel: true }, ops)
    expect(screen.queryByText('CRM records')).not.toBeInTheDocument()
    expect(await screen.findByText('Acme')).toBeInTheDocument()
  })

  it('widgetOptions.reverse: the last fetched row renders first (e.g. propertymanagement.rent_receipts)', async () => {
    const ops = stubOps()
    renderWidget({ ...listField, widgetOptions: { reverse: true } }, ops)
    await screen.findByText('Acme')
    const names = [...document.querySelectorAll('.MuiDataGrid-cell[data-field="name"]')].map((el) => el.textContent)
    // Fetch order is [Acme, Globex] (the `companies` fixture); reversed puts
    // Globex — the "last" one — first.
    expect(names).toEqual(['Globex', 'Acme'])
  })

  it('without widgetOptions.reverse, rows render in fetch order (unchanged default)', async () => {
    const ops = stubOps()
    renderWidget(listField, ops)
    await screen.findByText('Acme')
    const names = [...document.querySelectorAll('.MuiDataGrid-cell[data-field="name"]')].map((el) => el.textContent)
    expect(names).toEqual(['Acme', 'Globex'])
  })

  it('widgetOptions.relatedRelationField: resolves a m2m field declared on the row entity\'s own registered descriptor and merges it in as a plain column (e.g. the Role form\'s Views table showing each view\'s rights)', async () => {
    moduleRegistry.register({
      name: 'relation-list-test-fixture',
      routes: [
        {
          path: '/__test__/crm/:id',
          descriptor: {
            entity: 'crm',
            viewType: 'form',
            fields: [
              { name: 'name', type: 'text' },
              {
                name: 'labels',
                type: 'relation',
                relation: { entity: 'tag', kind: 'many2many', via: 'crm_tag' },
              },
            ],
          },
        },
      ],
    })

    const junctions: RelationRecord[] = [
      { id: 'j1', crm_id: 'c1', tag_id: 't1' },
      { id: 'j2', crm_id: 'c1', tag_id: 't2' },
    ]
    const tags: Record<string, RelationRecord> = { t1: { id: 't1', name: 'Hot' }, t2: { id: 't2', name: 'VIP' } }
    const ops = stubOps({
      list: vi.fn(async (entity: string, opts?: { filter?: Record<string, unknown> }) => {
        if (entity === 'crm') return companies
        if (entity === 'crm_tag') return junctions.filter((j) => j.crm_id === opts?.filter?.crm_id)
        if (entity === 'tag') return Object.values(tags)
        return []
      }),
    })

    renderWidget({ ...listField, widgetOptions: { relatedRelationField: 'labels' } }, ops)

    // c1 (Acme) has two linked tags, comma-joined; c2 (Globex) has none.
    expect(await screen.findByText('Hot, VIP')).toBeInTheDocument()
    const cells = [...document.querySelectorAll('.MuiDataGrid-cell[data-field="labels"]')].map((el) => el.textContent)
    expect(cells).toEqual(['Hot, VIP', ''])
  })

  describe('widgetOptions.deletable — trailing trash-icon column (e.g. sale_line/billing_line rows)', () => {
  it('without the flag, no delete column renders', async () => {
    const ops = stubOps()
    renderWidget(listField, ops)
    await screen.findByText('Acme')
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
  })

  it('clicking the trash icon removes the row only after ops.remove resolves (never optimistic)', async () => {
    let resolveRemove: () => void = () => {}
    const removePromise = new Promise<void>((resolve) => {
      resolveRemove = resolve
    })
    const ops = stubOps({ remove: vi.fn(() => removePromise) })
    renderWidget({ ...listField, widgetOptions: { deletable: true } }, ops)
    await screen.findByText('Acme')

    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[0])
    expect(ops.remove).toHaveBeenCalledWith('crm', 'c1')

    // Still visible while the request is in flight.
    expect(screen.getByText('Acme')).toBeInTheDocument()

    resolveRemove()
    await waitFor(() => expect(screen.queryByText('Acme')).not.toBeInTheDocument())
    expect(screen.getByText('Globex')).toBeInTheDocument()
  })

  it('a rejected delete leaves the row in place and surfaces the error', async () => {
    const ops = stubOps({
      remove: vi.fn(async () => {
        throw new Error('boom')
      }),
    })
    renderWidget({ ...listField, widgetOptions: { deletable: true } }, ops)
    await screen.findByText('Acme')

    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[0])

    expect(await screen.findByText('boom')).toBeInTheDocument()
    expect(screen.getByText('Acme')).toBeInTheDocument()
  })
})

describe('widgetOptions.columns — explicit column override (e.g. propertymanagement\'s billing_lines)', () => {
  it('renders Name (labelField) then the declared columns, in order, instead of the generic row-key derivation', async () => {
    const ops = stubOps()
    renderWidget(
      { ...listField, widgetOptions: { columns: [{ key: 'status', label: 'Status' }] } },
      ops,
    )
    await screen.findByText('Acme')
    const headers = [...document.querySelectorAll('.MuiDataGrid-columnHeaderTitle')].map((el) => el.textContent)
    expect(headers).toEqual(['Name', 'Status'])
    expect(
      [...document.querySelectorAll('.MuiDataGrid-cell[data-field="status"]')].map((el) => el.textContent),
    ).toEqual(['customer', 'lead'])
  })

  it('a column with a literal `value` shows that same value on every row, ignoring the row\'s own data', async () => {
    const ops = stubOps()
    renderWidget(
      { ...listField, widgetOptions: { columns: [{ key: 'quantity', label: 'Quantity', value: 1 }] } },
      ops,
    )
    await screen.findByText('Acme')
    expect(
      [...document.querySelectorAll('.MuiDataGrid-cell[data-field="quantity"]')].map((el) => el.textContent),
    ).toEqual(['1', '1'])
  })
})

describe('widgetOptions.previewRow — synthetic leading row from sibling draft fields (e.g. propertymanagement\'s rent_price line)', () => {
  it('prepends one row built from the named draft fields, named by the record\'s own name field', async () => {
    const ops = stubOps()
    renderWidget(
      {
        ...listField,
        widgetOptions: {
          columns: [{ key: 'unit_price', label: 'Price' }],
          previewRow: { nameField: 'name', amountField: 'rent_price', amountColumns: ['unit_price'] },
        },
      },
      ops,
      { draft: { name: 'Studio 4B', rent_price: 900 } },
    )
    await screen.findByText('Acme')
    const names = [...document.querySelectorAll('.MuiDataGrid-cell[data-field="name"]')].map((el) => el.textContent)
    expect(names).toEqual(['Studio 4B', 'Acme', 'Globex'])
    const prices = [...document.querySelectorAll('.MuiDataGrid-cell[data-field="unit_price"]')].map(
      (el) => el.textContent,
    )
    expect(prices[0]).toBe('900')
  })

  it('gets no delete button, unlike the real rows beside it', async () => {
    const ops = stubOps()
    renderWidget(
      {
        ...listField,
        widgetOptions: {
          deletable: true,
          previewRow: { nameField: 'name', amountField: 'rent_price', amountColumns: [] },
        },
      },
      ops,
      { draft: { name: 'Studio 4B', rent_price: 900 } },
    )
    await screen.findByText('Acme')
    expect(screen.getByText('Studio 4B')).toBeInTheDocument()
    // Only the two real rows (Acme, Globex) get a delete button — none for the preview row.
    expect(screen.getAllByRole('button', { name: 'Delete' })).toHaveLength(2)
  })

  it('is not clickable even when relation.formPath would otherwise navigate on row click', async () => {
    pushMock.mockClear()
    const ops = stubOps()
    renderWidget(
      {
        ...listField,
        widgetOptions: { previewRow: { nameField: 'name', amountField: 'rent_price', amountColumns: [] } },
        relation: { ...listField.relation, formPath: '/crm/:id' } as FieldDescriptor['relation'],
      },
      ops,
      { draft: { name: 'Studio 4B', rent_price: 900 } },
    )
    await screen.findByText('Studio 4B')
    fireEvent.click(screen.getByText('Studio 4B'))
    expect(pushMock).not.toHaveBeenCalled()

    fireEvent.click(await screen.findByText('Acme'))
    expect(pushMock).toHaveBeenCalledWith('/app/crm/c1')
  })
})

describe('widgetOptions.multiCreate — bulk-add checkbox wizard (e.g. the Role form\'s Views table)', () => {
    const permissionRowForm: ViewDescriptor = {
      entity: 'permission_row',
      viewType: 'form',
      fields: [
        { name: 'owner_id', type: 'relation', relation: { entity: 'owner', kind: 'many2one' } },
        { name: 'view', type: 'relation', relation: { entity: 'catalog', kind: 'many2one', labelField: 'name' } },
      ],
    }
    const multiCreateField: FieldDescriptor = {
      name: 'view_permissions',
      label: 'Views',
      type: 'relation',
      relation: { entity: 'permission_row', kind: 'one2many', inverseField: 'owner_id', labelField: 'view' },
      widgetOptions: { multiCreate: { field: 'view', groupByModule: true } },
    }
    const catalogRows: RelationRecord[] = [
      { id: 'view_a', name: 'Alpha view' },
      { id: 'view_b', name: 'Beta view' },
    ]

    beforeEach(() => {
      moduleRegistry.register({
        name: 'permission-row-fixture',
        routes: [{ path: '/__test__/permission-row/:id', descriptor: permissionRowForm }],
      })
      moduleRegistry.register(
        {
          name: 'app-a-fixture',
          routes: [{ path: '/__test__/app-a/list', descriptor: { entity: 'view_a', viewType: 'tree', fields: [] } }],
        },
        { appMode: true, displayName: 'App A' },
      )
      moduleRegistry.register(
        {
          name: 'app-b-fixture',
          routes: [{ path: '/__test__/app-b/list', descriptor: { entity: 'view_b', viewType: 'tree', fields: [] } }],
        },
        { appMode: true, displayName: 'App B' },
      )
    })

    function opsFor(existingRows: RelationRecord[] = []) {
      const created: Record<string, unknown>[] = []
      const ops: RelationOps = {
        list: vi.fn(async (entity: string) => {
          if (entity === 'permission_row') return existingRows
          if (entity === 'catalog') return catalogRows
          return []
        }),
        get: vi.fn(async (_entity, id) => ({ id })),
        create: vi.fn(async (_entity, body) => {
          created.push(body as Record<string, unknown>)
          return { id: `pr${created.length}`, ...(body as object) }
        }),
        remove: vi.fn(async () => {}),
      }
      return { ops, created }
    }

    it('shows "Add <label>" instead of "Create a new <entity>", opening the bulk picker over the target catalog', async () => {
      const { ops } = opsFor()
      renderWidget(multiCreateField, ops)
      expect(screen.queryByRole('button', { name: /Create a new/i })).not.toBeInTheDocument()

      fireEvent.click(await screen.findByRole('button', { name: 'Add Views' }))
      expect(await screen.findByText('Alpha view')).toBeInTheDocument()
      expect(screen.getByText('Beta view')).toBeInTheDocument()
    })

    it('typing filters the picker client-side', async () => {
      const { ops } = opsFor()
      renderWidget(multiCreateField, ops)
      fireEvent.click(await screen.findByRole('button', { name: 'Add Views' }))
      await screen.findByText('Alpha view')

      fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'beta' } })
      expect(screen.queryByText('Alpha view')).not.toBeInTheDocument()
      expect(screen.getByText('Beta view')).toBeInTheDocument()
    })

    it('excludes views this owner already has a row for — no adding the same one twice', async () => {
      const { ops } = opsFor([{ id: 'pr1', owner_id: 'r1', view: 'view_a' }])
      renderWidget(multiCreateField, ops)
      await waitFor(() => expect(ops.list).toHaveBeenCalledWith('permission_row', expect.anything()))

      fireEvent.click(screen.getByRole('button', { name: 'Add Views' }))
      await screen.findByText('Beta view')
      expect(screen.queryByText('Alpha view')).not.toBeInTheDocument()
    })

    it('groupByModule offers an App filter — picking one narrows the picker to that app\'s own views', async () => {
      const { ops } = opsFor()
      renderWidget(multiCreateField, ops)
      fireEvent.click(await screen.findByRole('button', { name: 'Add Views' }))
      await screen.findByText('Alpha view')
      expect(screen.getByText('Beta view')).toBeInTheDocument()

      fireEvent.mouseDown(screen.getByLabelText('App'))
      fireEvent.click(await screen.findByRole('option', { name: 'App A' }))

      expect(await screen.findByText('Alpha view')).toBeInTheDocument()
      expect(screen.queryByText('Beta view')).not.toBeInTheDocument()
    })

    it('checking rows then Add creates one row per selection, each preset with the inverse FK', async () => {
      const { ops, created } = opsFor()
      renderWidget(multiCreateField, ops)
      fireEvent.click(await screen.findByRole('button', { name: 'Add Views' }))
      await screen.findByText('Alpha view')

      // Clicking a DataGrid row toggles its checkbox (checkboxSelection is on,
      // disableRowSelectionOnClick is NOT set) — avoids poking MUI's own
      // internal checkbox DOM structure directly.
      fireEvent.click(screen.getByText('Alpha view'))
      fireEvent.click(screen.getByText('Beta view'))

      fireEvent.click(await screen.findByRole('button', { name: 'Add (2)' }))

      await waitFor(() => expect(created).toHaveLength(2))
      expect(created).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ owner_id: 'r1', view: 'view_a' }),
          expect.objectContaining({ owner_id: 'r1', view: 'view_b' }),
        ]),
      )
    })

    it('keeps a checked row selected when the App filter narrows to another app', async () => {
      const { ops, created } = opsFor()
      renderWidget(multiCreateField, ops)
      fireEvent.click(await screen.findByRole('button', { name: 'Add Views' }))
      await screen.findByText('Alpha view')

      fireEvent.click(screen.getByText('Alpha view'))
      expect(screen.getByRole('button', { name: 'Add (1)' })).toBeInTheDocument()

      fireEvent.mouseDown(screen.getByLabelText('App'))
      fireEvent.click(await screen.findByRole('option', { name: 'App B' }))
      await screen.findByText('Beta view')
      expect(screen.queryByText('Alpha view')).not.toBeInTheDocument()
      // The hidden selection survives the filter navigation.
      expect(screen.getByRole('button', { name: 'Add (1)' })).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: 'Add (1)' }))
      await waitFor(() => expect(created).toEqual([expect.objectContaining({ owner_id: 'r1', view: 'view_a' })]))
    })

    it('select-all then narrowing keeps every selection and creates each one', async () => {
      const { ops, created } = opsFor()
      renderWidget(multiCreateField, ops)
      fireEvent.click(await screen.findByRole('button', { name: 'Add Views' }))
      await screen.findByText('Alpha view')

      // The header checkbox is the first one in the grid.
      fireEvent.click(screen.getAllByRole('checkbox')[0])
      expect(screen.getByRole('button', { name: 'Add (2)' })).toBeInTheDocument()

      fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'beta' } })
      expect(screen.queryByText('Alpha view')).not.toBeInTheDocument()
      // The header selection was over the full picker, not just the filtered rows.
      expect(screen.getByRole('button', { name: 'Add (2)' })).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: 'Add (2)' }))
      await waitFor(() => expect(created).toHaveLength(2))
      expect(created).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ owner_id: 'r1', view: 'view_a' }),
          expect.objectContaining({ owner_id: 'r1', view: 'view_b' }),
        ]),
      )
    })

    it('wraps the Search and App filter so a narrow wizard stacks them instead of overflowing', async () => {
      const { ops } = opsFor()
      renderWidget(multiCreateField, ops)
      fireEvent.click(await screen.findByRole('button', { name: 'Add Views' }))
      await screen.findByText('Alpha view')
      const search = screen.getByLabelText('Search')
      const filterRow = search.closest('.MuiStack-root') as HTMLElement
      expect(getComputedStyle(filterRow).flexWrap).toBe('wrap')
    })

    it('shows no enabled write control on a disabled (read-only) host', async () => {
      const { ops } = opsFor()
      renderWidget(multiCreateField, ops, { disabled: true })
      const add = await screen.findByRole('button', { name: 'Add Views' })
      expect(add).toBeDisabled()
      fireEvent.click(add)
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

      renderWidget({ ...listField, widgetOptions: { deletable: true } }, stubOps(), { disabled: true })
      await screen.findByText('Acme')
      expect(screen.getAllByRole('button', { name: 'Delete' }).every((b) => (b as HTMLButtonElement).disabled)).toBe(true)
      expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
    })
  })
})

describe('create-from-search: primary color', () => {
  // The dropdown create rows are <Typography color="primary">: MUI bakes the
  // resolved color into a dynamic css-hash class (no static "colorPrimary"
  // utility class for Typography in this MUI version), so comparing against a
  // same-render reference Typography's computed color is the reliable check —
  // it resolves under whatever theme is active (this suite has no
  // AppThemeProvider; the app's real ThemeProvider carries the same prop
  // through to the same resolution).
  function primaryReferenceColor() {
    const { container, unmount } = render(
      <Typography component="span" color="primary">
        ref
      </Typography>,
    )
    const color = getComputedStyle(container.querySelector('span')!).color
    unmount()
    return color
  }

  it('the m2o dropdown create row matches the primary text color', async () => {
    const reference = primaryReferenceColor()
    const ops = stubOps()
    renderWidget(searchField, ops)
    const input = screen.getByRole('combobox')
    fireEvent.click(input)
    fireEvent.change(input, { target: { value: 'ac' } })
    const createOption = await screen.findByText('Create a new Contact')
    expect(getComputedStyle(createOption).color).toBe(reference)
  })

  it('the m2m dropdown create row matches the primary text color', async () => {
    const reference = primaryReferenceColor()
    const ops = stubOps({
      list: vi.fn(async (entity: string) =>
        entity === 'crm_tag' ? [] : companies,
      ),
    })
    renderWidget(tagsField, ops)
    const input = screen.getByRole('combobox')
    fireEvent.click(input)
    fireEvent.change(input, { target: { value: 'ac' } })
    const createOption = await screen.findByText('Create a new Tag')
    expect(getComputedStyle(createOption).color).toBe(reference)
  })

  it('the o2m "Create a new" button carries MUI\'s primary-color class', async () => {
    // Button resolves color through CSS custom properties (--variant-textColor)
    // that jsdom's computed-style engine doesn't fully thread through — the
    // reliable check here is Button's own static "CSS API" class, which MUI
    // documents as stable: MuiButton-colorPrimary is present iff color="primary".
    renderWidget(listField, stubOps())
    const button = await screen.findByRole('button', { name: 'Create a new Crm' })
    expect(button.className).toContain('MuiButton-colorPrimary')
  })
})

const totalsField: FieldDescriptor = {
  name: 'sale_totals',
  label: 'Totals',
  type: 'totals',
  hideLabel: true,
  store: false,
  relation: { entity: 'sale_line', kind: 'one2many', inverseField: 'invoice_id' },
}

describe('totals/recap', () => {
  it('sums each line\'s own already-computed total into one aggregate tax row', async () => {
    const lines: RelationRecord[] = [
      // total is server-computed (handler.go's computeLineTotal) — the
      // widget only ever sums it, never re-derives tax itself.
      { id: 'l1', quantity: 2, unit_price: 50, total: 120 }, // 100 HT, 20 tax
      { id: 'l2', quantity: 3, unit_price: 10, total: 33 }, // 30 HT, 3 tax
      { id: 'l3', quantity: 1, unit_price: 100, total: 120 }, // 100 HT, 20 tax
    ]
    const ops = stubOps({ list: vi.fn(async () => lines) })
    renderWidget(totalsField, ops, { recordId: 'inv1' })

    await waitFor(() => expect(ops.list).toHaveBeenCalledWith('sale_line', expect.objectContaining({ filter: { invoice_id: 'inv1' } })))

    // subtotal = 100 + 30 + 100 = 230; tax = (120-100) + (33-30) + (120-100) = 43; total = 273
    expect(await screen.findByText('230.00')).toBeInTheDocument()
    expect(screen.getByText('Tax:', { exact: false })).toBeInTheDocument()
    expect(screen.getByText('43.00')).toBeInTheDocument()
    expect(screen.getByText('273.00')).toBeInTheDocument()
  })

  it('recomputes when the lines table announces a created or edited line', async () => {
    const ops = stubOps({ list: vi.fn(async () => [{ id: 'l1', quantity: 1, unit_price: 100, total: 120 }]) })
    renderWidget(totalsField, ops, { recordId: 'inv1' })
    expect(await screen.findByText('100.00')).toBeInTheDocument()
    ;(ops.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'l1', quantity: 3, unit_price: 100, total: 360 },
    ])
    useEntityRefreshStore.getState().bump('sale_line')
    expect(await screen.findByText('300.00')).toBeInTheDocument()
  })

  it('reads each line\'s own subtotal when present (tax-included pricing: below quantity × unit_price)', async () => {
    const lines: RelationRecord[] = [
      { id: 'l1', quantity: 1, unit_price: 120, subtotal: 100, total: 120 }, // 120 including 20% tax
    ]
    const ops = stubOps({ list: vi.fn(async () => lines) })
    renderWidget(totalsField, ops, { recordId: 'q1' })

    expect(await screen.findByText('100.00')).toBeInTheDocument()
    expect(screen.getByText('20.00')).toBeInTheDocument()
    expect(screen.getByText('120.00')).toBeInTheDocument()
  })

  it('renders nothing for an unsaved record (no id to scope lines to)', () => {
    renderWidget(totalsField, stubOps(), { recordId: null })
    expect(screen.queryByText('Untaxed Amount:', { exact: false })).not.toBeInTheDocument()
  })

  it('treats a missing quantity column as 1, not 0 (e.g. propertymanagement billing lines, priced flat with no quantity concept)', async () => {
    const lines: RelationRecord[] = [
      { id: 'l1', unit_price: 800, total: 800 }, // rent — no `quantity` key at all
      { id: 'l2', unit_price: 50, total: 60 }, // condo fees, 20% tax
    ]
    const ops = stubOps({ list: vi.fn(async () => lines) })
    renderWidget(totalsField, ops, { recordId: 'p1' })

    // subtotal = 800 + 50 = 850 (NOT 0 — a real 0 × price bug would render 0.00)
    expect(await screen.findByText('850.00')).toBeInTheDocument()
    expect(screen.getByText('10.00')).toBeInTheDocument()
    expect(screen.getByText('860.00')).toBeInTheDocument()
  })

  it('still respects a REAL quantity of 0 on entities that do have the column (never silently upgraded to 1)', async () => {
    const lines: RelationRecord[] = [{ id: 'l1', quantity: 0, unit_price: 100 }]
    const ops = stubOps({ list: vi.fn(async () => lines) })
    renderWidget(totalsField, ops, { recordId: 'inv1' })

    // Untaxed amount, the 20% tax line, and the grand total all read 0.00 —
    // a wrongly-upgraded-to-1 quantity would instead show 100.00/20.00/120.00.
    await waitFor(() => expect(screen.getAllByText('0.00')).toHaveLength(3))
  })

  it('suffixes every figure with the active company\'s currency, same as any number/monetary field', async () => {
    useCompanyStore.getState().setCurrency('USD')
    try {
      const lines: RelationRecord[] = [{ id: 'l1', quantity: 1, unit_price: 100, total: 120 }]
      const ops = stubOps({ list: vi.fn(async () => lines) })
      renderWidget(totalsField, ops, { recordId: 'inv1' })

      expect(await screen.findByText('100.00 USD')).toBeInTheDocument()
      expect(screen.getByText('20.00 USD')).toBeInTheDocument()
      expect(screen.getByText('120.00 USD')).toBeInTheDocument()
    } finally {
      useCompanyStore.getState().setCurrency('')
    }
  })

  it("rounds the exact sums to the currency's digits and keeps the exact value in the hover", async () => {
    useCompanyStore.getState().setCurrency('JPY', 0)
    try {
      const lines: RelationRecord[] = [
        { id: 'l1', subtotal: 10.4, total: 12.48 },
        { id: 'l2', subtotal: 10.4, total: 12.48 },
      ]
      renderWidget(totalsField, stubOps({ list: vi.fn(async () => lines) }), { recordId: 'inv1' })
      // 20.8 → 21, not 10 + 10: the total is the rounding of the exact sum.
      const subtotal = await screen.findByText('21 JPY')
      expect(subtotal).toHaveAttribute('title', '20.8')
      expect(screen.getByText('25 JPY')).toHaveAttribute('title', '24.96')
    } finally {
      useCompanyStore.getState().setCurrency('')
    }
  })

  it('reads the tax detail rank by rank when the Tax row is hovered', async () => {
    const read = vi.fn(async () => ({
      taxes: [
        { name: 'Parcel', rank: 0, kind: 'fixed', rate: 0, amount: 0.5, lines: 2, base: 20, tax: 1 },
        { name: 'VAT', rank: 1, kind: 'percentage', rate: 0.2, amount: 0, lines: 2, base: 21, tax: 4.2 },
      ],
    }))
    const lines: RelationRecord[] = [{ id: 'l1', subtotal: 20, total: 25.2 }]
    const field: FieldDescriptor = { ...totalsField, widgetOptions: { taxDetail: true } }
    const Widget = fieldWidget(field)
    render(
      <RelationOpsProvider ops={stubOps({ list: vi.fn(async () => lines), read })}>
        <Widget field={field} value={null} onChange={vi.fn()} entity="invoice" recordId="inv1" />
      </RelationOpsProvider>,
    )
    fireEvent.mouseOver(await screen.findByText('5.20'))
    expect(await screen.findByText(/Rank 0 · Parcel: 2 × 0.5 = 1/)).toBeInTheDocument()
    expect(screen.getByText(/Rank 1 · VAT: 21 × 20 % = 4.2/)).toBeInTheDocument()
    expect(read).toHaveBeenCalledWith('invoice', 'inv1', 'taxes')
  })
})

describe('relation/list by zone (inside)', () => {
  it('lists rows inside the record zone for an inside relation', async () => {
    const list = vi.fn<(entity: string, options?: unknown) => Promise<RelationRecord[]>>(async () => [])
    const field: FieldDescriptor = {
      name: 'zone_contacts',
      type: 'relation',
      readOnly: true,
      relation: { entity: 'contact', kind: 'one2many', inside: { field: 'geo_location', zone: 'service_zone' }, labelField: 'name' },
    }
    const Widget = fieldWidget(field)
    render(
      <RelationOpsProvider ops={stubOps({ list })}>
        <Widget field={field} value={null} onChange={vi.fn()} entity="company" recordId="co1" />
      </RelationOpsProvider>,
    )
    await waitFor(() => expect(list).toHaveBeenCalled())
    expect(list.mock.calls[0][1]).toMatchObject({ inside: { geo_location: 'company:co1:service_zone' } })
    expect(screen.queryByRole('button', { name: /create a new/i })).toBeNull()
  })
})

describe('relation/list server paging', () => {
  const field: FieldDescriptor = {
    name: 'receipts',
    type: 'relation',
    relation: { entity: 'receipt', kind: 'one2many', inverseField: 'property_id', labelField: 'name' },
  }
  const rowsOf = (from: number, n: number): RelationRecord[] =>
    Array.from({ length: n }, (_, i) => ({ id: `r${from + i}`, name: `Receipt ${from + i}` }))

  function renderPaged(listPage: RelationOps['listPage'], f: FieldDescriptor = field) {
    const Widget = fieldWidget(f)
    render(
      <RelationOpsProvider ops={stubOps({ listPage })}>
        <Widget field={f} value={null} onChange={vi.fn()} entity="property" recordId="p1" />
      </RelationOpsProvider>,
    )
  }

  it('loads one short sorted page, then the next one on demand', async () => {
    const listPage = vi.fn(async (_e: string, o?: { page?: number }) => ({
      records: rowsOf(((o?.page ?? 1) - 1) * 10, 10),
      total: 35,
    }))
    renderPaged(listPage)
    expect(await screen.findByText('Receipt 0')).toBeInTheDocument()
    expect(listPage).toHaveBeenCalledWith('receipt', {
      filter: { property_id: 'p1' },
      page: 1,
      pageSize: 10,
      order: 'created_at',
    })
    expect(screen.getByText(/1–10 of 35/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /next page/i }))
    expect(await screen.findByText('Receipt 10')).toBeInTheDocument()
    expect(listPage).toHaveBeenLastCalledWith('receipt', expect.objectContaining({ page: 2, pageSize: 10 }))
  })

  it('sorts newest first on the server under widgetOptions.reverse, without flipping the page', async () => {
    const listPage = vi.fn(async () => ({ records: rowsOf(0, 2), total: 2 }))
    renderPaged(listPage, { ...field, widgetOptions: { reverse: true } })
    expect(await screen.findByText('Receipt 0')).toBeInTheDocument()
    expect(listPage).toHaveBeenCalledWith('receipt', expect.objectContaining({ order: '-created_at' }))
    const names = screen.getAllByText(/^Receipt \d$/).map((el) => el.textContent)
    expect(names).toEqual(['Receipt 0', 'Receipt 1'])
    // Fits the smallest page: no pagination footer.
    expect(screen.queryByRole('button', { name: /next page/i })).toBeNull()
  })

  it('shows a table skeleton during the initial fetch and renders the grid once resolved empty', async () => {
    let finish!: (v: { records: RelationRecord[]; total: number }) => void
    const listPage = vi.fn(() => new Promise<{ records: RelationRecord[]; total: number }>((r) => (finish = r)))
    renderPaged(listPage)
    const status = await screen.findByRole('status', { name: 'Loading' })
    expect(status).toHaveAttribute('aria-busy', 'true')
    expect(status.querySelectorAll('.MuiSkeleton-root').length).toBeGreaterThan(0)
    expect(screen.queryByRole('grid')).toBeNull()
    finish({ records: [], total: 0 })
    await waitFor(() => expect(screen.queryByRole('status', { name: 'Loading' })).toBeNull())
    expect(screen.getByRole('grid')).toBeInTheDocument()
  })

  it('falls back to an unsorted page when the entity refuses the sort', async () => {
    const listPage = vi.fn(async (_e: string, o?: { order?: string }) => {
      if (o?.order) throw new Error('unknown order column: created_at')
      return { records: rowsOf(0, 1), total: 1 }
    })
    renderPaged(listPage)
    expect(await screen.findByText('Receipt 0')).toBeInTheDocument()
    expect(listPage).toHaveBeenLastCalledWith('receipt', { filter: { property_id: 'p1' }, page: 1, pageSize: 10 })
  })
})

describe('embedded grid density (useGridMetrics)', () => {
  // The viewport stub only evaluates width queries, so `(pointer: coarse)`
  // would always read as matching. Override that one query only, restore after.
  function setPointerCoarse(coarse: boolean): () => void {
    const previous = window.matchMedia
    window.matchMedia = ((query: string) => {
      if (query.includes('(pointer: coarse)')) {
        return {
          get matches() { return coarse },
          media: query,
          onchange: null,
          addListener: () => {},
          removeListener: () => {},
          addEventListener: () => {},
          removeEventListener: () => {},
          dispatchEvent: () => false,
        } as MediaQueryList
      }
      return previous(query)
    }) as typeof window.matchMedia
    return () => { window.matchMedia = previous }
  }

  it('renders 40px rows and a 36px header on a fine pointer at 1280px', async () => {
    setViewportWidth(1280)
    const restore = setPointerCoarse(false)
    try {
      renderWidget(listField, stubOps())
      await screen.findByText('Acme')
      const row = document.querySelector<HTMLElement>('.MuiDataGrid-row')!
      expect(row.style.minHeight).toBe('40px')
      const gridRoot = document.querySelector<HTMLElement>('.MuiDataGrid-root')!
      expect(gridRoot.style.getPropertyValue('--DataGrid-headerHeight').trim()).toBe('36px')
    } finally { restore() }
  })

  it('renders 48px rows and a 44px header on a coarse pointer at 1280px', async () => {
    setViewportWidth(1280)
    const restore = setPointerCoarse(true)
    try {
      renderWidget(listField, stubOps())
      await screen.findByText('Acme')
      const row = document.querySelector<HTMLElement>('.MuiDataGrid-row')!
      expect(row.style.minHeight).toBe('48px')
      const gridRoot = document.querySelector<HTMLElement>('.MuiDataGrid-root')!
      expect(gridRoot.style.getPropertyValue('--DataGrid-headerHeight').trim()).toBe('44px')
    } finally { restore() }
  })
})
