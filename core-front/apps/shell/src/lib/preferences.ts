'use server'
import { apiRequest } from '@eerp/core-front/server'
import type { LocalePreferences, NumberFormatPreference } from './locale'
import { attempt, type SaveResult } from './save-result'

// Server Actions for the language preferences. The browser never calls Go directly:
// these run server-side and hit the dedicated (non-CRUD) backend endpoints through
// the BFF request helper — GET/PUT /me/preferences is self-service (JWT-scoped to
// the caller), PUT /settings/i18n is the tenant default (permission-gated by Go,
// settings:i18n:write). Mutations return a result object instead of throwing:
// Next masks errors thrown inside Server Actions in production, so the envelope
// message would never reach the settings UI otherwise.

/**
 * Read the caller's language preferences (own choice + workspace default) in one
 * round-trip. Returns null when they cannot be read (expired session, backend
 * down): the UI then keeps the client-persisted locale instead of flashing back
 * to the source language.
 */
export async function getMyLocalePreferences(): Promise<LocalePreferences | null> {
  try {
    return await apiRequest<LocalePreferences>('GET', '/me/preferences')
  } catch {
    return null
  }
}

/**
 * Save the caller's display language: a locale tag, "source" to force the source
 * language, or null to inherit the workspace default.
 */
export async function setMyPreferredLocale(locale: string | null): Promise<SaveResult> {
  return attempt(
    () => apiRequest('PUT', '/me/preferences', { preferred_locale: locale }),
    'Could not save your language preference.',
  )
}

/** Save the caller's home menu tile order (module names, "settings" for the Settings
 * tile); an empty list restores module order. */
export async function setMyMenuOrder(order: string[]): Promise<SaveResult> {
  return attempt(
    () => apiRequest('PUT', '/me/preferences', { menu_order: order }),
    'The order could not be saved.',
  )
}

/**
 * Save the workspace default language (null = source language). Go authorizes:
 * callers without settings:i18n:write get the error envelope back as a message.
 */
export async function setDefaultLocale(locale: string | null): Promise<SaveResult> {
  return attempt(
    () => apiRequest('PUT', '/settings/i18n', { default_locale: locale }),
    'Could not save the workspace default language.',
  )
}

/**
 * Save the workspace number format (separators every numeric widget renders
 * with). Go authorizes: callers without settings:format:write get the error
 * envelope back as a message.
 */
export async function setWorkspaceNumberFormat(
  format: NumberFormatPreference,
): Promise<SaveResult> {
  return attempt(
    () => apiRequest('PUT', '/settings/format', format),
    'Could not save the workspace number format.',
  )
}

/** Save the workspace short date pattern (null = the locale's own). Same
 * settings:format:write permission as the number format. */
export async function setWorkspaceDateFormat(dateFormat: string | null): Promise<SaveResult> {
  return attempt(
    () => apiRequest('PUT', '/settings/format/date', { date_format: dateFormat }),
    'Could not save the workspace date format.',
  )
}

/**
 * Save the workspace's username display format — whether a `text/username`
 * field always renders with a leading "@". Go authorizes: callers without
 * settings:accounts:write get the error envelope back as a message.
 */
export async function setUsernameAtFormat(usernameAtFormat: boolean): Promise<SaveResult> {
  return attempt(
    () => apiRequest('PUT', '/settings/accounts', { username_at_format: usernameAtFormat }),
    'Could not save the workspace username format.',
  )
}

/** The workspace's per-currency decimals overrides (Settings → Formats); null when unreadable. */
export async function getCurrencyDecimals(): Promise<Record<string, number> | null> {
  try {
    const res = await apiRequest<{ decimals: Record<string, number> }>('GET', '/settings/format/currencies')
    return res.decimals ?? {}
  } catch {
    return null
  }
}

/** Replace the per-currency decimals overrides (settings:format:write; Go validates). */
export async function setCurrencyDecimals(decimals: Record<string, number>): Promise<SaveResult> {
  return attempt(
    () => apiRequest('PUT', '/settings/format/currencies', { decimals }),
    'Could not save the currency decimals.',
  )
}
