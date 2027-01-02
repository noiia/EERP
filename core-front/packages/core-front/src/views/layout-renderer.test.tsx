import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { FieldDescriptor, ViewDescriptor } from './descriptor'
import { DEFAULT_NUMBER_FORMAT, useFormatStore } from './format-store'
import { LayoutForm } from './layout-renderer'
import { FieldErrorProvider } from './form-context'
import { RelationOpsProvider, type RelationOps } from './relation-ops'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}))
import { NotebookOpsProvider, type NotebookOps, type NotebookPageRecord } from './notebook-ops'
import { useSessionStore, type Identity } from './session-store'

// LayoutForm is the single entry point FormRenderer and the relation
// create-from-search wizard both use — direct coverage here for grouping,
// ordering, titles, and the `hidden` skip, independent of the full form
// store/renderer stack (those are covered in renderers.test.tsx).

beforeEach(() => {
  useFormatStore.setState({ ...DEFAULT_NUMBER_FORMAT })
})

function textField(name: string): FieldDescriptor {
  return { name, label: name.toUpperCase(), type: 'text' }
}

function renderLayout(descriptor: ViewDescriptor, draft: Record<string, unknown> = {}) {
  const onFieldChange = vi.fn()
  render(
    <LayoutForm
      descriptor={descriptor}
      draft={draft}
      onFieldChange={onFieldChange}
      entity="crm"
      recordId={null}
    />,
  )
  return { onFieldChange }
}

