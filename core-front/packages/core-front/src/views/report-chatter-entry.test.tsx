import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'

vi.mock('./pdf-thumbnail', () => ({
  PdfThumbnail: ({ url }: { url: string }) => <span data-testid="thumb">{url}</span>,
}))

import { useSessionStore, type Identity } from './session-store'
import type { ChatterMessageRecord } from './chatter-ops'
import { ReportChatterEntry, reportLabel, reportOutputURL } from './report-chatter-entry'

const entry: ChatterMessageRecord = {
  id: 'm1',
  author: 'ann@x.test',
  authorId: 'u1',
  kind: 'report',
  body: 'a@x.test, b@x.test',
  createdAt: '2026-12-01T10:00:00Z',
  report: { id: 'o1', name: 'sale.invoice' },
}

function identityWith(permissions: string[]): Identity {
  return { userId: 'u1', tenantId: 't1', roles: ['r'], permissions }
}

beforeEach(() => useSessionStore.setState({ identity: identityWith(['report:sale.invoice:read']) }))

describe('reportLabel / reportOutputURL', () => {
  it('names a report from its last segment', () => {
    expect(reportLabel('sale.invoice')).toBe('Invoice')
    expect(reportLabel('propertymanagement.rentReceipt')).toBe('Rent receipt')
    expect(reportLabel('x.some_doc')).toBe('Some doc')
  })
  it('builds the BFF path, inline or as a download', () => {
    expect(reportOutputURL('o 1')).toBe('/api/reports/outputs/o%201')
    expect(reportOutputURL('o1', true)).toBe('/api/reports/outputs/o1?download=1')
  })
})

describe('ReportChatterEntry', () => {
  it('shows the thumbnail, the recipients, and opens the whole document in a dialog', () => {
    render(<ReportChatterEntry message={entry} />)
    expect(screen.getByText('Invoice')).toBeInTheDocument()
    expect(screen.getByText(/a@x.test, b@x.test/)).toBeInTheDocument()
    expect(screen.getByTestId('thumb')).toHaveTextContent('/api/reports/outputs/o1')
    expect(screen.getByRole('link', { name: 'Download' })).toHaveAttribute('href', '/api/reports/outputs/o1?download=1')
    // Preview (inspect) and Download (save) stay visually distinct actions,
    // not two identical text buttons.
    expect(screen.getByRole('button', { name: 'Preview' })).toHaveClass('MuiButton-outlined')
    expect(screen.getByRole('link', { name: 'Download' })).toHaveClass('MuiButton-contained')

    fireEvent.click(screen.getByRole('button', { name: 'Preview: Invoice' }))
    const frame = screen.getByTitle('Invoice')
    expect(frame).toHaveAttribute('src', '/api/reports/outputs/o1')
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByTitle('Invoice')).toBeNull()
  })

  it("keeps the preview's bar while the PDF loads, then hides it until pointed at (like Euro-Office)", () => {
    vi.useFakeTimers()
    try {
      render(<ReportChatterEntry message={entry} />)
      fireEvent.click(screen.getByRole('button', { name: 'Preview: Invoice' }))
      const bar = () => screen.getByRole('region', { name: 'Document bar' })
      expect(bar()).toHaveAttribute('data-pinned', 'true')

      fireEvent.load(screen.getByTitle('Invoice'))
      expect(bar()).toHaveAttribute('data-pinned', 'false')
      expect(bar()).toHaveAttribute('data-shown', 'true') // seen once, then slides away
      act(() => vi.advanceTimersByTime(1500))
      expect(bar()).toHaveAttribute('data-shown', 'false')

      fireEvent.mouseEnter(screen.getByTestId('office-reveal-strip'))
      expect(bar()).toHaveAttribute('data-shown', 'true')
    } finally {
      vi.useRealTimers()
    }
  })

  it('opens the preview from its button too, and shows no recipients for a download', () => {
    render(<ReportChatterEntry message={{ ...entry, body: '' }} />)
    expect(screen.queryByText(/Sent to/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    expect(screen.getByTitle('Invoice')).toBeInTheDocument()
  })

  it('without the report permission: no preview nor download, a notice instead', () => {
    useSessionStore.setState({ identity: identityWith([]) })
    render(<ReportChatterEntry message={entry} />)
    expect(screen.queryByTestId('thumb')).toBeNull()
    expect(screen.queryByRole('link', { name: 'Download' })).toBeNull()
    expect(screen.getByText("You don't have access to this document.")).toBeInTheDocument()
  })

  it('renders nothing for an entry without its report', () => {
    const { container } = render(<ReportChatterEntry message={{ ...entry, report: undefined }} />)
    expect(container).toBeEmptyDOMElement()
  })
})
