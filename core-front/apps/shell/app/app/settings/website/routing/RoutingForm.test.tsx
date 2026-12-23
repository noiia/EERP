import { beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'

const saveRouting = vi.fn()
vi.mock('@/lib/website-settings', () => ({ saveRouting: (...a: unknown[]) => saveRouting(...a) }))

import RoutingForm from './RoutingForm'

beforeEach(() => saveRouting.mockReset())

it('shows the translated fallback when the save failed without a server message', async () => {
  saveRouting.mockResolvedValue({ ok: false, message: '' })
  render(<RoutingForm initial={{ mode: 'path', site_host: '', erp_host: '' }} />)
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('Could not save.')).toBeTruthy()
})

it('saves path mode without any host', async () => {
  saveRouting.mockResolvedValue({ ok: true })
  render(<RoutingForm initial={{ mode: 'path', site_host: '', erp_host: '' }} />)
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('Saved.')).toBeTruthy()
  expect(saveRouting).toHaveBeenCalledWith({ mode: 'path', site_host: '', erp_host: '' })
})

it('blocks host mode with missing hosts, focuses the first field, then saves once corrected', async () => {
  saveRouting.mockResolvedValue({ ok: true })
  render(<RoutingForm initial={{ mode: 'host', site_host: '', erp_host: '' }} />)
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(saveRouting).not.toHaveBeenCalled()
  expect(screen.getByLabelText('Website host')).toHaveAttribute('aria-invalid', 'true')
  expect(screen.getByLabelText('ERP host')).toHaveAttribute('aria-invalid', 'true')
  expect(screen.getAllByText('Enter a host name.')).toHaveLength(2)
  expect(document.activeElement).toBe(screen.getByLabelText('Website host'))

  fireEvent.change(screen.getByLabelText('Website host'), { target: { value: 'www.example.com' } })
  fireEvent.change(screen.getByLabelText('ERP host'), { target: { value: 'erp.example.com' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('Saved.')).toBeTruthy()
  expect(saveRouting).toHaveBeenCalledWith({ mode: 'host', site_host: 'www.example.com', erp_host: 'erp.example.com' })
})

it('blocks a host with a scheme or a port, and two identical hosts', () => {
  saveRouting.mockResolvedValue({ ok: true })
  render(<RoutingForm initial={{ mode: 'host', site_host: 'https://www.example.com', erp_host: 'erp.example.com:8443' }} />)
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(saveRouting).not.toHaveBeenCalled()
  expect(screen.getAllByText('Enter a bare host name, such as www.example.com.')).toHaveLength(2)

  fireEvent.change(screen.getByLabelText('Website host'), { target: { value: 'same.example.com' } })
  fireEvent.change(screen.getByLabelText('ERP host'), { target: { value: 'same.example.com' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(saveRouting).not.toHaveBeenCalled()
  expect(screen.getByText('The website and ERP hosts must differ.')).toBeTruthy()
  expect(document.activeElement).toBe(screen.getByLabelText('ERP host'))
})