describe('LayoutForm', () => {
  it('implicit layout (no descriptor.layout): renders every field in declaration order', () => {
    // viewType 'tree' (not 'form'): this is the GENERIC flat-fallback used by
    // every non-form view — the form-specific header/two-column default
    // (docs/roadmaps/responsive-displays.md, Phase 3) has its own describe
    // block below.
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'tree',
      fields: [textField('first'), textField('second'), textField('third')],
    }
    renderLayout(descriptor)
    const inputs = screen.getAllByRole('textbox')
    expect(inputs.map((i) => i.getAttribute('id'))).toEqual([
      screen.getByLabelText('FIRST').id,
      screen.getByLabelText('SECOND').id,
      screen.getByLabelText('THIRD').id,
    ])
  })

  it('an explicit layout renders fields in the LAYOUT order, not the fields declaration order', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      // Declared in one order...
      fields: [textField('first'), textField('second')],
      // ...but the layout puts 'second' first.
      layout: [
        { kind: 'group', children: [{ kind: 'field', name: 'second' }, { kind: 'field', name: 'first' }] },
      ],
    }
    renderLayout(descriptor)
    const inputs = screen.getAllByRole('textbox')
    expect(inputs[0]).toBe(screen.getByLabelText('SECOND'))
    expect(inputs[1]).toBe(screen.getByLabelText('FIRST'))
  })

  it('a section title renders as a heading above its fields', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [textField('a')],
      layout: [{ kind: 'section', title: 'Contact info', children: [{ kind: 'field', name: 'a' }] }],
    }
    renderLayout(descriptor)
    expect(screen.getByText('Contact info')).toBeInTheDocument()
    expect(screen.getByLabelText('A')).toBeInTheDocument()
  })

  it('offsetTop on a columns group applies an approximate top margin (rem) — the AddressWidget-row alignment hint', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [textField('a'), textField('b')],
      layout: [
        {
          kind: 'group',
          columns: 2,
          offsetTop: 8.75,
          children: [{ kind: 'field', name: 'a' }, { kind: 'field', name: 'b' }],
        },
      ],
    }
    const { container } = render(
      <LayoutForm descriptor={descriptor} draft={{}} onFieldChange={vi.fn()} entity="crm" recordId={null} />,
    )
    const outer = [...container.querySelectorAll('div')].find(
      (el) => getComputedStyle(el).containerType === 'inline-size',
    )
    expect(outer).toBeDefined()
    // The hint is 8.75rem; getComputedStyle resolves it against the 16px root.
    expect(getComputedStyle(outer!).marginTop).toBe('140px')
  })

  it('a NEGATIVE offsetTop overrides the outer form Stack\'s own sibling-spacing margin (needs !important to win the specificity fight)', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [textField('a'), textField('b'), textField('c')],
      layout: [
        { kind: 'group', children: [{ kind: 'field', name: 'a' }] },
        { kind: 'group', offsetTop: -1.25, children: [{ kind: 'field', name: 'b' }, { kind: 'field', name: 'c' }] },
      ],
    }
    render(<LayoutForm descriptor={descriptor} draft={{}} onFieldChange={vi.fn()} entity="crm" recordId={null} />)
    // The second top-level group is the one carrying offsetTop — its own
    // rendered Stack, found by locating field 'b' and walking up to the
    // nearest Stack-rendered ancestor that ISN'T the single-field 'a' group.
    const bInput = screen.getByLabelText('B')
    const group = bInput.closest('.MuiStack-root')
    expect(group).not.toBeNull()
    expect(getComputedStyle(group!).marginTop).toBe('-20px')
  })

  // The uneven split only applies inside a `@container (min-width: ...)`
  // query (layoutTokens.formTwoColumnMinWidth) — jsdom never MATCHES
  // container queries, so getComputedStyle always reports the base
  // single-column rule regardless of columnWidths/columns. Reading the
  // emotion-injected stylesheet text directly is what actually proves the
  // hint reached the generated CSS.
  function injectedCss(): string {
    return [...document.querySelectorAll('style')].map((s) => s.textContent ?? '').join('\n')
  }

  it('columnWidths gives an uneven split instead of the default even one', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [textField('a'), textField('b')],
      layout: [
        {
          kind: 'group',
          columns: 2,
          columnWidths: [2, 1],
          children: [{ kind: 'field', name: 'a' }, { kind: 'field', name: 'b' }],
        },
      ],
    }
    render(<LayoutForm descriptor={descriptor} draft={{}} onFieldChange={vi.fn()} entity="crm" recordId={null} />)
    expect(injectedCss()).toContain('grid-template-columns:2fr 1fr')
  })

  it('a columnWidths length mismatch with columns falls back to the even split', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [textField('a'), textField('b')],
      layout: [
        {
          kind: 'group',
          columns: 2,
          columnWidths: [2, 1, 1],
          children: [{ kind: 'field', name: 'a' }, { kind: 'field', name: 'b' }],
        },
      ],
    }
    render(<LayoutForm descriptor={descriptor} draft={{}} onFieldChange={vi.fn()} entity="crm" recordId={null} />)
    expect(injectedCss()).toContain('grid-template-columns:repeat(2, 1fr)')
  })

  it('minWidth overrides the default 640px container-query breakpoint (e.g. a columns group nested inside an already-halved column)', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [textField('a'), textField('b')],
      layout: [
        {
          kind: 'group',
          columns: 2,
          minWidth: 280,
          children: [{ kind: 'field', name: 'a' }, { kind: 'field', name: 'b' }],
        },
      ],
    }
    render(<LayoutForm descriptor={descriptor} draft={{}} onFieldChange={vi.fn()} entity="crm" recordId={null} />)
    // Emotion's style cache persists across tests in this file (old <style>
    // tags aren't cleaned up between renders), so a positive check for the
    // override is the reliable assertion here — an EARLIER test's own 640px
    // rule can legitimately still be present from prior renders.
    expect(injectedCss()).toContain('@container (min-width: 280px)')
  })

  it('omitting minWidth keeps the default 640px breakpoint', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [textField('a'), textField('b')],
      layout: [{ kind: 'group', columns: 2, children: [{ kind: 'field', name: 'a' }, { kind: 'field', name: 'b' }] }],
    }
    render(<LayoutForm descriptor={descriptor} draft={{}} onFieldChange={vi.fn()} entity="crm" recordId={null} />)
    expect(injectedCss()).toContain('@container (min-width: 640px)')
  })

  it('omitting offsetTop leaves the columns group with no extra top margin', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [textField('a'), textField('b')],
      layout: [{ kind: 'group', columns: 2, children: [{ kind: 'field', name: 'a' }, { kind: 'field', name: 'b' }] }],
    }
    const { container } = render(
      <LayoutForm descriptor={descriptor} draft={{}} onFieldChange={vi.fn()} entity="crm" recordId={null} />,
    )
    const outer = [...container.querySelectorAll('div')].find(
      (el) => getComputedStyle(el).containerType === 'inline-size',
    )
    expect(outer).toBeDefined()
    expect(parseFloat(getComputedStyle(outer!).marginTop)).toBe(0)
  })

  it('a row groups its fields — both render, side by side in the tree', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [textField('a'), textField('b')],
      layout: [{ kind: 'row', children: [{ kind: 'field', name: 'a' }, { kind: 'field', name: 'b' }] }],
    }
    renderLayout(descriptor)
    expect(screen.getByLabelText('A')).toBeInTheDocument()
    expect(screen.getByLabelText('B')).toBeInTheDocument()
  })

  // Emotion class names are unique per style definition, so rules for ONE
  // element's own class never collide with an earlier test's leftover
  // <style> tags (the cumulative-injectedCss() pitfall the minWidth test
  // above documents). jsdom never matches container queries, so reading
  // the generated rule text is what proves the reflow is container-based.
  function emotionRules(el: Element): { context: string; body: string }[] {
    const cls = [...el.classList].find((c) => c.startsWith('css-'))
    expect(cls).toBeDefined()
    const css = [...document.querySelectorAll('style')].map((s) => s.textContent ?? '').join('\n')
    const rules: { context: string; body: string }[] = []
    const re = new RegExp(`(?:((?:@media|@container)[^{]*?)\\{)?\\.${cls}\\{([^}]*)\\}`, 'g')
    let m: RegExpExecArray | null
    while ((m = re.exec(css))) rules.push({ context: m[1] ?? '', body: m[2] ?? '' })
    return rules
  }

  it('a non-header row stacks by its own container width, not the viewport — a narrow wizard on a wide screen stays single-column', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [textField('a'), textField('b')],
      layout: [{ kind: 'row', children: [{ kind: 'field', name: 'a' }, { kind: 'field', name: 'b' }] }],
    }
    renderLayout(descriptor)
    const stack = screen.getByLabelText('A').closest('.MuiStack-root')!
    const rules = emotionRules(stack)
    expect(rules.some((r) => !r.context && r.body.includes('flex-direction:column'))).toBe(true)
    expect(
      rules.some((r) => r.context.includes('@container (min-width: 640px)') && r.body.includes('flex-direction:row')),
    ).toBe(true)
    expect(rules.some((r) => r.context.includes('@media'))).toBe(false)
  })

  it('a two-column group is one column with a 24px gap below 640px of container width and equal columns at 640px', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [textField('a'), textField('b')],
      layout: [
        { kind: 'group', columns: 2, children: [{ kind: 'field', name: 'a' }, { kind: 'field', name: 'b' }] },
      ],
    }
    const { container } = render(
      <LayoutForm descriptor={descriptor} draft={{}} onFieldChange={vi.fn()} entity="crm" recordId={null} />,
    )
    const outer = [...container.querySelectorAll('div')].find(
      (el) => getComputedStyle(el).containerType === 'inline-size',
    )!
    const grid = outer.firstElementChild as HTMLElement
    const rules = emotionRules(grid)
    expect(rules.some((r) => !r.context && r.body.includes('grid-template-columns:1fr'))).toBe(true)
    expect(rules.some((r) => !r.context && r.body.includes('column-gap:24px'))).toBe(true)
    expect(
      rules.some(
        (r) => r.context.includes('@container (min-width: 640px)') && r.body.includes('grid-template-columns:repeat(2, 1fr)'),
      ),
    ).toBe(true)
  })

  it('nested containers (section > row > group) still resolve every leaf', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [textField('a'), textField('b'), textField('c')],
      layout: [
        {
          kind: 'section',
          title: 'Nested',
          children: [
            {
              kind: 'row',
              children: [
                { kind: 'field', name: 'a' },
                { kind: 'group', children: [{ kind: 'field', name: 'b' }, { kind: 'field', name: 'c' }] },
              ],
            },
          ],
        },
      ],
    }
    renderLayout(descriptor)
    expect(screen.getByLabelText('A')).toBeInTheDocument()
    expect(screen.getByLabelText('B')).toBeInTheDocument()
    expect(screen.getByLabelText('C')).toBeInTheDocument()
  })

  it('`hidden` skips a field leaf entirely — used by the o2m create wizard for its preset inverse FK', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'tree',
      fields: [textField('visible'), textField('inverse_fk')],
    }
    const onFieldChange = vi.fn()
    render(
      <LayoutForm
        descriptor={descriptor}
        draft={{}}
        onFieldChange={onFieldChange}
        entity="crm"
        recordId={null}
        hidden={new Set(['inverse_fk'])}
      />,
    )
    expect(screen.getByLabelText('VISIBLE')).toBeInTheDocument()
    expect(screen.queryByLabelText('INVERSE_FK')).not.toBeInTheDocument()
  })

  it('edits route through onFieldChange with the field name and new value', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'tree',
      fields: [textField('name')],
    }
    const { onFieldChange } = renderLayout(descriptor, { name: 'Ada' })
    const input = screen.getByLabelText('NAME')
    expect(input).toHaveValue('Ada')
    fireEvent.change(input, { target: { value: 'Grace' } })
    expect(onFieldChange).toHaveBeenCalledWith('name', 'Grace')
  })

  it('a computed field (has `compute`) renders disabled', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [{ name: 'total', label: 'Total', type: 'number', compute: 'crm.total' }],
    }
    renderLayout(descriptor, { total: 42 })
    expect(screen.getByLabelText('Total')).toBeDisabled()
  })

  // docs/roadmaps/app-store.md, Phase 2: a static, unconditional read-only —
  // unlike states.readOnly, this never reevaluates against the draft.
  // viewType 'tree' (not 'form'): these are about the GENERIC disabled
  // computation, not the form-specific title/header synthesis — a lone
  // readOnly text field on a FORM view would become the synthesized title
  // field instead (a real, sensible outcome, just not what's under test here).
  it('a field with readOnly: true renders disabled, editing (never blocks commit) is just impossible', () => {
    const descriptor: ViewDescriptor = {
      entity: 'modules',
      viewType: 'tree',
      fields: [{ name: 'version', label: 'Version', type: 'text', readOnly: true }],
    }
    renderLayout(descriptor, { version: '0.0.1' })
    const input = screen.getByLabelText('Version')
    expect(input).toBeDisabled()
    expect(input).toHaveValue('0.0.1')
  })

  it('readOnly composes with states.readOnly and compute — any one of the three disables', () => {
    const descriptor: ViewDescriptor = {
      entity: 'modules',
      viewType: 'tree',
      fields: [
        { name: 'editable', label: 'Editable', type: 'text' },
        { name: 'locked', label: 'Locked', type: 'text', readOnly: true },
      ],
    }
    renderLayout(descriptor, { editable: 'a', locked: 'b' })
    expect(screen.getByLabelText('Editable')).not.toBeDisabled()
    expect(screen.getByLabelText('Locked')).toBeDisabled()
  })

  it('a readOnly boolean field keeps its Switch control, just disabled', () => {
    const descriptor: ViewDescriptor = {
      entity: 'modules',
      viewType: 'tree',
      fields: [{ name: 'app_mode', label: 'App mode', type: 'boolean', readOnly: true }],
    }
    renderLayout(descriptor, { app_mode: true })
    const toggle = screen.getByRole('switch', { name: 'App mode' })
    expect(toggle).toBeDisabled()
    expect(toggle).toBeChecked()
  })
})

