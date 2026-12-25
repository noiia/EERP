import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useSaveFeedbackStore } from '@eerp/core-front'
import { ProductsSection } from './ProductsSection'

const DEBOUNCE_MS = 300

const listRecordsPage = vi.fn()
vi.mock('@/lib/relation-actions', () => ({ listRecordsPage: (...a: unknown[]) => listRecordsPage(...a) }))

const client = { setVisibility: vi.fn(), setVisibilityBulk: vi.fn() }
const refreshCatalog = vi.fn()

type Rec = { id: string; name: string; reference?: string; pos_hidden?: boolean | null }

const rec = (i: number, extra: Partial<Rec> = {}): Rec => ({ id: `p${i}`, name: `Product ${i}`, pos_hidden: null, ...extra })
const page = (records: Rec[], total: number, totalEstimated?: true) =>
  totalEstimated ? { records, total, totalEstimated } : { records, total }
const many = (n: number, start = 1) => Array.from({ length: n }, (_, k) => rec(start + k))

function mount() {
  return render(<ProductsSection client={client} refreshCatalog={refreshCatalog} />)
}

beforeEach(() => {
  useSaveFeedbackStore.setState({ pending: 0, savedAt: null })
  for (const f of [listRecordsPage, client.setVisibility, client.setVisibilityBulk, refreshCatalog]) f.mockReset()
  listRecordsPage.mockResolvedValue(page([rec(1, { name: 'Miel', reference: 'REF-1' }), rec(2, { name: 'Pain', pos_hidden: true })], 2))
  client.setVisibility.mockResolvedValue(undefined)
  client.setVisibilityBulk.mockResolvedValue({ updated: 2 })
})

