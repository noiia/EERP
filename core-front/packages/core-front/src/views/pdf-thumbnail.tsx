'use client'
import { useEffect, useRef, useState } from 'react'
import Box from '@mui/material/Box'
import { byPrefixAndName, FontAwesomeIcon } from './icons'

// A PDF's first page drawn on a canvas, for the chatter's report entries.
// pdf.js (~1.7 MB with its worker) is imported only once a thumbnail mounts,
// never statically and not through lazyComponent, whose idle preload would
// load it on every ERP page. Its worker bundle is imported as a module, which
// pdf.js then runs on the main thread: no worker URL for the bundler to
// resolve, and a thumbnail is one page.
async function loadPdfjs() {
  // @ts-expect-error The worker bundle ships no type declarations.
  await import('pdfjs-dist/build/pdf.worker.min.mjs')
  return import('pdfjs-dist')
}

/** Page 1 of the PDF at `url`, `width` CSS pixels wide; a PDF icon while it
 * loads or if it can't be drawn. */
export function PdfThumbnail({ url, width }: { url: string; width: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [drawn, setDrawn] = useState(false)

  useEffect(() => {
    let cancelled = false
    let destroy: (() => unknown) | undefined
    setDrawn(false)
    void (async () => {
      try {
        const pdfjs = await loadPdfjs()
        const task = pdfjs.getDocument({ url })
        destroy = () => task.destroy()
        const page = await (await task.promise).getPage(1)
        const scale = (width * (window.devicePixelRatio || 1)) / page.getViewport({ scale: 1 }).width
        const viewport = page.getViewport({ scale })
        const target = canvas.current
        if (cancelled || !target) return
        target.width = Math.floor(viewport.width)
        target.height = Math.floor(viewport.height)
        await page.render({ canvas: target, viewport }).promise
        if (!cancelled) setDrawn(true)
      } catch {
        // Unreadable, gone or forbidden: the icon stays.
      }
    })()
    return () => {
      cancelled = true
      void destroy?.()
    }
  }, [url, width])

  return (
    <Box
      aria-busy={!drawn}
      sx={{
        width,
        maxWidth: '100%',
        minHeight: drawn ? 0 : width * 1.3,
        display: 'grid',
        placeItems: 'center',
        bgcolor: 'background.paper',
        border: 1,
        borderColor: 'divider',
        borderRadius: 1,
        overflow: 'hidden',
      }}
    >
      {drawn ? null : <FontAwesomeIcon icon={byPrefixAndName.fas['file-pdf']} size="2x" />}
      <canvas ref={canvas} aria-hidden style={{ width: '100%', height: 'auto', display: drawn ? 'block' : 'none' }} />
    </Box>
  )
}