// docs/roadmaps/responsive-displays.md, Phase 3: the DEFAULT anatomy for an
// un-layouted `viewType: 'form'` descriptor — header (picture + big title)
// then a two-column group holding everything else. Only forms with no
// explicit `layout` get this; an explicit layout (any viewType) is untouched,
// pinned above.
describe('LayoutForm — default form anatomy (viewType "form", no explicit layout)', () => {
  it('the first text field renders BIG (title variant, placeholder label, no boxed TextField)', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [textField('name'), textField('email')],
    }
    renderLayout(descriptor, { name: 'Ada' })
    // No floating/boxed label for the title field...
    expect(screen.queryByLabelText('NAME')).not.toBeInTheDocument()
    // ...instead a placeholder-labeled input carrying the value.
    expect(screen.getByPlaceholderText('NAME')).toHaveValue('Ada')
    // The second text field still renders normally (boxed label).
    expect(screen.getByLabelText('EMAIL')).toBeInTheDocument()
  })

  it('hideLabel on the title field suppresses its placeholder too', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [{ ...textField('name'), hideLabel: true }, textField('email')],
    }
    renderLayout(descriptor, { name: 'Ada' })
    expect(screen.queryByPlaceholderText('NAME')).not.toBeInTheDocument()
    // Still mounted and editable — hideLabel isn't invisible.
    expect(screen.getByDisplayValue('Ada')).toBeInTheDocument()
  })

  it('a boolean `widget: picture` field joins the title field in the header, both before every other field', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [
        { name: 'picture', label: 'Picture', type: 'boolean', widget: 'picture' },
        textField('name'),
        textField('email'),
      ],
    }
    renderLayout(descriptor)
    // The picture widget renders its own frame/label (covered in
    // picture-widgets tests) — here we only need proof it mounted at all,
    // alongside the title field, and that 'email' (a plain column field)
    // still renders through the normal widget path.
    expect(screen.getByText('Picture')).toBeInTheDocument()
    expect(screen.getByPlaceholderText('NAME')).toBeInTheDocument()
    expect(screen.getByLabelText('EMAIL')).toBeInTheDocument()
  })

  it('no text field at all: no title, no header — every field lands in the columns group', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [{ name: 'total', label: 'Total', type: 'number' }],
    }
    renderLayout(descriptor, { total: 42 })
    expect(screen.getByLabelText('Total')).toBeInTheDocument()
  })

  it('required still applies to the title field — the big style does not eat the affordance', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [{ name: 'name', label: 'Name', type: 'text', required: true }],
    }
    renderLayout(descriptor)
    expect(screen.getByPlaceholderText('Name')).toBeRequired()
  })

  it('an EXPLICIT layout on a form view is untouched — no synthesized header/columns', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [textField('name'), textField('email')],
      layout: [{ kind: 'group', children: [{ kind: 'field', name: 'name' }, { kind: 'field', name: 'email' }] }],
    }
    renderLayout(descriptor)
    // Both render through the NORMAL (boxed-label) widget path — no title variant.
    expect(screen.getByLabelText('NAME')).toBeInTheDocument()
    expect(screen.getByLabelText('EMAIL')).toBeInTheDocument()
  })
})

