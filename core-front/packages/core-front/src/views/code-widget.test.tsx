import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import type { FieldDescriptor } from './descriptor'
import { fieldWidget } from './widgets'
import { parseBuildOutput } from './code-widget'

const code: FieldDescriptor = { name: 'code', label: 'Code', type: 'text', widget: 'code', widgetOptions: { markersField: 'build_output' } }
const src = 'package main\n\nimport "eerp"\n\nfunc Run(ctx *eerp.Context) error {\n\treturn foo\n}'

describe('parseBuildOutput', () => {
  it('reads file.go:line:col lines and ignores the rest', () => {
    expect(parseBuildOutput('cron.go:5:2: undefined: foo')).toEqual([{ line: 5, col: 2, message: 'undefined: foo' }])
    expect(parseBuildOutput('# cron\n./cron.go:6:9: undefined: foo\nvet: done\n')).toEqual([{ line: 6, col: 9, message: 'undefined: foo' }])
    expect(parseBuildOutput('')).toEqual([])
  })
})

describe('CodeWidget', () => {
  it('renders the value with line numbers and reports edits', () => {
    const onChange = vi.fn()
    const Widget = fieldWidget(code)
    render(<Widget field={code} value={src} onChange={onChange} draft={{}} />)
    const area = screen.getByLabelText('Code') as HTMLTextAreaElement
    expect(area.value).toBe(src)
    expect(screen.getByText('7')).toBeInTheDocument()
    fireEvent.change(area, { target: { value: 'package x' } })
    expect(onChange).toHaveBeenCalledWith('package x')
  })

  it('marks the lines the build output names', () => {
    const Widget = fieldWidget(code)
    render(<Widget field={code} value={src} onChange={vi.fn()} draft={{ build_output: 'cron.go:5:2: undefined: foo' }} />)
    const five = screen.getByText('5')
    expect(five).toHaveAttribute('data-marked', 'true')
    expect(five).toHaveAttribute('title', 'undefined: foo')
    expect(screen.getByText(/undefined: foo/, { selector: 'li' })).toBeInTheDocument()
  })

  it('scrolls long source lines inside the editor instead of clipping them', () => {
    const Widget = fieldWidget(code)
    render(<Widget field={code} value={'const x = "' + 'a'.repeat(200) + '"'} onChange={vi.fn()} draft={{}} />)
    const area = screen.getByLabelText('Code') as HTMLTextAreaElement
    expect(area).toHaveStyle({ overflowX: 'auto', overflowY: 'auto', minWidth: '0' })
    expect(screen.getByText('Code')).toHaveClass('MuiTypography-subtitle2')
  })

  it('keeps the gutter from shrinking and long marker messages inside the page', () => {
    const Widget = fieldWidget(code)
    render(
      <Widget field={code} value={src} onChange={vi.fn()}
        draft={{ build_output: `cron.go:5:2: ${'undefined: veryLongIdentifierName '.repeat(8)}` }} />,
    )
    const list = screen.getByText(/undefined: veryLongIdentifierName/, { selector: 'li' })
    expect(list).toHaveStyle({ overflowWrap: 'anywhere', maxWidth: '100%' })
  })

  it('inserts a tab on Tab and is read-only when disabled', () => {
    const onChange = vi.fn()
    const Widget = fieldWidget(code)
    const { rerender } = render(<Widget field={code} value="ab" onChange={onChange} draft={{}} />)
    const area = screen.getByLabelText('Code') as HTMLTextAreaElement
    area.setSelectionRange(1, 1)
    fireEvent.keyDown(area, { key: 'Tab' })
    expect(onChange).toHaveBeenCalledWith('a\tb')
    rerender(<Widget field={code} value="ab" onChange={onChange} draft={{}} disabled />)
    expect(screen.getByLabelText('Code')).toHaveAttribute('readonly')
  })
})

describe('ScheduleWidget', () => {
  it('shows the schedule in words', () => {
    const f: FieldDescriptor = { name: 'schedule', label: 'Schedule', type: 'text', widget: 'schedule' }
    const Widget = fieldWidget(f)
    render(<Widget field={f} value="0 6 * * 1-5" onChange={vi.fn()} />)
    expect(screen.getByText('Every weekday at 06:00')).toBeInTheDocument()
  })
})