describe('ProductsSection', () => {
  it('loads the first page by name and renders name, reference and switch state', async () => {
    mount()
    expect(await screen.findByText('Miel')).toBeInTheDocument()
    expect(screen.getByText('REF-1')).toBeInTheDocument()
    expect(listRecordsPage).toHaveBeenCalledWith('product', { order: 'name', page: 1, pageSize: 25 })
    expect(screen.getByRole('switch', { name: 'Miel' })).toBeChecked()
    expect(screen.getByRole('switch', { name: 'Pain' })).not.toBeChecked()
  })

  it('debounces search 300 ms, then searches by name and resets to page 1', async () => {
    listRecordsPage.mockResolvedValue(page(many(25), 60))
    mount()
    await screen.findByText('Product 1')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go to next page' })) })
    await waitFor(() => expect(listRecordsPage).toHaveBeenLastCalledWith('product', { order: 'name', page: 2, pageSize: 25 }))
    fireEvent.change(screen.getByPlaceholderText('Search by name'), { target: { value: 'miel' } })
    expect(listRecordsPage).not.toHaveBeenCalledWith('product', expect.objectContaining({ search: { name: 'miel' } }))
    await waitFor(() => expect(listRecordsPage).toHaveBeenLastCalledWith('product', { order: 'name', page: 1, pageSize: 25, search: { name: 'miel' } }), { timeout: 2000 })
  })

  it('changing the page size resets to page 1', async () => {
    listRecordsPage.mockResolvedValue(page(many(25), 60))
    mount()
    await screen.findByText('Product 1')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go to next page' })) })
    await waitFor(() => expect(listRecordsPage).toHaveBeenLastCalledWith('product', { order: 'name', page: 2, pageSize: 25 }))
    fireEvent.mouseDown(screen.getByRole('combobox'))
    await act(async () => { fireEvent.click(await screen.findByRole('option', { name: '10' })) })
    await waitFor(() => expect(listRecordsPage).toHaveBeenLastCalledWith('product', { order: 'name', page: 1, pageSize: 10 }))
  })

  it('renders a table skeleton while the initial load is pending and replaces it once loaded', async () => {
    let finish!: (v: { records: Rec[]; total: number }) => void
    listRecordsPage.mockReturnValueOnce(
      new Promise<{ records: Rec[]; total: number }>((resolve) => { finish = resolve }),
    )
    mount()
    const status = await screen.findByRole('status', { name: 'Loading' })
    expect(status).toHaveAttribute('aria-busy', 'true')
    expect(status.querySelectorAll('.MuiSkeleton-root').length).toBeGreaterThan(0)
    expect(screen.queryByRole('table')).toBeNull()
    await act(async () => { finish(page([rec(1, { name: 'Miel' })], 1)) })
    expect(await screen.findByText('Miel')).toBeInTheDocument()
    expect(screen.queryByRole('status', { name: 'Loading' })).toBeNull()
    expect(screen.getByRole('table')).toBeInTheDocument()
  })

  it('flips the visibility switch immediately before setVisibility resolves and rolls back with error on reject', async () => {
    let failSet!: (e: Error) => void
    client.setVisibility.mockReturnValueOnce(
      new Promise<void>((_resolve, reject) => { failSet = reject }),
    )
    mount()
    const miel = await screen.findByRole('switch', { name: 'Miel' })
    expect(miel).toBeChecked()

    fireEvent.click(miel)
    expect(miel).not.toBeChecked()
    expect(client.setVisibility).toHaveBeenCalledWith('p1', true)
    expect(useSaveFeedbackStore.getState().pending).toBe(1)

    await act(async () => { failSet(new Error('save failed')) })
    expect(await screen.findByText('save failed')).toBeInTheDocument()
    expect(miel).toBeChecked()
    expect(refreshCatalog).not.toHaveBeenCalled()
    expect(useSaveFeedbackStore.getState().pending).toBe(0)
  })

  it('rolls back to the last server-confirmed visibility when rapid double-toggles both fail', async () => {
    let failFirst!: (e: Error) => void
    let failSecond!: (e: Error) => void
    client.setVisibility
      .mockReturnValueOnce(new Promise<void>((_resolve, reject) => { failFirst = reject }))
      .mockReturnValueOnce(new Promise<void>((_resolve, reject) => { failSecond = reject }))
    mount()
    const miel = await screen.findByRole('switch', { name: 'Miel' })
    expect(miel).toBeChecked()

    // Click 1 (uncheck) then rapid Click 2 (re-check) before either resolves.
    fireEvent.click(miel)
    expect(miel).not.toBeChecked()
    fireEvent.click(miel)
    expect(miel).toBeChecked()

    // Even when Click 1 rejects before Click 2, the latest rollback restores the confirmed value (checked).
    await act(async () => { failFirst(new Error('first failed')) })
    await act(async () => { failSecond(new Error('second failed')) })
    expect(miel).toBeChecked()
    expect(await screen.findByText('second failed')).toBeInTheDocument()
    expect(screen.queryByText('first failed')).toBeNull()
    expect(useSaveFeedbackStore.getState().pending).toBe(0)
  })

  it('surfaces a refreshCatalog rejection without rolling back a committed visibility toggle', async () => {
    refreshCatalog.mockRejectedValueOnce(new Error('catalog down'))
    mount()
    const miel = await screen.findByRole('switch', { name: 'Miel' })
    expect(miel).toBeChecked()

    await act(async () => { fireEvent.click(miel) })
    expect(client.setVisibility).toHaveBeenCalledWith('p1', true)
    expect(await screen.findByText('catalog down')).toBeInTheDocument()
    expect(miel).not.toBeChecked()
  })

  it('the per-row switch calls the API, updates optimistically and refreshes the catalog once', async () => {
    mount()
    const miel = await screen.findByRole('switch', { name: 'Miel' })
    await act(async () => { fireEvent.click(miel) })
    expect(client.setVisibility).toHaveBeenCalledWith('p1', true)
    expect(miel).not.toBeChecked()
    await waitFor(() => expect(refreshCatalog).toHaveBeenCalledTimes(1))
  })

  it('keeps a selection made right after mount past the debounce window', async () => {
    listRecordsPage.mockResolvedValue(page(many(25), 60))
    mount()
    await screen.findByText('Product 1')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Product 1' }))
    await new Promise((r) => setTimeout(r, DEBOUNCE_MS + 200))
    expect(screen.getByRole('checkbox', { name: 'Select Product 1' })).toBeChecked()
  })

  it('keeps the selection across pages and the header checkbox covers the current page only', async () => {
    listRecordsPage.mockImplementation(async (_e: string, opts?: { page?: number }) =>
      page(opts?.page === 2 ? many(25, 26) : many(25), 60))
    mount()
    await screen.findByText('Product 1')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Product 1' }))
    const header = screen.getByRole('checkbox', { name: 'Select all' })
    expect(header.closest('span')?.className).toContain('MuiCheckbox-indeterminate')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go to next page' })) })
    await screen.findByText('Product 26')
    expect(screen.getByRole('checkbox', { name: 'Select all' })).not.toBeChecked()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }))
    expect(screen.getByRole('checkbox', { name: 'Select all' })).toBeChecked()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go to previous page' })) })
    await waitFor(() => {
      expect(screen.getByRole('checkbox', { name: 'Select Product 1' })).toBeChecked()
      expect(screen.getByRole('checkbox', { name: 'Select Product 2' })).not.toBeChecked()
    })
  })

  it('offers select-all-matching when the whole page is selected and total is larger', async () => {
    listRecordsPage.mockResolvedValue(page(many(25), 60))
    mount()
    await screen.findByText('Product 1')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }))
    expect(screen.getByText('All 25 products on this page are selected')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Select all 60 products matching the search' })).toBeInTheDocument()
  })

  it('bulk hide in ids mode sends the selected ids, refreshes once and clears the selection', async () => {
    mount()
    await screen.findByText('Miel')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Miel' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Pain' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Hide from the till' })) })
    expect(client.setVisibilityBulk).toHaveBeenCalledWith({ hidden: true, ids: ['p1', 'p2'] })
    await waitFor(() => expect(refreshCatalog).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('2 products updated')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Hide from the till' })).toBeNull()
  })

  it('all-matching mode confirms first, then sends all with the search text', async () => {
    listRecordsPage.mockResolvedValue(page(many(25), 60))
    client.setVisibilityBulk.mockResolvedValue({ updated: 60 })
    mount()
    await screen.findByText('Product 1')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Select all 60 products matching the search' })) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Hide from the till' })) })
    expect(await screen.findByText('This changes 60 products')).toBeInTheDocument()
    expect(client.setVisibilityBulk).not.toHaveBeenCalled()
    const dialog = screen.getByRole('dialog')
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Hide from the till' })) })
    expect(client.setVisibilityBulk).toHaveBeenCalledWith({ hidden: true, all: true, search: '' })
    await waitFor(() => expect(refreshCatalog).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('60 products updated')).toBeInTheDocument()
  })

  it('clearing the selection exits all-matching mode', async () => {
    listRecordsPage.mockResolvedValue(page(many(25), 60))
    mount()
    await screen.findByText('Product 1')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Select all 60 products matching the search' })) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Clear selection' })) })
    expect(screen.queryByText('All 25 products on this page are selected')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Hide from the till' })).toBeNull()
  })

  it('changing the search clears selection and all-matching', async () => {
    listRecordsPage.mockResolvedValue(page(many(25), 60))
    mount()
    await screen.findByText('Product 1')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Select all 60 products matching the search' })) })
    fireEvent.change(screen.getByPlaceholderText('Search by name'), { target: { value: 'x' } })
    await waitFor(() => expect(listRecordsPage).toHaveBeenLastCalledWith('product', expect.objectContaining({ search: { name: 'x' } })), { timeout: 2000 })
    expect(screen.queryByRole('button', { name: 'Hide from the till' })).toBeNull()
  })

  it('disables bulk actions above 500 selected ids and shows the hint', async () => {
    listRecordsPage.mockResolvedValue(page(many(501), 501))
    mount()
    await screen.findByText('Product 1')
    // Not by role: computing the accessible names of 501 rows takes seconds on a loaded machine.
    fireEvent.click(screen.getByLabelText('Select all'))
    expect(screen.getByText('Select at most 500 products one by one, or use Select all matching')).toBeInTheDocument()
    expect(screen.getByText('Hide from the till')).toBeDisabled()
    expect(screen.getByText('Show on the till')).toBeDisabled()
  })

  it('a failed bulk write keeps the selection', async () => {
    client.setVisibilityBulk.mockRejectedValue(new Error('boom'))
    mount()
    await screen.findByText('Miel')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Miel' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Hide from the till' })) })
    expect(await screen.findByText('boom')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Select Miel' })).toBeChecked()
    expect(refreshCatalog).not.toHaveBeenCalled()
  })

  it('renders an estimated total with formatTotal and count -1 in the pagination', async () => {
    listRecordsPage.mockResolvedValue(page(many(25), 15000, true))
    mount()
    await screen.findByText('Product 1')
    expect(screen.getByText('1–25 of more than 25')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }))
    expect(screen.getByRole('button', { name: 'Select all ≈ 15000 products matching the search' })).toBeInTheDocument()
  })

  it('shows the load error and keeps existing rows on a failed reload', async () => {
    listRecordsPage
      .mockResolvedValueOnce(page([rec(1, { name: 'Miel' })], 60))
      .mockRejectedValue(new Error('offline'))
    mount()
    await screen.findByText('Miel')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go to next page' })) })
    expect(await screen.findByText('offline')).toBeInTheDocument()
    expect(screen.getByText('Miel')).toBeInTheDocument()
  })
})
