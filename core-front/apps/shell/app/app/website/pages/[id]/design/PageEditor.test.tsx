import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'

const phone = vi.hoisted(() => ({ value: false }))
vi.mock('@mui/material/useMediaQuery', () => ({ default: () => phone.value }))
vi.mock('@/website/editor-actions', () => ({ previewBlock: async () => null, listEditorEvents: async () => [],
  listEditorPages: async () => [{ slug: 'product', title: 'Product', published: true }] }))
const savePublished = vi.hoisted(() => vi.fn(async () => ({ ok: true as const })))
vi.mock('@/lib/website-settings', () => ({ savePublished }))

import { PageEditor } from './PageEditor'
import type { Block } from '@/website/types'

const published = [
  { table: 'product', declared: ['name', 'unit_price', 'reference', 'picture'], fields: ['name', 'unit_price'], filter: {}, pictures: ['picture'] },
  { table: 'company', declared: ['name'], fields: [], filter: {} },
]
const layout: Block[] = [
  { id: 'b-2', type: 'text', x: 0, y: 4, w: 12, h: 2, config: { body: 'second' } },
  { id: 'b-1', type: 'record_list', x: 0, y: 0, w: 12, h: 4, config: { table: '', fields: [], title_field: '' } },
]

function setup(result: string | null = null) {
  const save = vi.fn<(layout: Block[]) => Promise<string | null>>(async () => result)
  render(<PageEditor pageId="p1" slug="home" title="Home" layout={layout} published={published} save={save} />)
  return save
}

