import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { useSessionStore } from '@eerp/core-front'
import type { ModulePurge } from '@/lib/module-purges'

const m = {
  listPurges: vi.fn(),
  rollbackPurge: vi.fn(),
  getPurgeDelay: vi.fn(),
  setPurgeDelay: vi.fn(),
}
vi.mock('@/lib/module-purges', () => ({
  listPurges: () => m.listPurges(),
  rollbackPurge: (id: string) => m.rollbackPurge(id),
  getPurgeDelay: () => m.getPurgeDelay(),
  setPurgeDelay: (d: number) => m.setPurgeDelay(d),
}))

import ModulePurgeSettings from './ModulePurgeSettings'

const NOW = Date.parse('2026-12-07T00:00:00Z')
const purge = (over: Partial<ModulePurge> = {}): ModulePurge => ({
  id: 'p1', module_name: 'crm', tables: ['lead', 'tag'], purge_at: '2026-12-08T01:02:03Z',
  requested_at: '2026-12-07T00:00:00Z', requested_by_email: 'a@b.c', status: 'pending',
  error: '', rows: 12, size_bytes: 2048, ...over,
})

const allow = (permissions: string[]) =>
  useSessionStore.setState({ identity: { userId: 'u', tenantId: 't', roles: [], permissions } as never })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  vi.setSystemTime(NOW)
  for (const f of Object.values(m)) f.mockReset()
  m.listPurges.mockResolvedValue([purge()])
  m.getPurgeDelay.mockResolvedValue(30)
  m.rollbackPurge.mockResolvedValue(purge({ status: 'rolled_back' }))
  m.setPurgeDelay.mockResolvedValue(7)
  allow(['*:*:*'])
})
afterEach(() => vi.useRealTimers())

async function mount() {
  render(<ModulePurgeSettings />)
  await act(async () => {})
}

describe('ModulePurgeSettings', () => {
  it('shows a pending row with a live countdown', async () => {
    await mount()
    expect(screen.getByText('1d 01:02:03')).toBeInTheDocument()
    expect(screen.getByText('lead, tag')).toBeInTheDocument()
    expect(screen.getByText('2.0 KB')).toBeInTheDocument()
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect(screen.getByText('1d 01:02:02')).toBeInTheDocument()
  })

  it('shows a dash when the requester has no email', async () => {
    m.listPurges.mockResolvedValue([purge({ requested_by_email: '' })])
    await mount()
    expect(screen.getByText('—')).toBeInTheDocument()
  })

  it('shows status and error instead of a countdown on a failed row', async () => {
    m.listPurges.mockResolvedValue([purge({ status: 'failed', error: 'lock timeout' })])
    await mount()
    expect(screen.getByText(/lock timeout/)).toBeInTheDocument()
    expect(screen.queryByText(/^\d+d \d\d:/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Roll back' })).toBeInTheDocument()
  })

  it('has no Roll back on a done row', async () => {
    m.listPurges.mockResolvedValue([purge({ status: 'done' })])
    await mount()
    expect(screen.queryByRole('button', { name: 'Roll back' })).toBeNull()
  })

  it('rolls back and reloads', async () => {
    await mount()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Roll back' })) })
    expect(m.rollbackPurge).toHaveBeenCalledWith('p1')
    expect(m.listPurges).toHaveBeenCalledTimes(2)
  })

  it('aligns purge figures, contains long table lists and marks pending distinctly', async () => {
    m.listPurges.mockResolvedValue([purge({ tables: ['a_very_long_table_name', 'another_long_table_name'] })])
    await mount()
    const table = screen.getByRole('table')
    const header = within(table).getAllByRole('columnheader')
    for (const index of [2, 3, 7]) expect(header[index]).toHaveStyle({ textAlign: 'right' })
    const row = within(table).getAllByRole('row')[1]
    const cells = within(row).getAllByRole('cell')
    for (const index of [2, 3, 7]) expect(cells[index]).toHaveStyle({ textAlign: 'right', fontVariantNumeric: 'tabular-nums' })
    expect(cells[1]).toHaveStyle({ overflowWrap: 'anywhere' })
    expect(within(row).getByText('Pending').closest('.MuiChip-root')).toHaveClass(/MuiChip-colorWarning/)
    expect(screen.getByRole('table').parentElement).toHaveStyle({ overflowX: 'auto' })
  })

  it('marks a failed row distinctly from a pending one', async () => {
    m.listPurges.mockResolvedValue([purge({ status: 'failed', error: 'lock timeout' })])
    await mount()
    expect(screen.getByText('Failed').closest('.MuiChip-root')).toHaveClass(/MuiChip-colorError/)
  })

  it('disables the delay controls while saving', async () => {
    m.setPurgeDelay.mockReturnValue(new Promise<number>(() => {}))
    await mount()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(screen.getByRole('progressbar')).toBeInTheDocument()
  })

  it('saves the delay', async () => {
    await mount()
    fireEvent.change(screen.getByLabelText('Delay before deletion (days)'), { target: { value: '7' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    expect(m.setPurgeDelay).toHaveBeenCalledWith(7)
  })

  it('shows the server refusal of an invalid delay', async () => {
    m.setPurgeDelay.mockRejectedValue(new Error('delay_days must be at least 1'))
    await mount()
    fireEvent.change(screen.getByLabelText('Delay before deletion (days)'), { target: { value: '0' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    expect(screen.getByText(/delay_days must be at least 1/)).toBeInTheDocument()
  })

  it('hides write affordances without permission', async () => {
    allow(['module_purges:module_purges:read', 'module_purges:settings:read'])
    await mount()
    expect(screen.queryByRole('button', { name: 'Roll back' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  })
})