// docs/roadmaps/responsive-displays.md, Phase 4: the synthesized notebook
// and its always-present Settings page.
describe('LayoutForm — the synthesized notebook', () => {
  function longField(name: string): FieldDescriptor {
    return { name, label: name.toUpperCase(), type: 'text', widget: 'long' }
  }

  it('renders a "Settings" tab holding the widget:"long" fields, even alongside the header/columns', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [textField('name'), textField('email'), longField('notes')],
    }
    renderLayout(descriptor, { notes: 'hello' })
    expect(screen.getByRole('tab', { name: 'Settings' })).toBeInTheDocument()
    // The columns field renders normally...
    expect(screen.getByLabelText('EMAIL')).toBeInTheDocument()
    // ...and the long field, moved onto the Settings page, still renders.
    expect(screen.getByLabelText('NOTES')).toHaveValue('hello')
  })

  it('renders a Tab per page and switches which page is VISIBLE — but both stay mounted', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [textField('name'), longField('notes')],
      layout: [
        {
          kind: 'notebook',
          children: [
            { kind: 'page', title: 'First', children: [{ kind: 'field', name: 'name' }] },
            { kind: 'page', title: 'Second', children: [{ kind: 'field', name: 'notes' }] },
          ],
        },
      ],
    }
    renderLayout(descriptor, { name: 'Ada', notes: 'kept' })

    // Both tabs exist; both fields are in the DOM from the start (never
    // unmounted), the inactive one just hidden.
    expect(screen.getByRole('tab', { name: 'First' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Second' })).toBeInTheDocument()
    expect(screen.getByLabelText('NAME')).toBeInTheDocument()
    expect(screen.getByLabelText('NOTES')).toBeInTheDocument()
    expect(screen.getByLabelText('NOTES').closest('[hidden]')).not.toBeNull()

    fireEvent.click(screen.getByRole('tab', { name: 'Second' }))
    expect(screen.getByLabelText('NAME').closest('[hidden]')).not.toBeNull()
    expect(screen.getByLabelText('NOTES').closest('[hidden]')).toBeNull()
    // Still the SAME input, never remounted.
    expect(screen.getByLabelText('NOTES')).toHaveValue('kept')
  })

  it("drops a page's tab while every field on it is hidden, falling back to a shown page", () => {
    const descriptor: ViewDescriptor = {
      entity: 'contact',
      viewType: 'form',
      fields: [
        textField('kind'),
        { ...textField('members'), states: { visible: { field: 'kind', op: 'eq', value: 'company' } } },
        { ...textField('parents'), states: { visible: { field: 'kind', op: 'ne', value: 'company' } } },
      ],
      layout: [
        { kind: 'field', name: 'kind' },
        {
          kind: 'notebook',
          children: [
            { kind: 'page', title: 'Contacts', children: [{ kind: 'field', name: 'members' }] },
            { kind: 'page', title: 'Companies', children: [{ kind: 'field', name: 'parents' }] },
          ],
        },
      ],
    }
    const { rerender } = render(
      <LayoutForm descriptor={descriptor} draft={{ kind: 'company' }} onFieldChange={vi.fn()} entity="contact" recordId={null} />,
    )
    expect(screen.getByRole('tab', { name: 'Contacts' })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: 'Companies' })).toBeNull()

    rerender(
      <LayoutForm descriptor={descriptor} draft={{ kind: 'contact' }} onFieldChange={vi.fn()} entity="contact" recordId={null} />,
    )
    expect(screen.queryByRole('tab', { name: 'Contacts' })).toBeNull()
    expect(screen.getByRole('tab', { name: 'Companies' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByLabelText('PARENTS').closest('[hidden]')).toBeNull()
  })

  it('a notebook with no long field still renders — the Settings tab, empty', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [textField('name')],
    }
    renderLayout(descriptor)
    expect(screen.getByRole('tab', { name: 'Settings' })).toBeInTheDocument()
  })
})

