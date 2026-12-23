import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CriticalFilterSelect, CriticalityBadge, CriticalPathSettings, CriticalPathSummary, passesFilter } from './critical-path-controls'
import { parseSchedule } from './criticality'
import { RelationOpsProvider, type RelationOps, type RelationRecord } from './relation-ops'

afterEach(cleanup)
const sched = (over: Record<string, unknown> = {}) =>
  parseSchedule({ start: '2026-01-05', finish_days: 8, mode: 'constrained', threshold_days: 2, critical_path_days: 8, critical_path_hours: 64, margin_days: 1.5, critical_count: 2, near_count: 0, ...over })

function settings(canManage: boolean, update: RelationOps['update'] = vi.fn(async (_e, id, b) => ({ id, ...b }))) {
  const onSaved = vi.fn()
  const onError = vi.fn()
  const ops = { get: vi.fn(async () => ({ id: 'x', can_manage: canManage })), update } as unknown as RelationOps
  render(
    <RelationOpsProvider ops={ops}>
      <CriticalPathSettings pin="p1" schedule={sched()} onSaved={onSaved} onError={onError} />
    </RelationOpsProvider>,
  )
  return { ops, onSaved, onError }
}

describe('CriticalPathSettings', () => {
  it('saves the threshold on blur, empty restoring the default; unchanged saves nothing', async () => {
    const { ops, onSaved } = settings(true)
    const input = screen.getByLabelText('Near-critical within (days)')
    await waitFor(() => expect(input).toBeEnabled())
    expect(input).toHaveValue(2)
    fireEvent.blur(input)
    expect(ops.update).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: '5' } })
    fireEvent.blur(input)
    await waitFor(() => expect(ops.update).toHaveBeenCalledWith('project', 'p1', { near_critical_threshold_days: 5 }))
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.blur(input)
    await waitFor(() => expect(ops.update).toHaveBeenLastCalledWith('project', 'p1', { near_critical_threshold_days: null }))
    expect(onSaved).toHaveBeenCalledTimes(2)
  })

  it('reports a refused save', async () => {
    const { onError } = settings(true, vi.fn(async () => { throw new Error('forbidden') }))
    const input = screen.getByLabelText('Near-critical within (days)')
    await waitFor(() => expect(input).toBeEnabled())
    fireEvent.change(input, { target: { value: '3' } })
    fireEvent.blur(input)
    await waitFor(() => expect(onError).toHaveBeenCalledWith('forbidden'))
  })

  it('labels the threshold with its default and rejects an invalid value without saving', async () => {
    const { ops } = settings(true)
    const input = screen.getByLabelText('Near-critical within (days)')
    await waitFor(() => expect(input).toBeEnabled())
    expect(screen.getByText('Leave empty to use the default.')).toBeInTheDocument()
    fireEvent.change(input, { target: { value: '-1' } })
    fireEvent.blur(input)
    expect(screen.getByText('Enter a number of 0 or more days.')).toBeInTheDocument()
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveValue(2)
    expect(ops.update).not.toHaveBeenCalled()
  })

  it('disables both controls while a save is pending', async () => {
    let resolveUpdate: (v: RelationRecord) => void = () => {}
    const update = vi.fn<NonNullable<RelationOps['update']>>(() => new Promise<RelationRecord>((resolve) => { resolveUpdate = resolve }))
    const { onSaved } = settings(true, update)
    const input = screen.getByLabelText('Near-critical within (days)')
    await waitFor(() => expect(input).toBeEnabled())
    fireEvent.change(input, { target: { value: '5' } })
    fireEvent.blur(input)
    expect(input).toBeDisabled()
    expect(screen.getByRole('combobox', { name: 'Critical path mode' })).toHaveAttribute('aria-disabled', 'true')
    resolveUpdate({ id: 'p1' })
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    await waitFor(() => expect(input).toBeEnabled())
  })

  it('is read-only for someone who cannot manage the project', async () => {
    const { ops } = settings(false)
    await waitFor(() => expect(ops.get).toHaveBeenCalledWith('project', 'p1/can_manage'))
    expect(screen.getByLabelText('Near-critical within (days)')).toBeDisabled()
    expect(screen.getByRole('combobox', { name: 'Critical path mode' })).toHaveAttribute('aria-disabled', 'true')
  })
})

describe('CriticalPathSummary', () => {
  it('reads length, margin or lateness, counts and mode', () => {
    render(<CriticalPathSummary schedule={sched()} />)
    expect(screen.getByRole('status').textContent).toBe('Critical path: 8 d (64 h) · Margin: 1.5 d · 2 critical, 0 near-critical · Constrained mode')
    cleanup()
    render(<CriticalPathSummary schedule={sched({ margin_days: null, mode: 'logical' })} />)
    expect(screen.getByRole('status').textContent).toMatch(/No project end date · .* · Logical mode$/)
    cleanup()
    render(<CriticalPathSummary schedule={sched({ cycle: true })} />)
    expect(screen.queryByRole('status')).toBeNull()
  })
})

describe('badge and filter', () => {
  it('shows a text badge for critical and near-critical only', () => {
    render(<><CriticalityBadge criticality="critical" /><CriticalityBadge criticality="near" /><CriticalityBadge criticality="normal" /></>)
    expect(screen.getByTestId('criticality-critical')).toHaveTextContent('Critical')
    expect(screen.getByTestId('criticality-near')).toHaveTextContent('Near-critical')
    expect(screen.queryByTestId('criticality-normal')).toBeNull()
  })

  it('filters by class and picks a filter', async () => {
    expect([passesFilter('normal', 'all'), passesFilter('near', 'critical'), passesFilter('near', 'near'), passesFilter('critical', 'critical'), passesFilter(undefined, 'near')]).toEqual([true, false, true, true, false])
    const onChange = vi.fn()
    render(<CriticalFilterSelect value="all" onChange={onChange} />)
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Show tasks' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Critical and near-critical' }))
    expect(onChange).toHaveBeenCalledWith('near')
  })
})
