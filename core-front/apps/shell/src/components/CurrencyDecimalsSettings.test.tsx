import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useCompanyStore } from '@eerp/core-front'

const getMock = vi.fn()
const saveMock = vi.fn()
vi.mock('@/lib/preferences', () => ({
  getCurrencyDecimals: () => getMock(),
  setCurrencyDecimals: (d: Record<string, number>) => saveMock(d),
}))

import CurrencyDecimalsSettings, { isoDecimals } from './CurrencyDecimalsSettings'

async function pick(label: string, option: string) {
  fireEvent.mouseDown(await screen.findByLabelText(label))
  fireEvent.click(await screen.findByRole('option', { name: option }))
}

describe('CurrencyDecimalsSettings', () => {
  beforeEach(() => {
    getMock.mockReset()
    getMock.mockResolvedValue({ JPY: 1 })
    saveMock.mockReset()
    saveMock.mockResolvedValue({ ok: true })
    useCompanyStore.setState({ currency: 'EUR', currencyDecimals: 2 })
  })

  it('knows ISO minor units', () => {
    expect(isoDecimals('EUR')).toBe(2)
    expect(isoDecimals('JPY')).toBe(0)
    expect(isoDecimals('KWD')).toBe(3)
    expect(isoDecimals('??')).toBe(2)
  })

  it("lists the active currency and the overrides; a pick saves and updates the active currency's digits", async () => {
    render(<CurrencyDecimalsSettings canEdit />)
    await pick('EUR', '3')
    await waitFor(() => expect(saveMock).toHaveBeenCalledWith({ JPY: 1, EUR: 3 }))
    expect(useCompanyStore.getState().currencyDecimals).toBe(3)
    await pick('EUR', 'Currency default (2)')
    await waitFor(() => expect(saveMock).toHaveBeenLastCalledWith({ JPY: 1 }))
    expect(useCompanyStore.getState().currencyDecimals).toBe(2)
  })

  it('adds a currency at its ISO digits and puts the old value back on a refusal', async () => {
    saveMock.mockResolvedValue({ ok: false, message: 'Refused.' })
    render(<CurrencyDecimalsSettings canEdit />)
    fireEvent.change(await screen.findByLabelText('Currency code'), { target: { value: 'kwd' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(saveMock).toHaveBeenCalledWith({ JPY: 1, KWD: 3 }))
    expect(await screen.findByText('Refused.')).toBeInTheDocument()
    expect(screen.queryByLabelText('KWD')).not.toBeInTheDocument()
  })

  it('is read-only without the permission', async () => {
    render(<CurrencyDecimalsSettings canEdit={false} />)
    expect(await screen.findByLabelText('EUR')).toBeInTheDocument()
    expect(screen.queryByLabelText('Currency code')).not.toBeInTheDocument()
  })
})