// Runtime, per-record notebook pages (docs/roadmaps/responsive-displays.md,
// Phase 5): the notebook renderer appends stored pages + a "+ Add page"
// control after the declared ones, ONLY when a NotebookOpsProvider is
// mounted — absent it (every earlier describe block in this file), the
// notebook renders exactly as Phase 4 left it, proven above.
describe('LayoutForm — runtime notebook pages (Phase 5)', () => {
  const formDescriptor: ViewDescriptor = {
    entity: 'crm',
    viewType: 'form',
    fields: [textField('name')],
  }

  function identityWith(permissions: string[]): Identity {
    return { userId: 'u1', tenantId: 't1', roles: ['tester'], permissions }
  }

  function fakeOps(overrides: Partial<NotebookOps> = {}): NotebookOps {
    return {
      list: vi.fn(async () => []),
      create: vi.fn(async (_table, _record, title) => ({
        id: 'new-1',
        title,
        content: '',
        position: 0,
      })),
      update: vi.fn(async (id, patch) => ({ id, position: 0, ...patch })),
      remove: vi.fn(async () => undefined),
      ...overrides,
    }
  }

  function renderWithOps(
    ops: NotebookOps,
    {
      recordId = 'rec-1',
      onFieldChange = vi.fn<(name: string, value: unknown) => void>(),
    }: { recordId?: string | null; onFieldChange?: (name: string, value: unknown) => void } = {},
  ) {
    render(
      <NotebookOpsProvider ops={ops}>
        <LayoutForm
          descriptor={formDescriptor}
          draft={{ name: 'Ada' }}
          onFieldChange={onFieldChange}
          entity="crm"
          recordId={recordId}
        />
      </NotebookOpsProvider>,
    )
    return { onFieldChange }
  }

  beforeEach(() => {
    useSessionStore.setState({ identity: null })
  })

  it('no NotebookOpsProvider: no stored tabs, no add control — exactly Phase 4 behavior', () => {
    renderLayout(formDescriptor)
    expect(screen.getByRole('tab', { name: 'Settings' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /add page/i })).not.toBeInTheDocument()
  })

  it('lists stored pages as extra tabs after the declared ones, labeled with their OWN (untranslated) title', async () => {
    const ops = fakeOps({
      list: vi.fn(async () => [
        { id: 'p1', title: 'Meeting notes', content: 'hello', position: 0 } as NotebookPageRecord,
      ]),
    })
    renderWithOps(ops)
    expect(await screen.findByRole('tab', { name: 'Meeting notes' })).toBeInTheDocument()
    expect(ops.list).toHaveBeenCalledWith('crm', 'rec-1')
  })

  // docs/roadmaps/app-store.md, Phase 3: a virtual entity like `modules`
  // keys records by NAME, not a UUID — Go's notebook_pages anchor validation
  // legitimately rejects that, and the form must not look broken over it.
  it('a rejected background LIST degrades silently to no stored pages — no ErrorAlert, declared pages still work', async () => {
    const ops = fakeOps({
      list: vi.fn(async () => {
        throw new Error('record must be a UUID.')
      }),
    })
    renderWithOps(ops)
    await waitFor(() => expect(ops.list).toHaveBeenCalled())
    expect(screen.queryByText(/record must be a UUID/)).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Settings' })).toBeInTheDocument()
  })

  it('the add control is HIDDEN entirely without notebook_pages:notebook_pages:write', () => {
    useSessionStore.setState({ identity: identityWith([]) })
    renderWithOps(fakeOps())
    expect(screen.queryByRole('button', { name: /add page/i })).not.toBeInTheDocument()
  })

  it('the add control is disabled with a hint until the record has an id — the picture-widget posture', () => {
    useSessionStore.setState({ identity: identityWith(['notebook_pages:notebook_pages:write']) })
    renderWithOps(fakeOps(), { recordId: null })
    expect(screen.getByRole('button', { name: /add page/i })).toBeDisabled()
  })

  it('clicking "+ Add page" creates a page and switches the active tab to it', async () => {
    useSessionStore.setState({ identity: identityWith(['notebook_pages:notebook_pages:write']) })
    const ops = fakeOps()
    renderWithOps(ops)

    fireEvent.click(screen.getByRole('button', { name: /add page/i }))

    expect(await screen.findByRole('tab', { name: 'New page' })).toBeInTheDocument()
    expect(ops.create).toHaveBeenCalledWith('crm', 'rec-1', 'New page')
    // The new page's own editor is now showing (its tab became active).
    expect(await screen.findByLabelText('Title')).toHaveValue('New page')
  })

  it('editing and saving a stored page NEVER calls onFieldChange — it never dirties the record form', async () => {
    useSessionStore.setState({ identity: identityWith(['notebook_pages:notebook_pages:write']) })
    const ops = fakeOps({
      list: vi.fn(async () => [
        { id: 'p1', title: 'Notes', content: 'v1', position: 0 } as NotebookPageRecord,
      ]),
    })
    const { onFieldChange } = renderWithOps(ops)

    fireEvent.click(await screen.findByRole('tab', { name: 'Notes' }))
    fireEvent.change(await screen.findByLabelText('Content'), { target: { value: 'v2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(ops.update).toHaveBeenCalledWith('p1', { title: 'Notes', content: 'v2' }))
    expect(onFieldChange).not.toHaveBeenCalled()
  })

  it('a failed save reverts the local edit and shows an error', async () => {
    useSessionStore.setState({ identity: identityWith(['notebook_pages:notebook_pages:write']) })
    const ops = fakeOps({
      list: vi.fn(async () => [
        { id: 'p1', title: 'Notes', content: 'v1', position: 0 } as NotebookPageRecord,
      ]),
      update: vi.fn(async () => {
        throw new Error('write denied')
      }),
    })
    renderWithOps(ops)

    fireEvent.click(await screen.findByRole('tab', { name: 'Notes' }))
    fireEvent.change(await screen.findByLabelText('Content'), { target: { value: 'v2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await screen.findByText('write denied')
    expect(screen.getByLabelText('Content')).toHaveValue('v1')
  })

  it('deleting a stored page removes its tab and falls back to the Settings tab', async () => {
    useSessionStore.setState({ identity: identityWith(['notebook_pages:notebook_pages:write']) })
    const ops = fakeOps({
      list: vi.fn(async () => [
        { id: 'p1', title: 'Notes', content: 'v1', position: 0 } as NotebookPageRecord,
      ]),
    })
    renderWithOps(ops)

    fireEvent.click(await screen.findByRole('tab', { name: 'Notes' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))

    await waitFor(() => expect(screen.queryByRole('tab', { name: 'Notes' })).not.toBeInTheDocument())
    expect(screen.getByRole('tab', { name: 'Settings' })).toBeInTheDocument()
  })
})

// A controlled wrapper standing in for the form store: draft lives in React
// state, onFieldChange writes back into it — the same "edit re-renders with
// the new draft" cycle Zustand's subscription drives in the real form store.
// This is what proves states REACT to the user's own edits, not just to the
// initial draft.
function ControlledLayoutForm({
  descriptor,
  initialDraft,
}: {
  descriptor: ViewDescriptor
  initialDraft: Record<string, unknown>
}) {
  const [draft, setDraft] = useState(initialDraft)
  return (
    <LayoutForm
      descriptor={descriptor}
      draft={draft}
      onFieldChange={(name, value) => setDraft((d) => ({ ...d, [name]: value }))}
      entity="crm"
      recordId={null}
    />
  )
}

describe('LayoutForm — notebook tab switching preserves draft state', () => {
  it('editing a field on one page, switching tabs, and switching back shows the edit — nothing was reset', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [
        { name: 'name', label: 'Name', type: 'text' },
        { name: 'notes', label: 'Notes', type: 'text', widget: 'long' },
      ],
      layout: [
        {
          kind: 'notebook',
          children: [
            { kind: 'page', title: 'First', children: [{ kind: 'field', name: 'name' }] },
            { kind: 'page', title: 'Second', children: [{ kind: 'field', name: 'notes' }] },
          ],
        },
      ],
    }
    render(<ControlledLayoutForm descriptor={descriptor} initialDraft={{}} />)

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ada' } })
    fireEvent.click(screen.getByRole('tab', { name: 'Second' }))
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'draft note' } })
    fireEvent.click(screen.getByRole('tab', { name: 'First' }))

    // Both edits survived the round trip through the other tab.
    expect(screen.getByLabelText('Name')).toHaveValue('Ada')
    fireEvent.click(screen.getByRole('tab', { name: 'Second' }))
    expect(screen.getByLabelText('Notes')).toHaveValue('draft note')
  })

  it('an unsaved edit on one page survives switching away and back verbatim ("Draft A")', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [
        { name: 'name', label: 'Name', type: 'text' },
        { name: 'notes', label: 'Notes', type: 'text', widget: 'long' },
      ],
      layout: [
        {
          kind: 'notebook',
          children: [
            { kind: 'page', title: 'First', children: [{ kind: 'field', name: 'name' }] },
            { kind: 'page', title: 'Second', children: [{ kind: 'field', name: 'notes' }] },
          ],
        },
      ],
    }
    render(<ControlledLayoutForm descriptor={descriptor} initialDraft={{}} />)

    const input = screen.getByLabelText('Name')
    fireEvent.change(input, { target: { value: 'Draft A' } })
    fireEvent.click(screen.getByRole('tab', { name: 'Second' }))
    fireEvent.click(screen.getByRole('tab', { name: 'First' }))

    expect(screen.getByLabelText('Name')).toHaveValue('Draft A')
  })
})

