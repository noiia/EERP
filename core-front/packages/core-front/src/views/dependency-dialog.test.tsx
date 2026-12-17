import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ApiError } from '../api/errors'
import { DependencyDialog, linkLabel } from './dependency-dialog'

describe('linkLabel', () => {
  it.each([
    ['fs', 0, ''],
    [null, 0, ''],
    ['fs', 3, '+3d'],
    ['ss', 0, 'SS'],
    ['ff', -2, 'FF -2d'],
    ['sf', 1, 'SF +1d'],
  ])('%s lag %s is %j', (type, lag, want) => expect(linkLabel(type, lag)).toBe(want))
})

describe('DependencyDialog', () => {
  it('saves the picked type and lag, closing once it resolved', async () => {
    const onSave = vi.fn(async () => {})
    const onClose = vi.fn()
    render(<DependencyDialog open title="A → B" value={{ type: 'fs', lag: 0 }} onSave={onSave} onClose={onClose} />)
    expect(screen.getByText('A → B')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Relation type' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Finish to finish' }))
    fireEvent.change(screen.getByLabelText('Lag (days)'), { target: { value: '4' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(onSave).toHaveBeenCalledWith({ type: 'ff', lag: 4 })
  })

  it('refuses a lag past a year and keeps a refused save open with its message', async () => {
    const onSave = vi.fn(async () => {
      throw new ApiError({ code: 'VALIDATION_ERROR', message: 'lag_days must be between -365 and 365', status: 422 })
    })
    const onClose = vi.fn()
    render(<DependencyDialog open title="A → B" value={{ type: 'ss', lag: 2 }} onSave={onSave} onDelete={vi.fn(async () => {})} onClose={onClose} />)
    const lag = screen.getByLabelText('Lag (days)')
    fireEvent.change(lag, { target: { value: '400' } })
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(screen.getByText('A whole number from -365 to 365')).toBeInTheDocument()
    fireEvent.change(lag, { target: { value: '5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('lag_days must be between -365 and 365')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })
})
