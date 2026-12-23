import { beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'

const saveSecurityTxt = vi.fn()
const previewSiteFile = vi.fn()
vi.mock('@/lib/website-settings', () => ({
  saveSecurityTxt: (...a: unknown[]) => saveSecurityTxt(...a),
  previewSiteFile: (...a: unknown[]) => previewSiteFile(...a),
}))

import SecurityTxtForm from './SecurityTxtForm'
import type { SecurityTxt } from '@/lib/website-settings'

const empty: SecurityTxt = { contacts: [], expires: '', policy: '', acknowledgments: '', encryption: '', preferred_languages: '' }

beforeEach(() => {
  saveSecurityTxt.mockReset()
  previewSiteFile.mockReset().mockResolvedValue('')
})

it('says the file is not served until it has contacts', async () => {
  render(<SecurityTxtForm initial={empty} />)
  expect(await screen.findByText('Not served.')).toBeTruthy()
  expect((screen.getByLabelText('Expires') as HTMLInputElement).value).toBe('')
})

it('edits every field, saves RFC 3339 expiry and refreshes the preview', async () => {
  saveSecurityTxt.mockResolvedValue({ ok: true })
  previewSiteFile.mockResolvedValueOnce('').mockResolvedValueOnce('Contact: mailto:sec@acme.fr')
  render(<SecurityTxtForm initial={{ ...empty, expires: '2027-01-01T00:00:00Z' }} />)
  expect((screen.getByLabelText('Expires') as HTMLInputElement).value).toMatch(/^202[67]-/)

  fireEvent.change(screen.getByLabelText('Contacts (one per line)'), { target: { value: 'mailto:sec@acme.fr\ntel:+33100000000' } })
  fireEvent.change(screen.getByLabelText('Expires'), { target: { value: '2027-06-01T12:00' } })
  fireEvent.change(screen.getByLabelText('Policy URL'), { target: { value: 'https://acme.fr/p' } })
  fireEvent.change(screen.getByLabelText('Acknowledgments URL'), { target: { value: 'https://acme.fr/a' } })
  fireEvent.change(screen.getByLabelText('Encryption key URL'), { target: { value: 'https://acme.fr/k' } })
  fireEvent.change(screen.getByLabelText('Preferred languages'), { target: { value: 'fr, en' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))

  expect(await screen.findByText('Saved.')).toBeTruthy()
  const saved = saveSecurityTxt.mock.calls[0][0] as SecurityTxt
  expect(saved).toMatchObject({ contacts: ['mailto:sec@acme.fr', 'tel:+33100000000'], policy: 'https://acme.fr/p', acknowledgments: 'https://acme.fr/a', encryption: 'https://acme.fr/k', preferred_languages: 'fr, en' })
  expect(saved.expires).toMatch(/^2027-06-01T\d{2}:00:00Z$/)
  expect(await screen.findByText('Contact: mailto:sec@acme.fr')).toBeTruthy()
})

const futureLocal = (days: number) => {
  const d = new Date(Date.now() + days * 86_400_000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

it('blocks contacts without an expiry, then saves once a future expiry is chosen', async () => {
  saveSecurityTxt.mockResolvedValue({ ok: true })
  render(<SecurityTxtForm initial={empty} />)
  fireEvent.change(screen.getByLabelText('Contacts (one per line)'), { target: { value: 'mailto:sec@acme.fr' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(saveSecurityTxt).not.toHaveBeenCalled()
  expect(screen.getByLabelText('Expires')).toHaveAttribute('aria-invalid', 'true')
  expect(screen.getByText('Choose an expiry date in the future, at most a year away.')).toBeTruthy()
  expect(document.activeElement).toBe(screen.getByLabelText('Expires'))

  fireEvent.change(screen.getByLabelText('Expires'), { target: { value: futureLocal(30) } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('Saved.')).toBeTruthy()
  expect(saveSecurityTxt).toHaveBeenCalledTimes(1)
})

it('accepts a mailto: contact on a dotless domain, as Go mail.ParseAddress does', async () => {
  saveSecurityTxt.mockResolvedValue({ ok: true })
  render(<SecurityTxtForm initial={empty} />)
  fireEvent.change(screen.getByLabelText('Contacts (one per line)'), { target: { value: 'mailto:sec@localhost' } })
  fireEvent.change(screen.getByLabelText('Expires'), { target: { value: futureLocal(30) } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('Saved.')).toBeTruthy()
  expect(saveSecurityTxt).toHaveBeenCalledWith(expect.objectContaining({ contacts: ['mailto:sec@localhost'] }))
})

// Go allows expires up to now.AddDate(1, 0, 1): one year plus one day.
const boundaryLocal = (extraDays: number) => {
  const d = new Date()
  d.setFullYear(d.getFullYear() + 1)
  d.setDate(d.getDate() + 1 + extraDays)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

it('accepts an expiry exactly a year and a day away, but blocks a day beyond', async () => {
  saveSecurityTxt.mockResolvedValue({ ok: true })
  render(<SecurityTxtForm initial={empty} />)
  fireEvent.change(screen.getByLabelText('Contacts (one per line)'), { target: { value: 'mailto:sec@acme.fr' } })
  fireEvent.change(screen.getByLabelText('Expires'), { target: { value: boundaryLocal(0) } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('Saved.')).toBeTruthy()
  expect(saveSecurityTxt).toHaveBeenCalledTimes(1)

  fireEvent.change(screen.getByLabelText('Expires'), { target: { value: boundaryLocal(1) } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(saveSecurityTxt).toHaveBeenCalledTimes(1)
  expect(screen.getByLabelText('Expires')).toHaveAttribute('aria-invalid', 'true')
})

it('blocks a contact that is not a mailto:, tel: or https:// URI and a non-https URL', () => {
  saveSecurityTxt.mockResolvedValue({ ok: true })
  render(<SecurityTxtForm initial={{ ...empty, expires: '2027-01-01T00:00:00Z' }} />)
  fireEvent.change(screen.getByLabelText('Contacts (one per line)'), { target: { value: 'sec@acme.fr' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(saveSecurityTxt).not.toHaveBeenCalled()
  expect(screen.getByLabelText('Contacts (one per line)')).toHaveAttribute('aria-invalid', 'true')
  expect(screen.getByText('Each contact must be a mailto:, tel: or https:// address.')).toBeTruthy()
  expect(document.activeElement).toBe(screen.getByLabelText('Contacts (one per line)'))

  fireEvent.change(screen.getByLabelText('Contacts (one per line)'), { target: { value: 'mailto:sec@acme.fr' } })
  fireEvent.change(screen.getByLabelText('Policy URL'), { target: { value: 'http://acme.fr/p' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(saveSecurityTxt).not.toHaveBeenCalled()
  expect(screen.getByLabelText('Policy URL')).toHaveAttribute('aria-invalid', 'true')
  expect(screen.getByText('Enter an https:// URL.')).toBeTruthy()
})

it('keeps Go\'s no-contact rule: without a contact, other fields are saved unchecked', async () => {
  saveSecurityTxt.mockResolvedValue({ ok: true })
  render(<SecurityTxtForm initial={empty} />)
  fireEvent.change(screen.getByLabelText('Policy URL'), { target: { value: 'http://acme.fr/p' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('Saved.')).toBeTruthy()
  expect(saveSecurityTxt).toHaveBeenCalledWith(expect.objectContaining({ policy: 'http://acme.fr/p', contacts: [] }))
})

it('clears the expiry, and shows Go\'s refusal (or its own fallback) without re-reading the file', async () => {
  saveSecurityTxt.mockResolvedValueOnce({ ok: false, message: 'expires is in the past' }).mockResolvedValueOnce({ ok: false, message: '' })
  const { unmount } = render(<SecurityTxtForm initial={{ ...empty, expires: 'not a date' }} />)
  expect((screen.getByLabelText('Expires') as HTMLInputElement).value).toBe('')
  unmount()
  render(<SecurityTxtForm initial={{ ...empty, expires: '2027-01-01T00:00:00Z' }} />)
  fireEvent.change(screen.getByLabelText('Expires'), { target: { value: '' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('expires is in the past')).toBeTruthy()
  expect(saveSecurityTxt.mock.calls[0][0].expires).toBe('')
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('Could not save.')).toBeTruthy()
  expect(previewSiteFile).toHaveBeenCalledTimes(2) // one per mount, none after a refused save
})
