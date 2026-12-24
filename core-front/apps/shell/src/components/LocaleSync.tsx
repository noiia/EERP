'use client'
import { useEffect } from 'react'
import {
  translationRegistry,
  useAccountsStore,
  useCompanyStore,
  useFormatStore,
  useI18nStore,
  useUnitStore,
} from '@eerp/core-front'
import { resolveEffectiveLocale, type LocalePreferences } from '@/lib/locale'
// Catalogs register as an import side effect; importing here guarantees the pool is
// populated before the sync validates the server preference against it.
import '@/generated/generated-translations'

// Applies the server-owned preferences fetched by the root layout to the client
// mirrors on load: the language (per-user choice + workspace default → useI18nStore)
// and the workspace number format (→ useFormatStore). The server is the source of
// truth — the stores are client mirrors, kept for instant rendering and as the
// fallback while logged out or when the read failed (preferences === null). A locale
// arriving from the server is auto-enabled so it is selectable in the settings UIs
// even on a browser that never "added" it.
export function LocaleSync({ preferences }: { preferences: LocalePreferences | null }) {
  useEffect(() => {
    if (!preferences) return
    const pool = translationRegistry.locales().map((info) => info.locale)
    const effective = resolveEffectiveLocale(preferences, pool)
    const { locale, addLocale, setLocale } = useI18nStore.getState()
    if (effective) addLocale(effective)
    if (locale !== effective) setLocale(effective)

    // null format = the workspace never set one: keep the mirror (built-in default
    // or the last synced value) instead of clobbering it.
    if (preferences.number_format) {
      useFormatStore.getState().setNumberFormat({
        decimalSeparator: preferences.number_format.decimal_separator,
        thousandsSeparator: preferences.number_format.thousands_separator,
      })
    }

    // Present = the server answered (null = no workspace pattern): mirror it.
    if (preferences.date_format !== undefined) {
      useFormatStore.getState().setDateFormat(preferences.date_format)
    }

    // Same reasoning as number_format above: an absent active_company (the
    // read itself failed upstream) keeps the mirror's last-known value
    // instead of clobbering it with an empty currency.
    if (preferences.active_company) {
      useCompanyStore.getState().setCurrency(
        preferences.active_company.currency,
        preferences.active_company.currency_decimals,
      )
    }

    if (preferences.unit_system) useUnitStore.getState().setSystem(preferences.unit_system)

    useAccountsStore.getState().setUsernameAtFormat(Boolean(preferences.username_at_format))
  }, [preferences])
  return null
}
