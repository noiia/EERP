'use server'
import type { PasswordPolicy } from '@eerp/core-front'
import { forwardedFor } from './bff'

/** The workspace password policy (Go's anonymous /auth/password_policy, #114),
 * for the live rule checklists. Null on any failure: the checklist then shows
 * the default rules and the server's 422 stays the gate. */
export async function getPasswordPolicy(): Promise<PasswordPolicy | null> {
  try {
    const res = await fetch(
      `${process.env.API_BASE}/api/v${process.env.API_VERSION ?? '1'}/auth/password_policy`,
      { cache: 'no-store', headers: await forwardedFor(), signal: AbortSignal.timeout(3000) },
    )
    return res.ok ? ((await res.json()) as PasswordPolicy) : null
  } catch {
    return null
  }
}