describe('PageEditor', () => {
  it('adds a block from the palette', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /add block/i }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^text/i }))
    expect(screen.getAllByTestId(/^editor-block-/)).toHaveLength(3)
  })

  it('record_list settings offer every declared table and its declared fields', () => {
    setup()
    fireEvent.click(screen.getByTestId('editor-block-b-1'))
    const panel = screen.getByTestId('block-settings')
    fireEvent.mouseDown(within(panel).getByLabelText(/table/i))
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['product', 'company'])
    fireEvent.click(screen.getByRole('option', { name: 'product' }))
    expect(within(panel).getByRole('checkbox', { name: 'reference' })).toBeTruthy() // declared, not yet published
    fireEvent.mouseDown(within(panel).getByLabelText(/picture field/i))
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['None', 'picture']) // not name/unit_price
  })

  it('detail page picker lists pages and keeps a slug matching none, flagged', async () => {
    const save = vi.fn(async () => null)
    const dangling: Block = { id: 'b-1', type: 'record_list', x: 0, y: 0, w: 36, h: 18, config: { table: '', fields: [], title_field: '', detail_slug: 'test-details' } }
    render(<PageEditor pageId="p1" slug="home" title="Home" layout={[dangling]} published={published} save={save} />)
    fireEvent.click(screen.getByTestId('editor-block-b-1'))
    const panel = screen.getByTestId('block-settings')
    await screen.findByText(/test-details — page not found/i)
    fireEvent.mouseDown(within(panel).getByLabelText(/detail page/i))
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['None', 'Product (/product)', 'test-details — page not found'])
  })

  it('flags an unpublished field and publishes it on click, keeping the published ones', async () => {
    setup()
    fireEvent.click(screen.getByTestId('editor-block-b-1'))
    const panel = screen.getByTestId('block-settings')
    fireEvent.mouseDown(within(panel).getByLabelText(/table/i))
    fireEvent.click(screen.getByRole('option', { name: 'product' }))
    fireEvent.click(within(panel).getByRole('checkbox', { name: 'name' }))
    // The warning shows in the editor's banner slot (the canvas column), not in the panel.
    const slot = () => document.querySelector('[data-banner-slot]') as HTMLElement
    expect(within(slot()).queryByText(/not public yet/i)).toBeNull()
    fireEvent.click(within(panel).getByRole('checkbox', { name: 'reference' }))
    expect(within(slot()).getByText(/not public yet/i).textContent).toContain('reference')
    fireEvent.click(within(slot()).getByRole('button', { name: 'Publish' }))
    await vi.waitFor(() => expect(within(slot()).queryByText(/not public yet/i)).toBeNull())
    expect(savePublished).toHaveBeenCalledWith('product', { fields: ['name', 'unit_price', 'reference'], filter: {} })
  })

  it('event_list: checking "nearest" tells where to publish the map position', () => {
    const list: Block = { id: 'b-1', type: 'event_list', x: 0, y: 0, w: 36, h: 18, config: {} }
    render(<PageEditor pageId="p1" slug="home" title="Home" layout={[list]} published={published} save={vi.fn(async () => null)} />)
    fireEvent.click(screen.getByTestId('editor-block-b-1'))
    const panel = screen.getByTestId('block-settings')
    expect(within(panel).queryByText(/geo_location/)).toBeNull()
    fireEvent.click(within(panel).getByRole('checkbox', { name: /nearest to me/i }))
    expect(within(panel).getByText(/geo_location/).textContent).toContain('Published data')
  })

  it('saves the current layout', async () => {
    const save = setup()
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }))
    await vi.waitFor(() => expect(save).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ id: 'b-1' })])))
  })

  it('translates the generic save failure (the action returns an empty message)', async () => {
    setup('')
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }))
    expect(await screen.findByText('Could not save.')).toBeTruthy()
  })

  it('stacks blocks in (y, x) order on phones (Review Focus #5)', () => {
    phone.value = true
    setup()
    expect(screen.getAllByTestId(/^editor-block-/).map((e) => e.dataset.testid)).toEqual(['editor-block-b-1', 'editor-block-b-2'])
    phone.value = false
  })

  it('keeps focus on the block frame after selecting it', () => {
    setup()
    const frame = screen.getByTestId('editor-block-b-1')
    fireEvent.click(frame)
    expect(document.activeElement).toBe(frame)
    expect(screen.getByTestId('block-settings')).toBeTruthy()
  })

  it('undoes and redoes a palette add in the isolated draft, without saving', async () => {
    const save = setup()
    const undo = screen.getByRole('button', { name: /undo/i }) as HTMLButtonElement
    const redo = screen.getByRole('button', { name: /redo/i }) as HTMLButtonElement
    expect(undo.disabled).toBe(true)
    expect(redo.disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /add block/i }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^text/i }))
    expect(screen.getAllByTestId(/^editor-block-/)).toHaveLength(3)
    expect(undo.disabled).toBe(false)
    fireEvent.click(undo)
    expect(screen.getAllByTestId(/^editor-block-/)).toHaveLength(2)
    expect(redo.disabled).toBe(false)
    expect(save).not.toHaveBeenCalled()
    fireEvent.click(redo)
    expect(screen.getAllByTestId(/^editor-block-/)).toHaveLength(3)
  })

  it('undoes the last draft change with Ctrl+Z', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /add block/i }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^text/i }))
    expect(screen.getAllByTestId(/^editor-block-/)).toHaveLength(3)
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    expect(screen.getAllByTestId(/^editor-block-/)).toHaveLength(2)
  })

  it('toggles the phone preview without changing the saved coordinates', async () => {
    const save = setup()
    fireEvent.click(screen.getByRole('button', { name: /^phone$/i }))
    expect(screen.getAllByTestId(/^editor-block-/).map((e) => e.dataset.testid)).toEqual(['editor-block-b-1', 'editor-block-b-2'])
    fireEvent.click(screen.getByRole('button', { name: /^desktop$/i }))
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }))
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    const saved = (save.mock.calls[0]?.[0] ?? []) as Block[]
    expect(saved.find((b) => b.id === 'b-1')).toMatchObject({ x: 0, y: 0, w: 12, h: 4 })
    expect(saved.find((b) => b.id === 'b-2')).toMatchObject({ x: 0, y: 4, w: 12, h: 2 })
  })

  it('keeps the fixed inspector below the 48px bar and aligned to the page inset', () => {
    const { container } = render(<PageEditor pageId="p1" slug="home" title="Home" layout={layout} published={published} save={vi.fn(async () => null)} />)
    const aside = container.querySelector('aside[aria-label="Settings"]') as HTMLElement
    expect(aside).toBeTruthy()
    const cls = [...aside.classList]
    const rules: string[] = []
    const collect = (list: CSSRuleList, media = ''): void => {
      for (const r of list) {
        if (r instanceof CSSMediaRule) collect(r.cssRules, r.conditionText)
        else if (r instanceof CSSStyleRule && cls.some((c) => r.selectorText.includes(c))) {
          for (const p of ['top', 'right'] as const) {
            if (r.style[p]) rules.push(`${media || 'all'} ${p}: ${r.style[p]}`)
          }
        }
      }
    }
    for (const sheet of document.styleSheets) {
      try { collect(sheet.cssRules) } catch { /* cross-origin sheets */ }
    }
    expect(rules).toContain('all top: 48px')
    expect(rules).toContain('(min-width: 600px) right: 16px')
    expect(rules).toContain('(min-width: 1200px) right: 24px')
  })

  it('keeps a settings edit its own undo step when it follows an add within a second', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /add block/i }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^text/i }))
    expect(screen.getAllByTestId(/^editor-block-/)).toHaveLength(3)
    const added = screen.getAllByTestId(/^editor-block-/).at(-1)!
    fireEvent.click(added)
    fireEvent.change(within(screen.getByTestId('block-settings')).getByLabelText(/body/i), { target: { value: 'typed' } })
    fireEvent.click(screen.getByRole('button', { name: /undo/i }))
    // First undo reverts only the body edit: the added block stays.
    expect(screen.getAllByTestId(/^editor-block-/)).toHaveLength(3)
    fireEvent.click(screen.getByRole('button', { name: /undo/i }))
    // Second undo reverts the add.
    expect(screen.getAllByTestId(/^editor-block-/)).toHaveLength(2)
  })

  it('deletes a block and undo restores it, clearing the selection', () => {
    setup()
    fireEvent.click(screen.getByTestId('editor-block-b-2'))
    fireEvent.click(within(screen.getByTestId('block-settings')).getByRole('button', { name: /delete block/i }))
    expect(screen.getAllByTestId(/^editor-block-/)).toHaveLength(1)
    expect(screen.queryByTestId('editor-block-b-2')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /undo/i }))
    expect(screen.getAllByTestId(/^editor-block-/)).toHaveLength(2)
    expect(screen.getByTestId('editor-block-b-2')).toBeTruthy()
  })

  it('moves focus to the next surviving block frame after deleting a block', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /add block/i }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^text/i }))
    const addedId = screen.getAllByTestId(/^editor-block-/).at(-1)!.dataset.testid
    // Layout order is [b-2, b-1, added]: deleting b-1 must focus the added
    // block (next sibling), not b-2 (previous sibling).
    fireEvent.click(screen.getByTestId('editor-block-b-1'))
    fireEvent.click(within(screen.getByTestId('block-settings')).getByRole('button', { name: /delete block/i }))
    expect(screen.queryByTestId('editor-block-b-1')).toBeNull()
    expect(screen.getAllByTestId(/^editor-block-/)).toHaveLength(2)
    expect(document.activeElement).toBe(screen.getByTestId(addedId!))
    expect(document.activeElement!.getAttribute('aria-pressed')).toBe('true')
  })

  it('moves focus to the previous surviving block frame when deleting the last block in layout order', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /add block/i }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^text/i }))
    const addedId = screen.getAllByTestId(/^editor-block-/).at(-1)!.dataset.testid
    fireEvent.click(screen.getByTestId(addedId!))
    fireEvent.click(within(screen.getByTestId('block-settings')).getByRole('button', { name: /delete block/i }))
    expect(screen.queryByTestId(addedId!)).toBeNull()
    expect(document.activeElement).toBe(screen.getByTestId('editor-block-b-1'))
  })

  it('moves focus to a stable toolbar control when deleting the last block', () => {
    const single: Block = { id: 'only', type: 'text', x: 0, y: 0, w: 36, h: 6, config: { body: 'only' } }
    render(<PageEditor pageId="p1" slug="home" title="Home" layout={[single]} published={published} save={vi.fn(async () => null)} />)
    fireEvent.click(screen.getByTestId('editor-block-only'))
    fireEvent.click(within(screen.getByTestId('block-settings')).getByRole('button', { name: /delete block/i }))
    expect(screen.queryAllByTestId(/^editor-block-/)).toHaveLength(0)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^save$/i }))
  })

  it('reselects and focuses the restored block after undoing a delete', async () => {
    setup()
    fireEvent.click(screen.getByTestId('editor-block-b-2'))
    fireEvent.click(within(screen.getByTestId('block-settings')).getByRole('button', { name: /delete block/i }))
    expect(screen.getAllByTestId(/^editor-block-/)).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: /undo/i }))
    expect(screen.getAllByTestId(/^editor-block-/)).toHaveLength(2)
    const restored = screen.getByTestId('editor-block-b-2')
    // The grid mounts the restored frame a tick after the layout change.
    await vi.waitFor(() => expect(document.activeElement).toBe(restored))
    expect(restored.getAttribute('aria-pressed')).toBe('true')
  })

  it('reflows the inspector into a drawer with a Settings entry on narrow screens', () => {
    phone.value = true
    try {
      setup()
      fireEvent.click(screen.getByRole('button', { name: /^settings$/i }))
      expect(screen.getByRole('heading', { name: 'Page' })).toBeTruthy()
      expect(screen.getByText('Blocks')).toBeTruthy()
    } finally {
      phone.value = false
    }
  })
})
