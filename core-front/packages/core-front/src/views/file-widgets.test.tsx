import { afterEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { AttachmentClient, AttachmentMeta } from '../api/attachments-client'
import type { FieldDescriptor } from './descriptor'
import { AttachmentClientProvider } from './file-widgets'
import { fieldWidget, type WidgetProps } from './widgets'

// State-machine tests for boolean/file, mirroring picture-widgets.test.tsx's
// coverage of boolean/picture: empty -> uploaded -> replaced -> deleted, and
// the reconcile rule (the service is authoritative for the draft flag).

const meta: AttachmentMeta = {
  id: 'a1',
  table_name: 'property_management_equipment',
  record_id: 'r1',
  field: 'billing_of_buy',
  filename: 'invoice.pdf',
  mime: 'application/pdf',
  size: 3,
}

function stubClient(overrides: Partial<AttachmentClient> = {}): AttachmentClient {
  return {
    find: vi.fn(async () => null),
    upload: vi.fn(async () => meta),
    remove: vi.fn(async () => undefined),
    url: (id: string) => `/api/attachments/${id}`,
    ...overrides,
  }
}

function Harness({
  field,
  client,
  onChange,
  initialValue,
  recordId,
  disabled,
}: {
  field: FieldDescriptor
  client: AttachmentClient
  onChange: (next: unknown) => void
  initialValue: boolean
  recordId: string | null
  disabled?: boolean
}) {
  const [value, setValue] = useState<unknown>(initialValue)
  const Widget = fieldWidget(field)
  return (
    <AttachmentClientProvider client={client}>
      <Widget
        field={field}
        value={value}
        onChange={(next) => {
          onChange(next)
          setValue(next)
        }}
        entity="property_management_equipment"
        recordId={recordId}
        disabled={disabled}
      />
    </AttachmentClientProvider>
  )
}

function renderWidget(
  field: FieldDescriptor,
  client: AttachmentClient,
  props: Partial<WidgetProps> = {},
) {
  const onChange = vi.fn()
  const view = render(
    <Harness
      field={field}
      client={client}
      disabled={props.disabled}
      onChange={onChange}
      initialValue={Boolean(props.value)}
      recordId={props.recordId !== undefined ? props.recordId : 'r1'}
    />,
  )
  return { onChange, view }
}

const billingField: FieldDescriptor = {
  name: 'billing_of_buy',
  label: 'Billing of buy',
  type: 'boolean',
  widget: 'file',
}

afterEach(() => vi.unstubAllGlobals())

describe('boolean/file', () => {
  it('opens an attached Office document in the reader', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 503 })))
    renderWidget(
      billingField,
      stubClient({ find: vi.fn(async () => ({ ...meta, filename: 'invoice.docx' })) }),
      { value: true },
    )
    fireEvent.click(await screen.findByRole('link', { name: 'invoice.docx' }))
    expect(
      await screen.findByText('The document could not be opened. Try again or download the file.'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  })
  it('shows the unsaved-record hint instead of an upload surface with no id yet', () => {
    renderWidget(billingField, stubClient(), { recordId: null })
    expect(screen.getByText('Available once the record has been saved.')).toBeInTheDocument()
  })

  it('resolves the anchor on mount and reconciles the flag when a file already exists', async () => {
    const client = stubClient({ find: vi.fn(async () => meta) })
    const { onChange } = renderWidget(billingField, client, { value: false })
    await waitFor(() =>
      expect(client.find).toHaveBeenCalledWith({
        table: 'property_management_equipment',
        recordId: 'r1',
        field: 'billing_of_buy',
      }),
    )
    expect(await screen.findByText('invoice.pdf')).toBeInTheDocument()
    expect(onChange).toHaveBeenCalledWith(true)
  })

  it('uploading sets the flag and shows the filename as a download link', async () => {
    const client = stubClient()
    const { onChange } = renderWidget(billingField, client, { value: false })

    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File(['pdf-bytes'], 'invoice.pdf', { type: 'application/pdf' })
    fireEvent.change(input, { target: { files: [file] } })

    await waitFor(() =>
      expect(client.upload).toHaveBeenCalledWith(
        { table: 'property_management_equipment', recordId: 'r1', field: 'billing_of_buy' },
        file,
        'invoice.pdf',
      ),
    )
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(true))
    const link = await screen.findByText('invoice.pdf')
    expect(link.closest('a')).toHaveAttribute('href', '/api/attachments/a1')
  })

  it('deleting clears the flag and removes the download link', async () => {
    const client = stubClient({ find: vi.fn(async () => meta) })
    const { onChange } = renderWidget(billingField, client, { value: true })
    await screen.findByText('invoice.pdf')

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))

    await waitFor(() => expect(client.remove).toHaveBeenCalledWith('a1'))
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(false))
    expect(screen.queryByText('invoice.pdf')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Upload' })).toBeInTheDocument()
  })

  it('keeps a long filename fully readable as a download link to the attachment', async () => {
    const longName =
      'a-very-long-contract-name-that-should-wrap-instead-of-overflowing-the-form.pdf'
    renderWidget(
      billingField,
      stubClient({ find: vi.fn(async () => ({ ...meta, filename: longName })) }),
      { value: true },
    )
    const link = await screen.findByText(longName)
    expect(link.closest('a')).toHaveAttribute('href', '/api/attachments/a1')
    expect(screen.getByRole('button', { name: 'Delete' })).not.toHaveClass(
      'MuiIconButton-sizeSmall',
    )
    expect(screen.getByRole('button', { name: 'Replace' })).not.toHaveClass('MuiButton-sizeSmall')
  })

  it('returns focus to Upload after deleting the attachment', async () => {
    const client = stubClient({ find: vi.fn(async () => meta) })
    renderWidget(billingField, client, { value: true })
    await screen.findByText('invoice.pdf')
    screen.getByRole('button', { name: 'Delete' }).focus()
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Upload' })),
    )
  })

  it('surfaces a rejected upload without flipping the flag', async () => {
    const client = stubClient({ upload: vi.fn(async () => Promise.reject(new Error('too big'))) })
    const { onChange } = renderWidget(billingField, client)
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, {
      target: { files: [new File(['pdf'], 'invoice.pdf', { type: 'application/pdf' })] },
    })
    expect(await screen.findByText('too big')).toBeInTheDocument()
    expect(client.upload).toHaveBeenCalledTimes(1)
    expect(onChange).not.toHaveBeenCalledWith(true)
    expect(screen.getByRole('button', { name: 'Upload' })).toBeInTheDocument()
  })

  it('surfaces a failed find as an inline error', async () => {
    const client = stubClient({ find: vi.fn(async () => Promise.reject(new Error('boom'))) })
    renderWidget(billingField, client)
    expect(await screen.findByText('boom')).toBeInTheDocument()
  })
})
