'use client'
import { useEffect, useRef, useState } from 'react'
import Box from '@mui/material/Box'
import Skeleton from '@mui/material/Skeleton'
import { byPrefixAndName, FontAwesomeIcon } from '@eerp/core-front'

/** Pictures downloading at once. The gateway counts every parallel request of an IP as a connection
 *  (nginx `limit_conn`, 20, shared by the shop's tills) and answers 429 beyond. */
export const AT_ONCE = 4
const RETRIES = 2
const RETRY_MS = 2000

let loading = 0
const waiting: (() => void)[] = []
function next() { while (loading < AT_ONCE && waiting.length) waiting.shift()!() }

/** Loads `src` into `el` when its turn comes; the returned function gives the turn up if it hasn't. */
function queuePicture(el: HTMLImageElement, src: string, onDone: (ok: boolean) => void): () => void {
  let retries = RETRIES
  let timer: ReturnType<typeof setTimeout> | undefined
  let dropped = false
  const start = () => {
    loading++
    const turn = new AbortController()
    // Native listeners: a picture whose tile is gone keeps downloading, so it keeps its place until it ends.
    const end = (ok: boolean) => {
      turn.abort()
      loading--
      const retry = !ok && !dropped && retries-- > 0
      if (retry) timer = setTimeout(enqueue, RETRY_MS)
      next()
      if (!dropped && (ok || !retry)) onDone(ok)
    }
    el.addEventListener('load', () => end(true), { signal: turn.signal })
    el.addEventListener('error', () => end(false), { signal: turn.signal })
    el.src = src
  }
  const enqueue = () => { waiting.push(start); next() }
  enqueue()
  return () => {
    dropped = true
    clearTimeout(timer)
    const i = waiting.indexOf(start)
    if (i >= 0) waiting.splice(i, 1)
  }
}

/** A product tile's picture. The version makes the URL immutable, so the till's service worker serves a
 *  picture it has seen without asking the server again, offline included. */
export function TilePicture({ id, version = '' }: { id: string; version?: string }) {
  const ref = useRef<HTMLImageElement>(null)
  const src = `/api/pictures/${encodeURIComponent(id)}?v=${encodeURIComponent(version)}`
  const [state, setState] = useState<{ src: string; status: 'loading' | 'loaded' | 'error' }>({ src, status: 'loading' })
  const status = state.src === src ? state.status : 'loading'
  useEffect(() => queuePicture(ref.current!, src, (ok) => setState({ src, status: ok ? 'loaded' : 'error' })), [src])
  return (
    <Box sx={{ position: 'relative', width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      {status === 'loading' && (
        <Skeleton variant="rectangular" animation="wave" aria-hidden sx={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} />
      )}
      {status === 'error' && (
        <Box aria-hidden sx={{ color: 'text.disabled', fontSize: 28, lineHeight: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <FontAwesomeIcon icon={byPrefixAndName.fas['box-open']} />
        </Box>
      )}
      <Box
        component="img"
        ref={ref}
        alt=""
        decoding="async"
        sx={{
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          objectPosition: 'center',
          display: status === 'error' ? 'none' : 'block',
          opacity: status === 'loaded' ? 1 : 0,
          transition: 'opacity 140ms ease-out',
        }}
      />
    </Box>
  )
}
