import { streamReportOutput } from '@eerp/core-front/server'
import { errorResponse } from '@/lib/route-errors'

// BFF proxy for one recorded report PDF (a chatter "report" entry): the
// preview dialog's iframe and the Download link. Go authorizes; ?download=1
// keeps Go's attachment Content-Disposition so the browser saves the file.

interface RouteContext {
  params: Promise<{ id: string }>
}

// GET /api/reports/outputs/:id[?download=1]
export async function GET(request: Request, context: RouteContext) {
  const { id } = await context.params
  const download = new URL(request.url).searchParams.has('download')
  try {
    const upstream = await streamReportOutput(id, download)
    const headers: Record<string, string> = {
      'Content-Type': upstream.headers.get('content-type') ?? 'application/pdf',
      // Session-scoped binary content: keep it out of shared caches.
      'Cache-Control': 'private, no-store',
    }
    const disposition = upstream.headers.get('content-disposition')
    if (disposition) headers['Content-Disposition'] = disposition
    return new Response(upstream.body, { status: 200, headers })
  } catch (e) {
    return errorResponse(e)
  }
}
