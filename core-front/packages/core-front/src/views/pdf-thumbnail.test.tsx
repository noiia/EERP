import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, waitFor } from '@testing-library/react'

const pdf = vi.hoisted(() => ({
  fail: false,
  destroyed: 0,
  rendered: [] as { width: number; height: number }[],
}))
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs', () => ({}))
vi.mock('pdfjs-dist', () => ({
  getDocument: ({ url }: { url: string }) => ({
    destroy: () => {
      pdf.destroyed++
    },
    promise: pdf.fail
      ? Promise.reject(new Error(`cannot read ${url}`))
      : Promise.resolve({
          getPage: async () => ({
            getViewport: ({ scale }: { scale: number }) => ({ width: 200 * scale, height: 300 * scale }),
            render: ({ canvas }: { canvas: HTMLCanvasElement }) => {
              pdf.rendered.push({ width: canvas.width, height: canvas.height })
              return { promise: Promise.resolve() }
            },
          }),
        }),
  }),
}))

import { PdfThumbnail } from './pdf-thumbnail'

afterEach(() => {
  pdf.fail = false
  pdf.rendered = []
})

describe('PdfThumbnail', () => {
  it('draws page 1 at the requested width and shows the canvas', async () => {
    const { container, unmount } = render(<PdfThumbnail url="/a.pdf" width={100} />)
    await waitFor(() => expect(container.querySelector('canvas')).toHaveStyle({ display: 'block' }))
    expect(pdf.rendered).toEqual([{ width: 100, height: 150 }])
    unmount()
    expect(pdf.destroyed).toBeGreaterThan(0)
  })

  it('stays contained and marks itself busy until the page is drawn', async () => {
    const { container } = render(<PdfThumbnail url="/a.pdf" width={100} />)
    const box = container.firstElementChild as HTMLElement
    expect(box).toHaveAttribute('aria-busy', 'true')
    expect(box).toHaveStyle({ maxWidth: '100%' })
    await waitFor(() => expect(box).toHaveAttribute('aria-busy', 'false'))
    expect(container.querySelector('canvas')).toHaveStyle({ display: 'block' })
  })

  it('keeps the PDF icon when the document cannot be read', async () => {
    pdf.fail = true
    const { container } = render(<PdfThumbnail url="/gone.pdf" width={100} />)
    await new Promise((r) => setTimeout(r, 20))
    expect(container.querySelector('canvas')).toHaveStyle({ display: 'none' })
    expect(container.querySelector('svg')).not.toBeNull()
  })
})