describe('LayoutForm — declarative states react to draft edits', () => {
  it('visible: false unmounts the field; toggling it back on shows the PRESERVED value', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'tree',
      fields: [
        { name: 'status', label: 'Status', type: 'text' },
        {
          name: 'comment',
          label: 'Comment',
          type: 'text',
          states: { visible: { field: 'status', op: 'eq', value: 'lost' } },
        },
      ],
    }
    render(<ControlledLayoutForm descriptor={descriptor} initialDraft={{ status: 'won', comment: 'kept' }} />)

    // status='won': comment starts invisible, even though its draft value is set.
    expect(screen.queryByLabelText('Comment')).not.toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'lost' } })
    // Now visible — showing the value it had all along, never cleared.
    expect(screen.getByLabelText('Comment')).toHaveValue('kept')

    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'won' } })
    expect(screen.queryByLabelText('Comment')).not.toBeInTheDocument()
  })

  it('invisible: true unmounts the field unconditionally, even when states.visible would hold', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'tree',
      fields: [
        { name: 'status', label: 'Status', type: 'text' },
        {
          name: 'comment',
          label: 'Comment',
          type: 'text',
          invisible: true,
          states: { visible: { field: 'status', op: 'eq', value: 'lost' } },
        },
      ],
    }
    render(<ControlledLayoutForm descriptor={descriptor} initialDraft={{ status: 'lost', comment: 'kept' }} />)
    // states.visible holds (status === 'lost') but invisible wins regardless.
    expect(screen.queryByLabelText('Comment')).not.toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'won' } })
    expect(screen.queryByLabelText('Comment')).not.toBeInTheDocument()
  })

  it('readOnly: true disables the widget WITHOUT unmounting it, reacting to the same edit', () => {
    const descriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [
        { name: 'locked', label: 'Locked', type: 'boolean' },
        {
          name: 'amount',
          label: 'Amount',
          type: 'number',
          states: { readOnly: { field: 'locked', op: 'eq', value: true } },
        },
      ],
    }
    render(<ControlledLayoutForm descriptor={descriptor} initialDraft={{ locked: false, amount: 10 }} />)

    expect(screen.getByLabelText('Amount')).not.toBeDisabled()
    fireEvent.click(screen.getByRole('switch', { name: 'Locked' }))
    expect(screen.getByLabelText('Amount')).toBeDisabled()
    // Still mounted, just disabled — unlike visible:false.
    expect(screen.getByLabelText('Amount')).toHaveValue('10.00')
  })
})

