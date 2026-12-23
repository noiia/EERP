import { describe, expect, it } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import Dialog from '@mui/material/Dialog'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import { ErrorAlert, errorDetails, splitMissingFields } from './error-alert'
import { BannerScope, BannerSlot } from './banner'
import type { FieldDescriptor } from './descriptor'

const fields: FieldDescriptor[] = [
  { name: 'number', label: 'Number', type: 'text' },
  { name: 'customer_address', label: 'Billing address', type: 'address' },
]

describe('splitMissingFields', () => {
  it('names form fields by label, maps address sub-columns to their field, keeps the rest apart', () => {
    expect(
      splitMissingFields(['number', 'customer_address_city', 'customer_address_zip_code', 'issuer_name'], fields),
    ).toEqual({ onForm: ['Number', 'Billing address'], offForm: ['issuer_name'] })
  })
})

describe('ErrorAlert', () => {
  const validation = {
    code: 'VALIDATION_ERROR',
    message: 'missing required fields: number, issuer_name',
    requestId: 'req-42',
    fields: ['number', 'issuer_name'],
  }

  it('tells the user what to fill and what to send to an administrator', () => {
    render(<ErrorAlert error={validation} fields={fields} />)
    expect(screen.getByText('Required fields are missing')).toBeInTheDocument()
    expect(screen.getByText(/Fill in/)).toHaveTextContent('Fill in: Number')
    expect(screen.getByText(/not on this form/)).toHaveTextContent('issuer_name')
    expect(screen.getByText(/Reference for your administrator/)).toHaveTextContent('req-42')
    expect(screen.getByRole('button', { name: 'Copy details' })).toBeInTheDocument()
  })

  it('falls back to code + message for any other error', () => {
    render(<ErrorAlert error={{ code: 'FORBIDDEN', message: 'Missing permission' }} />)
    expect(screen.getByText('FORBIDDEN')).toBeInTheDocument()
    expect(screen.getByText('Missing permission')).toBeInTheDocument()
  })

  it('renders nothing without an error, and keeps the last one while collapsing away', async () => {
    const { rerender } = render(<ErrorAlert error={null} />)
    expect(screen.queryByRole('alert')).toBeNull()

    rerender(<ErrorAlert error={{ code: 'CONFLICT', message: 'Already taken' }} />)
    expect(screen.getByText('Already taken')).toBeInTheDocument()

    rerender(<ErrorAlert error={null} />)
    // Still there while the exit animation runs, then gone.
    expect(screen.getByText('Already taken')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('Already taken')).toBeNull())
  })

  it('a dialog alert stays in the dialog, announced once, with Copy details', () => {
    render(
      <Dialog open>
        <DialogTitle>Edit record</DialogTitle>
        <DialogContent>
          <BannerScope>
            <BannerSlot />
            <div data-testid="form">
              <ErrorAlert error={validation} fields={fields} />
            </div>
          </BannerScope>
        </DialogContent>
      </Dialog>,
    )
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Required fields are missing')
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(within(dialog).getByRole('button', { name: 'Copy details' })).toBeInTheDocument()
    expect(within(dialog).getByText(/Reference for your administrator/)).toHaveTextContent('req-42')
    expect(screen.getByTestId('form')).not.toContainElement(screen.getByRole('alert'))
  })

  it('the summary is programmatically focusable so off-form errors can land on it', () => {
    render(<ErrorAlert error={validation} fields={fields} />)
    expect(screen.getByRole('alert')).toHaveAttribute('tabindex', '-1')
  })

  it('copy details carries everything an administrator needs', () => {
    const text = errorDetails(validation)
    expect(text).toContain('code: VALIDATION_ERROR')
    expect(text).toContain('fields: number, issuer_name')
    expect(text).toContain('request id: req-42')
  })
})
