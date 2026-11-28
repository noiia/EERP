import { notFound } from 'next/navigation'
import { createServerApiClient } from '@eerp/core-front/server'
import { hasPermission } from '@eerp/core-front'
import { activeModuleNames } from '@/lib/module-state'
import { requireAuth } from '@/lib/session'
import { PosMarkets, type MarketRow } from '@/pos/ui/PosMarkets'

// Point of Sale landing: pick the market to open the till on.
export default async function PosPage() {
  const identity = await requireAuth('/pos')
  if (!(await activeModuleNames()).has('pos')) notFound()
  const markets = await createServerApiClient().list<MarketRow>('pos_market', { order: 'name' })
  return <PosMarkets markets={markets} canSetPassword={hasPermission(identity.permissions, 'pos_market:pos_market:write')} />
}
