'use client'
import Box from '@mui/material/Box'
import Skeleton from '@mui/material/Skeleton'
import Stack from '@mui/material/Stack'
import { useT } from '../i18n/translate'

// Content-shaped loading skeletons (MUI wave animation, collapsed to 0.01ms by
// ErpUiStyle in performance mode and by prefers-reduced-motion). Callers must
// render them only while a fetch is in flight — never for empty or error states.

const CHART_BAR_HEIGHTS = [42, 74, 58, 90, 64, 48]

export function TableSkeleton({
  rows = 4,
  columns = 4,
  label,
}: {
  rows?: number
  columns?: number
  label?: string
}) {
  const t = useT()
  const rowCount = Math.max(0, rows)
  const colCount = Math.max(0, columns)
  return (
    <Stack role="status" aria-busy="true" aria-label={label ?? t('Loading')} spacing={1} sx={{ width: '100%' }}>
      <Skeleton animation="wave" variant="rounded" height={28} />
      {Array.from({ length: rowCount }, (_, r) => (
        <Box
          key={r}
          sx={{
            display: 'grid',
            gridTemplateColumns: `repeat(${Math.max(1, colCount)}, minmax(0, 1fr))`,
            gap: 1,
          }}
        >
          {Array.from({ length: colCount }, (_, c) => (
            <Skeleton key={c} animation="wave" variant="rounded" height={20} />
          ))}
        </Box>
      ))}
    </Stack>
  )
}

export function ChartSkeleton({
  height = 220,
  label,
}: {
  height?: number
  label?: string
}) {
  const t = useT()
  return (
    <Box
      role="status"
      aria-busy="true"
      aria-label={label ?? t('Loading')}
      sx={{
        height,
        maxHeight: '100%',
        width: '100%',
        display: 'flex',
        alignItems: 'flex-end',
        gap: 1.5,
        p: 2,
        boxSizing: 'border-box',
      }}
    >
      {CHART_BAR_HEIGHTS.map((pct, i) => (
        <Skeleton key={i} animation="wave" variant="rounded" sx={{ flex: 1, height: `${pct}%` }} />
      ))}
    </Box>
  )
}

export function DiagramSkeleton({ label }: { label?: string }) {
  const t = useT()
  return (
    <Stack
      role="status"
      aria-busy="true"
      aria-label={label ?? t('Loading')}
      sx={{ alignItems: 'center', justifyContent: 'center', p: 4, width: '100%' }}
    >
      <Skeleton animation="wave" variant="rounded" width={160} height={64} />
      <Box aria-hidden sx={{ width: 2, height: 20, bgcolor: 'divider' }} />
      <Stack direction="row" spacing={3} useFlexGap sx={{ flexWrap: 'wrap', justifyContent: 'center' }}>
        <Skeleton animation="wave" variant="rounded" width={160} height={64} />
        <Skeleton animation="wave" variant="rounded" width={160} height={64} />
      </Stack>
    </Stack>
  )
}

export function FeedSkeleton({
  items = 3,
  label,
}: {
  items?: number
  label?: string
}) {
  const t = useT()
  const count = Math.max(0, items)
  return (
    <Stack role="status" aria-busy="true" aria-label={label ?? t('Loading')} spacing={1.5} sx={{ width: '100%' }}>
      {Array.from({ length: count }, (_, i) => (
        <Stack key={i} direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
          <Skeleton animation="wave" variant="circular" width={32} height={32} sx={{ flexShrink: 0 }} />
          <Stack spacing={0.5} sx={{ flex: 1, minWidth: 0 }}>
            <Skeleton animation="wave" variant="text" width="40%" height={18} />
            <Skeleton animation="wave" variant="text" width="80%" height={16} />
          </Stack>
        </Stack>
      ))}
    </Stack>
  )
}

export function MetricSkeleton({ label }: { label?: string }) {
  const t = useT()
  return (
    <Stack
      role="status"
      aria-busy="true"
      aria-label={label ?? t('Loading')}
      spacing={0.5}
      sx={{
        height: '100%',
        width: '100%',
        alignItems: 'center',
        justifyContent: 'center',
        p: 2,
        boxSizing: 'border-box',
      }}
    >
      <Skeleton animation="wave" variant="text" width={64} height={16} />
      <Skeleton animation="wave" variant="rounded" width={104} height={36} />
    </Stack>
  )
}
