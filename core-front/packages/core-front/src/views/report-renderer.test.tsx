import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { translationRegistry } from '../i18n/registry'
import { ReportRenderer } from './report-renderer'
import type { ReportDescriptor } from './report-descriptor'

const baseDescriptor: ReportDescriptor = {
  name: 'crm.statement',
  entity: 'crm',
  permissions: ['crm:crm:read'],
  layout: [],
}

describe('ReportRenderer', () => {
  it('renders a field node\'s raw value', () => {
    const descriptor: ReportDescriptor = {
      ...baseDescriptor,
      layout: [{ kind: 'field', name: 'name' }],
    }
    render(<ReportRenderer descriptor={descriptor} record={{ name: 'Acme Corp' }} />)
    expect(screen.getByText('Acme Corp')).toBeInTheDocument()
  })

  it('renders an empty string for a null/undefined field value', () => {
    const descriptor: ReportDescriptor = {
      ...baseDescriptor,
      layout: [{ kind: 'field', name: 'missing', className: 'field-missing' }],
    }
    const { container } = render(<ReportRenderer descriptor={descriptor} record={{}} />)
    expect(container.querySelector('.field-missing')?.textContent).toBe('')
  })

  it('formats a number field through formatNumber (grouped, default separators)', () => {
    const descriptor: ReportDescriptor = {
      ...baseDescriptor,
      layout: [{ kind: 'field', name: 'total', format: 'number' }],
    }
    render(<ReportRenderer descriptor={descriptor} record={{ total: 1234.5 }} />)
    expect(screen.getByText('1,234.5')).toBeInTheDocument()
  })

  it('formats a monetary field with the record\'s own currency field as a suffix', () => {
    const descriptor: ReportDescriptor = {
      ...baseDescriptor,
      layout: [{ kind: 'field', name: 'total', format: 'monetary' }],
    }
    render(<ReportRenderer descriptor={descriptor} record={{ total: 1234.5, currency: 'USD' }} />)
    expect(screen.getByText('1,234.50 USD')).toBeInTheDocument()
  })

  it('formats a monetary field with no suffix when the record carries no currency', () => {
    const descriptor: ReportDescriptor = {
      ...baseDescriptor,
      layout: [{ kind: 'field', name: 'total', format: 'monetary' }],
    }
    render(<ReportRenderer descriptor={descriptor} record={{ total: 1234.5 }} />)
    expect(screen.getByText('1,234.50')).toBeInTheDocument()
  })

  it("rounds money to the record's currency digits, in fields and table columns", () => {
    const descriptor: ReportDescriptor = {
      ...baseDescriptor,
      layout: [
        { kind: 'field', name: 'total', format: 'monetary' },
        {
          kind: 'table',
          source: 'lines',
          columns: [
            { name: 'quantity', label: 'Qty' },
            { name: 'subtotal', label: 'Excl. tax', format: 'monetary' },
          ],
        },
      ],
    }
    render(
      <ReportRenderer
        descriptor={descriptor}
        record={{ total: 1234.5, currency: 'JPY', currency_decimals: 0, lines: [{ quantity: 1.5, subtotal: 10.4 }] }}
      />,
    )
    expect(screen.getByText('1,235 JPY')).toBeInTheDocument()
    expect(screen.getByText('10')).toBeInTheDocument()
    expect(screen.getByText('1.5')).toBeInTheDocument()
  })

  it('formats a date field as a localized date, not the raw ISO string', () => {
    const descriptor: ReportDescriptor = {
      ...baseDescriptor,
      layout: [{ kind: 'field', name: 'created_at', format: 'date', className: 'created-at' }],
    }
    const { container } = render(
      <ReportRenderer descriptor={descriptor} record={{ created_at: '2026-01-15T00:00:00Z' }} />,
    )
    const text = container.querySelector('.created-at')?.textContent ?? ''
    expect(text).not.toBe('2026-01-15T00:00:00Z')
    expect(text.length).toBeGreaterThan(0)
  })

  it('leaves an unparseable date value untouched', () => {
    const descriptor: ReportDescriptor = {
      ...baseDescriptor,
      layout: [{ kind: 'field', name: 'created_at', format: 'date' }],
    }
    render(<ReportRenderer descriptor={descriptor} record={{ created_at: 'not-a-date' }} />)
    expect(screen.getByText('not-a-date')).toBeInTheDocument()
  })

  it('renders a section, applying its className and walking its children', () => {
    const descriptor: ReportDescriptor = {
      ...baseDescriptor,
      layout: [
        {
          kind: 'section',
          className: 'header-block',
          children: [
            { kind: 'field', name: 'name' },
            { kind: 'field', name: 'email' },
          ],
        },
      ],
    }
    const { container } = render(
      <ReportRenderer descriptor={descriptor} record={{ name: 'Acme', email: 'a@acme.test' }} />,
    )
    const section = container.querySelector('.header-block')
    expect(section).not.toBeNull()
    expect(screen.getByText('Acme')).toBeInTheDocument()
    expect(screen.getByText('a@acme.test')).toBeInTheDocument()
  })

  it('renders a table node from an array-valued field, columns in order', () => {
    const descriptor: ReportDescriptor = {
      ...baseDescriptor,
      layout: [
        {
          kind: 'table',
          source: 'line_items',
          columns: [
            { name: 'description', label: 'Description' },
            { name: 'total', label: 'Total' },
          ],
        },
      ],
    }
    render(
      <ReportRenderer
        descriptor={descriptor}
        record={{
          line_items: [
            { description: 'Consulting', total: 100 },
            { description: 'Hosting', total: 50 },
          ],
        }}
      />,
    )
    expect(screen.getByText('Description')).toBeInTheDocument()
    expect(screen.getByText('Total')).toBeInTheDocument()
    expect(screen.getByText('Consulting')).toBeInTheDocument()
    expect(screen.getByText('Hosting')).toBeInTheDocument()
  })

  it.each([
    [true, true],
    [false, false],
    [undefined, false],
  ])('prints a column with a display condition only while it holds (flag %s)', (flag, shown) => {
    const descriptor: ReportDescriptor = {
      ...baseDescriptor,
      layout: [
        {
          kind: 'table',
          source: 'line_items',
          columns: [
            { name: 'description', label: 'Description' },
            { name: 'tax', label: 'Tax', display: { field: 'show_tax', op: 'eq', value: true } },
          ],
        },
      ],
    }
    const { container } = render(
      <ReportRenderer
        descriptor={descriptor}
        record={{ show_tax: flag, line_items: [{ description: 'Rent', tax: 'VAT 20%' }] }}
      />,
    )
    expect(screen.queryByText('Tax') !== null).toBe(shown)
    expect(screen.queryByText('VAT 20%') !== null).toBe(shown)
    expect(container.querySelectorAll('tbody td')).toHaveLength(shown ? 2 : 1)
  })

  it('renders a table with a header row and no body rows when the source is absent', () => {
    const descriptor: ReportDescriptor = {
      ...baseDescriptor,
      layout: [
        {
          kind: 'table',
          source: 'line_items',
          columns: [{ name: 'description', label: 'Description' }],
        },
      ],
    }
    const { container } = render(<ReportRenderer descriptor={descriptor} record={{}} />)
    expect(screen.getByText('Description')).toBeInTheDocument()
    expect(container.querySelectorAll('tbody tr')).toHaveLength(0)
  })

  it('renders a text node\'s literal content, unlike a field node it never looks up the record', () => {
    const descriptor: ReportDescriptor = {
      ...baseDescriptor,
      layout: [{ kind: 'text', text: 'Total HT', className: 'label' }],
    }
    const { container } = render(<ReportRenderer descriptor={descriptor} record={{ text: 'ignored' }} />)
    expect(screen.getByText('Total HT')).toBeInTheDocument()
    expect(container.querySelector('.label')?.textContent).toBe('Total HT')
  })

  it('renders an image node as an <img> when the resolved record value is a non-empty string', () => {
    const descriptor: ReportDescriptor = {
      ...baseDescriptor,
      layout: [{ kind: 'image', source: 'logo', alt: 'Company logo' }],
    }
    render(<ReportRenderer descriptor={descriptor} record={{ logo: 'data:image/png;base64,AAAA' }} />)
    const img = screen.getByAltText('Company logo')
    expect(img).toHaveAttribute('src', 'data:image/png;base64,AAAA')
  })

  it('renders nothing for an image node whose source is absent (no logo uploaded)', () => {
    const descriptor: ReportDescriptor = {
      ...baseDescriptor,
      layout: [{ kind: 'image', source: 'logo' }],
    }
    const { container } = render(<ReportRenderer descriptor={descriptor} record={{}} />)
    expect(container.querySelector('img')).toBeNull()
  })

  it('renders nothing for an image node whose resolved value is still a boolean (not yet resolved)', () => {
    const descriptor: ReportDescriptor = {
      ...baseDescriptor,
      layout: [{ kind: 'image', source: 'logo' }],
    }
    const { container } = render(<ReportRenderer descriptor={descriptor} record={{ logo: true }} />)
    expect(container.querySelector('img')).toBeNull()
  })

  it('renders a pageBreak node with the print-target hook class', () => {
    const descriptor: ReportDescriptor = { ...baseDescriptor, layout: [{ kind: 'pageBreak' }] }
    const { container } = render(<ReportRenderer descriptor={descriptor} record={{}} />)
    expect(container.querySelector('.eerp-page-break')).not.toBeNull()
  })

  it('renders nothing for a field node whose display condition is unmet, avoiding a blank line', () => {
    const descriptor: ReportDescriptor = {
      ...baseDescriptor,
      layout: [
        {
          kind: 'field',
          name: 'address_complement',
          className: 'complement',
          display: { field: 'address_complement', op: 'set' },
        },
      ],
    }
    const { container } = render(<ReportRenderer descriptor={descriptor} record={{ address_complement: '' }} />)
    expect(container.querySelector('.complement')).toBeNull()
  })

  it('renders a field node whose display condition is met', () => {
    const descriptor: ReportDescriptor = {
      ...baseDescriptor,
      layout: [{ kind: 'field', name: 'address_complement', display: { field: 'address_complement', op: 'set' } }],
    }
    render(<ReportRenderer descriptor={descriptor} record={{ address_complement: 'Suite 4' }} />)
    expect(screen.getByText('Suite 4')).toBeInTheDocument()
  })

  it('renders nothing for a section node whose display condition is unmet, avoiding an empty wrapper', () => {
    const descriptor: ReportDescriptor = {
      ...baseDescriptor,
      layout: [
        {
          kind: 'section',
          className: 'optional-block',
          display: { field: 'show_block', op: 'eq', value: true },
          children: [{ kind: 'text', text: 'Hidden' }],
        },
      ],
    }
    const { container } = render(<ReportRenderer descriptor={descriptor} record={{ show_block: false }} />)
    expect(container.querySelector('.optional-block')).toBeNull()
  })

  describe('locale', () => {
    beforeEach(() => {
      translationRegistry.register({
        locale: 'fr',
        module: 'sale',
        entries: { 'Due date:': "Date d'échéance:", Product: 'Produit' },
      })
    })

    afterEach(() => translationRegistry.clear())

    it('translates a text node\'s content when a known locale is passed', () => {
      const descriptor: ReportDescriptor = {
        ...baseDescriptor,
        layout: [{ kind: 'text', text: 'Due date:' }],
      }
      render(<ReportRenderer descriptor={descriptor} record={{}} locale="fr" />)
      expect(screen.getByText("Date d'échéance:")).toBeInTheDocument()
    })

    it('translates a table column label when a known locale is passed', () => {
      const descriptor: ReportDescriptor = {
        ...baseDescriptor,
        layout: [{ kind: 'table', source: 'lines', columns: [{ name: 'variant_name', label: 'Product' }] }],
      }
      render(<ReportRenderer descriptor={descriptor} record={{ lines: [] }} locale="fr" />)
      expect(screen.getByText('Produit')).toBeInTheDocument()
    })

    it('leaves field VALUES untranslated regardless of locale — only report-authored text/labels translate', () => {
      const descriptor: ReportDescriptor = {
        ...baseDescriptor,
        layout: [{ kind: 'field', name: 'name' }],
      }
      render(<ReportRenderer descriptor={descriptor} record={{ name: 'Due date:' }} locale="fr" />)
      expect(screen.getByText('Due date:')).toBeInTheDocument()
    })

    it('falls back to the source string with no locale (the existing default behavior)', () => {
      const descriptor: ReportDescriptor = {
        ...baseDescriptor,
        layout: [{ kind: 'text', text: 'Due date:' }],
      }
      render(<ReportRenderer descriptor={descriptor} record={{}} />)
      expect(screen.getByText('Due date:')).toBeInTheDocument()
    })

    it('falls back to the source string for an unmapped locale', () => {
      const descriptor: ReportDescriptor = {
        ...baseDescriptor,
        layout: [{ kind: 'text', text: 'Due date:' }],
      }
      render(<ReportRenderer descriptor={descriptor} record={{}} locale="de" />)
      expect(screen.getByText('Due date:')).toBeInTheDocument()
    })
  })
})
