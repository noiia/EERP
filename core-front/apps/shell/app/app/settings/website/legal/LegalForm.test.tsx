import { beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'

const saveLegal = vi.fn()
vi.mock('@/lib/website-settings', () => ({ saveLegal: (...a: unknown[]) => saveLegal(...a) }))

import LegalForm from './LegalForm'
import type { LegalNotice } from '@/lib/website-settings'

const empty: LegalNotice = {
  company_name: '', legal_form: '', share_capital: '', address: '', registration: '', vat_number: '',
  publication_director: '', contact_email: '', contact_phone: '', host_name: '', host_address: '', host_phone: '', extra_text: '',
}

beforeEach(() => saveLegal.mockReset())

it('edits the publisher, the host and the free text, then saves them', async () => {
  saveLegal.mockResolvedValue({ ok: true })
  render(<LegalForm initial={empty} />)
  fireEvent.change(screen.getByLabelText('Company name'), { target: { value: 'Acme' } })
  fireEvent.change(screen.getByLabelText('Host'), { target: { value: 'OVH' } })
  fireEvent.change(screen.getByLabelText('Additional text (privacy, cookies, credits…)'), { target: { value: 'No cookies.' } })
  expect(screen.getByRole('link', { name: 'View on the website' }).getAttribute('href')).toBe('/legal-notice')
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('Saved.')).toBeTruthy()
  expect(saveLegal).toHaveBeenCalledWith({ ...empty, company_name: 'Acme', host_name: 'OVH', extra_text: 'No cookies.' })
})

it('blocks an invalid email and an overlong field, then saves once corrected', async () => {
  saveLegal.mockResolvedValue({ ok: true })
  render(<LegalForm initial={empty} />)
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'not-an-email' } })
  fireEvent.change(screen.getByLabelText('Company name'), { target: { value: 'x'.repeat(501) } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(saveLegal).not.toHaveBeenCalled()
  expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true')
  expect(screen.getByText('Enter a valid email address.')).toBeTruthy()
  expect(screen.getByText('Keep this field to 500 characters.')).toBeTruthy()
  expect(document.activeElement).toBe(screen.getByLabelText('Company name'))

  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'legal@acme.fr' } })
  fireEvent.change(screen.getByLabelText('Company name'), { target: { value: 'Acme' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('Saved.')).toBeTruthy()
  expect(saveLegal).toHaveBeenCalledWith(expect.objectContaining({ contact_email: 'legal@acme.fr', company_name: 'Acme' }))
})

it('counts runes, not UTF-16 units: 500 emoji in a short field still save', async () => {
  saveLegal.mockResolvedValue({ ok: true })
  render(<LegalForm initial={empty} />)
  // '😀'.repeat(500) is 1000 UTF-16 units but 500 runes, as Go counts.
  fireEvent.change(screen.getByLabelText('Company name'), { target: { value: '😀'.repeat(500) } })
  fireEvent.change(screen.getByLabelText('Additional text (privacy, cookies, credits…)'), { target: { value: '😀'.repeat(20000) } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('Saved.')).toBeTruthy()
  expect(saveLegal).toHaveBeenCalledTimes(1)
})

it('shows Go\'s refusal, else its own fallback', async () => {
  saveLegal.mockResolvedValueOnce({ ok: false, message: 'too long' }).mockResolvedValueOnce({ ok: false, message: '' })
  render(<LegalForm initial={empty} />)
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('too long')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('Could not save.')).toBeTruthy()
})