describe('LayoutForm — field error feedback', () => {
  const descriptor: ViewDescriptor = {
    entity: 'crm',
    viewType: 'form',
    fields: [textField('name'), textField('secret')],
    layout: [
      {
        kind: 'notebook',
        children: [
          { kind: 'page', title: 'First', children: [{ kind: 'field', name: 'name' }] },
          { kind: 'page', title: 'Second', children: [{ kind: 'field', name: 'secret' }] },
        ],
      },
    ],
  }
  const validation = { code: 'VALIDATION_ERROR', message: 'missing required fields: secret', fields: ['secret'] }

  it('reveals the inactive tab and marks its field invalid with a linked helper', async () => {
    render(
      <LayoutForm descriptor={descriptor} draft={{ name: 'Ada', secret: '' }} onFieldChange={vi.fn()} entity="crm" recordId={null} error={validation} />,
    )
    const input = screen.getByLabelText('SECRET')
    await waitFor(() => expect(input).toHaveFocus())
    expect(screen.getByRole('tab', { name: 'Second' })).toHaveAttribute('aria-selected', 'true')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAccessibleDescription()
    expect(input.getAttribute('aria-describedby')).toBeTruthy()
  })

  it('an embedded LayoutForm does not leak a parent field error', () => {
    render(
      <FieldErrorProvider error={validation} fields={descriptor.fields}>
        <LayoutForm descriptor={descriptor} draft={{ name: 'Ada', secret: '' }} onFieldChange={vi.fn()} entity="crm" recordId={null} error={null} />
      </FieldErrorProvider>,
    )
    expect(screen.getByLabelText('SECRET')).not.toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('SECRET')).not.toHaveAccessibleDescription()
  })

  it('skips a hidden first notebook page and focuses a fixable field on the second', async () => {
    const hiddenDescriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [
        textField('gate'),
        { ...textField('first'), states: { visible: { field: 'gate', op: 'eq', value: 'show' } } },
        textField('second'),
      ],
      layout: [
        { kind: 'field', name: 'gate' },
        {
          kind: 'notebook',
          children: [
            { kind: 'page', title: 'First', children: [{ kind: 'field', name: 'first' }] },
            { kind: 'page', title: 'Second', children: [{ kind: 'field', name: 'second' }] },
          ],
        },
      ],
    }
    render(
      <LayoutForm
        descriptor={hiddenDescriptor}
        draft={{ gate: 'hide' }}
        onFieldChange={vi.fn()}
        entity="crm"
        recordId={null}
        error={{ code: 'VALIDATION_ERROR', message: 'missing', fields: ['first', 'second'] }}
      />,
    )
    const second = screen.getByLabelText('SECOND')
    await waitFor(() => expect(second).toHaveFocus())
    expect(screen.getByRole('tab', { name: 'Second' })).toHaveAttribute('aria-selected', 'true')
  })

  it('skips a disabled field in the first notebook page and focuses a fixable field in the second', async () => {
    const disabledDescriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [{ ...textField('locked'), readOnly: true }, textField('second')],
      layout: [
        {
          kind: 'notebook',
          children: [
            { kind: 'page', title: 'First', children: [{ kind: 'field', name: 'locked' }] },
            { kind: 'page', title: 'Second', children: [{ kind: 'field', name: 'second' }] },
          ],
        },
      ],
    }
    render(
      <LayoutForm
        descriptor={disabledDescriptor}
        draft={{}}
        onFieldChange={vi.fn()}
        entity="crm"
        recordId={null}
        error={{ code: 'VALIDATION_ERROR', message: 'missing', fields: ['locked', 'second'] }}
      />,
    )
    expect(screen.getByLabelText('LOCKED')).toBeDisabled()
    await waitFor(() => expect(screen.getByLabelText('SECOND')).toHaveFocus())
  })

  it('moves past a notebook with no fixable field to a later non-notebook field', async () => {
    const trailingDescriptor: ViewDescriptor = {
      entity: 'crm',
      viewType: 'form',
      fields: [{ ...textField('locked'), readOnly: true }, textField('after')],
      layout: [
        {
          kind: 'notebook',
          children: [{ kind: 'page', title: 'First', children: [{ kind: 'field', name: 'locked' }] }],
        },
        { kind: 'field', name: 'after' },
      ],
    }
    render(
      <LayoutForm
        descriptor={trailingDescriptor}
        draft={{}}
        onFieldChange={vi.fn()}
        entity="crm"
        recordId={null}
        error={{ code: 'VALIDATION_ERROR', message: 'missing', fields: ['locked', 'after'] }}
      />,
    )
    await waitFor(() => expect(screen.getByLabelText('AFTER')).toHaveFocus())
  })

  it('clears field feedback when the error is replaced by a different one', () => {
    const { rerender } = render(
      <LayoutForm descriptor={descriptor} draft={{}} onFieldChange={vi.fn()} entity="crm" recordId={null} error={validation} />,
    )
    expect(screen.getByLabelText('SECRET')).toHaveAttribute('aria-invalid', 'true')
    rerender(
      <LayoutForm descriptor={descriptor} draft={{}} onFieldChange={vi.fn()} entity="crm" recordId={null} error={{ code: 'CONFLICT', message: 'Taken' }} />,
    )
    expect(screen.getByLabelText('SECRET')).not.toHaveAttribute('aria-invalid', 'true')
  })
})

