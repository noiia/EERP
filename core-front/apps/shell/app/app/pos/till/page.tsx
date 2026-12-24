'use client'
import { use } from 'react'
import { T } from '@eerp/core-front'
import { Till } from '@/pos/ui/Till'

// Client-only on purpose: no server requireAuth, so the till renders offline from its cache.
export default function TillPage({ searchParams }: { searchParams: Promise<{ market?: string | string[] }> }) {
  const m = use(searchParams).market
  const market = Array.isArray(m) ? m[0] : m
  return market ? <Till marketId={market} /> : <T text="Pick a market first." />
}
