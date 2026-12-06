import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const getMock = vi.fn()
const saveMock = vi.fn()
vi.mock('@/lib/cron-settings', () => ({ getCronLimits: () => getMock(), saveCronLimits: (l: unknown) => saveMock(l) }))
import CronLimitsSettings from './CronLimitsSettings'

beforeEach(() => {
  getMock.mockReset()
  saveMock.mockReset()
})

describe('CronLimitsSettings', () => {
  it('loads the limits and saves them', async () => {
    getMock.mockResolvedValue({ memory_mb: 64, timeout_seconds: 60, max_api_calls: 1000 })
    saveMock.mockResolvedValue({ ok: true })
    render(<CronLimitsSettings />)
    const memory = await screen.findByLabelText('Memory per run (MB)')
    expect(memory).toHaveValue(64)
    fireEvent.change(memory, { target: { value: '128' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(saveMock).toHaveBeenCalledWith({ memory_mb: 128, timeout_seconds: 60, max_api_calls: 1000 }))
    expect(await screen.findByText('Saved.')).toBeInTheDocument()
  })

  it("shows Go's refusal", async () => {
    getMock.mockResolvedValue({ memory_mb: 64, timeout_seconds: 60, max_api_calls: 1000 })
    saveMock.mockResolvedValue({ ok: false, message: 'memory_mb must be between 16 and 512' })
    render(<CronLimitsSettings />)
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }))
    expect(await screen.findByText('memory_mb must be between 16 and 512')).toBeInTheDocument()
  })

  it('renders nothing without read access', async () => {
    getMock.mockResolvedValue(null)
    const { container } = render(<CronLimitsSettings />)
    await waitFor(() => expect(getMock).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
  })
})
