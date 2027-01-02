'use client'
import { useEffect, useState } from 'react'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableCell from '@mui/material/TableCell'
import TableContainer from '@mui/material/TableContainer'
import TableHead from '@mui/material/TableHead'
import TableRow from '@mui/material/TableRow'
import Typography from '@mui/material/Typography'
import { useT } from '@eerp/core-front'
import { getCacheStats, type CacheStats as Stats } from '@/lib/cache-stats'

// Settings → Developer → Read cache: the Redis read cache's promotion rules
// (config redis_rules) and per-table counters, read-only, to tune the rules from numbers.
export default function CacheStats() {
  const t = useT()
  const [stats, setStats] = useState<Stats | null | undefined>(undefined)
  useEffect(() => {
    void getCacheStats().then(setStats)
  }, [])

  if (stats === undefined) return null
  if (stats === null) return <Typography color="error">{t('Could not load the read cache statistics.')}</Typography>
  if (!stats.enabled) return <Typography color="text.secondary">{t('The read cache is off (no redis_url).')}</Typography>
  const r = stats.rules
  return (
    <>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1, fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }}>
        {`min_reads ${r.min_reads} · min_latency_ms ${r.min_latency_ms} · hot_reads ${r.hot_reads} · hot_ttl_seconds ${r.hot_ttl_seconds}`}
      </Typography>
      <TableContainer sx={{ overflowX: 'auto' }}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>{t('Table')}</TableCell>
              <TableCell align="right">{t('Lookups')}</TableCell>
              <TableCell align="right">{t('Hits')}</TableCell>
              <TableCell align="right">{t('Stored')}</TableCell>
              <TableCell align="right">{t('Skipped')}</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {stats.tables.map((s) => (
              <TableRow key={s.table}>
                <TableCell sx={{ overflowWrap: 'anywhere' }}>{s.table}</TableCell>
                <TableCell align="right" sx={{ fontVariantNumeric: 'tabular-nums' }}>{s.lookups}</TableCell>
                <TableCell align="right" sx={{ fontVariantNumeric: 'tabular-nums' }}>{s.hits}</TableCell>
                <TableCell align="right" sx={{ fontVariantNumeric: 'tabular-nums' }}>{s.stored}</TableCell>
                <TableCell align="right" sx={{ fontVariantNumeric: 'tabular-nums' }}>{s.skipped}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </>
  )
}
