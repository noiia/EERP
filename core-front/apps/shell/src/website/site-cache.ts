import 'server-only'
import { revalidateTag } from 'next/cache'

// ERP entity -> Data Cache tags the public site reads for it (see public-api.ts).
export const SITE_TAGS_BY_ENTITY: Record<string, string[]> = {
  event: ['event', 'website_page'],
  event_session: ['event'],
  event_availability: ['event'],
  event_booking: ['event'],
}

/** Expires (immediately, not stale-while-revalidate) the site cache entries that depend on `entity`. */
export function expireSiteTags(entity: string): void {
  for (const tag of SITE_TAGS_BY_ENTITY[entity] ?? []) revalidateTag(tag, { expire: 0 })
}