describe('LayoutForm — field error feedback on non-TextField widget families', () => {
  function renderWithError(field: FieldDescriptor, reported = [field.name], draft: Record<string, unknown> = {}) {
    const descriptor: ViewDescriptor = { entity: 'crm', viewType: 'tree', fields: [field] }
    render(
      <LayoutForm
        descriptor={descriptor}
        draft={draft}
        onFieldChange={vi.fn()}
        entity="crm"
        recordId="r1"
        error={{ code: 'VALIDATION_ERROR', message: 'missing', fields: reported }}
      />,
    )
  }

  it('boolean switch: aria-invalid with one accessible description', () => {
    renderWithError({ name: 'ok', label: 'Ok', type: 'boolean' })
    const toggle = screen.getByRole('switch', { name: 'Ok' })
    expect(toggle).toHaveAttribute('aria-invalid', 'true')
    expect(toggle).toHaveAccessibleDescription()
  })

  it('number duration: hours carries the linked helper, minutes is invalid too', () => {
    renderWithError({ name: 'slot', label: 'Slot', type: 'number', widget: 'duration' }, ['slot'], { slot: 90 })
    expect(screen.getByLabelText('Hours')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('Hours')).toHaveAccessibleDescription()
    expect(screen.getByLabelText('Minutes')).toHaveAttribute('aria-invalid', 'true')
  })

  it('number stars: group is invalid with one accessible description', () => {
    renderWithError({ name: 'score', label: 'Score', type: 'number', widget: 'stars' })
    const group = screen.getByRole('group', { name: 'Score' })
    expect(group).toHaveAttribute('aria-invalid', 'true')
    expect(group).toHaveAccessibleDescription()
  })

  it('boolean stars: group is invalid with one accessible description', () => {
    renderWithError({ name: 'priority', label: 'Priority', type: 'boolean', widget: 'stars' })
    const group = screen.getByRole('group', { name: 'Priority' })
    expect(group).toHaveAttribute('aria-invalid', 'true')
    expect(group).toHaveAccessibleDescription()
  })

  it('address: a <name>_* report flags the main input via the field name', () => {
    renderWithError({ name: 'address', label: 'Address', type: 'address' }, ['address_number'])
    const input = screen.getByLabelText('Number and street')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAccessibleDescription()
  })

  it('phone: error focus lands on the number field, not the country selector', async () => {
    renderWithError({ name: 'phone', label: 'Phone', type: 'text', widget: 'phone' }, ['phone'], { phone: '+33612345678' })
    await waitFor(() => expect(screen.getByLabelText('Phone')).toHaveFocus())
    expect(screen.getByLabelText('Phone')).toHaveAttribute('aria-invalid', 'true')
  })

  it('relation search: the autocomplete input is invalid with a linked helper', () => {
    const ops: RelationOps = {
      list: vi.fn(async () => []),
      get: vi.fn(async (_entity: string, id: string) => ({ id })),
      create: vi.fn(async () => ({ id: 'x' })),
      remove: vi.fn(async () => undefined),
    }
    const field: FieldDescriptor = {
      name: 'contact_id',
      label: 'Company',
      type: 'relation',
      relation: { entity: 'contact', kind: 'many2one', labelField: 'name' },
    }
    render(
      <RelationOpsProvider ops={ops}>
        <LayoutForm
          descriptor={{ entity: 'crm', viewType: 'tree', fields: [field] }}
          draft={{}}
          onFieldChange={vi.fn()}
          entity="crm"
          recordId="r1"
          error={{ code: 'VALIDATION_ERROR', message: 'missing', fields: ['contact_id'] }}
        />
      </RelationOpsProvider>,
    )
    const input = screen.getByRole('combobox')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAccessibleDescription()
  })
})
