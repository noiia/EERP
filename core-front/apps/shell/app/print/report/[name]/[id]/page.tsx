import { notFound } from 'next/navigation'
import type { CSSProperties } from 'react'
import {
  resolveReportChrome,
  ReportRenderer,
  reportCompanyFallbackFields,
  reportImageSources,
  reportTableRelations,
  translationRegistry,
  type ReportDescriptor,
  type ReportPageFormatRow,
} from '@eerp/core-front'
import { createServerApiClient, moduleRegistry, resolvePictureDataURL } from '@eerp/core-front/server'
import { resolveEffectiveLocale } from '@/lib/locale'
// Side-effect import: registers every discovered module's reports into the
// shared registry — the same manifest the catch-all route and the App Store
// page import.
import '@/generated/generated-modules'
// Side-effect import: registers every discovered module's translation
// catalogs (same manifest LocaleSync's client-side sync uses) — needed here
// so translationRegistry.locales() below reflects the real pool this build
// ships, not an empty registry.
import '@/generated/generated-translations'

// The pdf-service's ONE entry point (docs/adr/ADR-010, docs/roadmaps/
// pdf-reports.md Phase 2): a generic print target for ANY registered
// ReportDescriptor, resolved by NAME rather than the catch-all's path
// matching (a report has no on-screen route of its own).
//
// Deliberately carries NO requireAuth()/session check — per ADR-010 decision
// 4, this route is reachable only over an internal, trusted network path the
// core-signed URL controls. Authorization happens in Go (Phase 3's
// POST /api/v1/reports/:name/:id/pdf) BEFORE pdf-service ever requests this
// URL, not here. It sits outside /app, so none of the ERP chrome
// (app/app/layout.tsx) renders around it, and the root layout's own
// getIdentity() already degrades to an anonymous render with no cookie
// present, so this needs no special-casing there either.
//
// This route's OWN outbound call to Go still needs a Bearer token, though —
// Go authorizes every request unconditionally, network trust or not — and
// pdf-service's headless Chrome carries no session cookie to supply one.
// Phase 3 closes that gap: Go mints a short-lived, report-scoped access
// token (60s TTL) and embeds it as this URL's `?token=`, which
// createServerApiClient's tokenOverride param uses instead of the (absent)
// cookie. A missing/expired/invalid token surfaces as notFound() below, the
// same as a missing record — there's no user here to show an error to.
//
// Padding/colors/page-size/footer/address (docs/roadmaps/pdf-reports.md's
// Reports settings subsection) are resolved here, once, via the pure
// resolveReportChrome — global reports.layout defaults, overridden per field
// by a report_page_format row when descriptor.pageFormat names one. Neither
// read can turn a printable record into a 404: chrome is additive styling on
// top of ReportRenderer's own output, never required data.
//
// Being a plain async Server Component IS the `data-report-ready` guarantee:
// nothing below is returned to the caller until every await has resolved, so
// the marker's presence on the returned tree is never premature. page.test.tsx
// awaits the component and renders what it returns, ReportRenderer stubbed (its
// own tests are packages/core-front/src/views/report-renderer.test.tsx).

interface PrintReportPageProps {
  params: Promise<{ name: string; id: string }>
  searchParams: Promise<{ token?: string }>
}

export default async function PrintReportPage({ params, searchParams }: PrintReportPageProps) {
  const { name, id } = await params
  const { token } = await searchParams

  const descriptor = moduleRegistry.buildReportRegistry().get(name) as ReportDescriptor | undefined
  // An abstract report is a base to inherit from (e.g. core.default), never a document.
  if (!descriptor || descriptor.abstract) notFound()
  if (!token) notFound()

  const client = createServerApiClient(token)
  let record: Record<string, unknown> | null = null
  try {
    record = await client.get<Record<string, unknown>>(descriptor.entity, id)
  } catch {
    // A missing record or a denied read both surface as "nothing to print" —
    // there is no user here to show an error to, only a browser waiting on
    // data-report-ready that will now simply never appear (pdf-service's own
    // request timeout is the caller's backstop, see tools/pdf-service).
  }
  if (!record) notFound()

  // Picture-backed fields (docs/adr/ADR-011): `record[field]` is still the
  // raw boolean flag (true ⇔ a picture exists on that anchor) — resolve each
  // one declared by an `image` node into a `data:` URL now, inlined into the
  // HTML this Server Component returns, so pdf-service's headless Chrome
  // never needs its own auth to fetch the bytes at print time.
  for (const field of reportImageSources(descriptor)) {
    record[field] =
      record[field] === true
        ? await resolvePictureDataURL({ table: descriptor.entity, recordId: id, field }, token)
        : null
  }

  // Table rows that live in their own child table rather than an embedded
  // array field (e.g. sale.invoice's line items, now real sale_line rows —
  // see report-descriptor.ts's ReportTableNode.relation doc comment): fetch
  // them scoped to this record and assign onto record[source], the same
  // additive "resolve into the record object first" posture the picture
  // fields above already use. A failed fetch leaves an empty table rather
  // than turning a printable record into a 404.
  for (const { source, entity, inverseField } of reportTableRelations(descriptor)) {
    record[source] = await client
      // pageSize 100: same "large enough, no real pagination UI here" cap
      // relation-widgets.tsx's EMBED_PAGE_SIZE uses for embedded lists — a
      // printed document silently dropping lines past a default page_size
      // of 20 would be worse than a UI list truncating.
      .list<Record<string, unknown>>(entity, { filter: { [inverseField]: id }, pageSize: 100 })
      .catch(() => [])
  }

  // The printing user's active company profile — fetched once, unconditionally
  // (unlike before): it now backs BOTH the multi-company fallback below AND
  // the document header's own logo, so every report's header can show one
  // regardless of whether its descriptor declares any companyFallback field.
  const activeCompany = await client.getMyActiveCompany().catch(() => null)
  const company = activeCompany
    ? await client.get<Record<string, unknown>>('company', activeCompany.id).catch(() => null)
    : null

  // A `format: 'monetary'` field node (ReportRenderer) reads its currency
  // code off this SAME sibling-field convention `record[recordField]`
  // company-fallback already uses — currency is implicit, whichever company
  // issued the document (sale/module.go's own doc comment on why Invoice/
  // Quote carry no Currency column of their own anymore), so it's always the
  // active company's, never a per-record value to fall back FROM.
  record.currency = company?.currency ?? ''
  // Its digits (Settings → Formats): the PDF prints money rounded to them.
  record.currency_decimals = activeCompany?.currency_decimals ?? 2

  // Multi-company: fields opted into companyFallback (e.g. sale.invoice's
  // issuer_name/address/phone/email) fall back to the active company profile
  // when the record's own value is empty — never overwriting a value the
  // record actually has.
  if (company) {
    for (const { recordField, companyField } of reportCompanyFallbackFields(descriptor)) {
      if (!record[recordField]) record[recordField] = company[companyField] ?? ''
    }
  }

  // The header's own company picture (below) — same boolean/picture anchor
  // contract as any other picture field (ADR-011), just read directly off
  // the active company rather than a per-descriptor `image` node, since the
  // header isn't part of any report's own layout.
  // The letterhead header/footer print only for a report that asks for them
  // (ReportDescriptor.chrome — every report extending core.default does).
  const withHeader = descriptor.chrome?.header === true
  const withFooter = descriptor.chrome?.footer === true
  const companyLogo =
    withHeader && company?.logo === true
      ? await resolvePictureDataURL({ table: 'company', recordId: String(company.id), field: 'logo' }, token)
      : null

  // Effective chrome (docs/roadmaps/pdf-reports.md's Reports settings):
  // global footer/address, plus size/padding/colors/footer/address from the
  // named report_page_format row when the descriptor opts into one. Both
  // reads degrade to "no override" on any failure (missing permission, no
  // such format) — chrome is additive styling, never required data, so it
  // must never turn a printable record into a 404.
  const global = await client.getReportsLayout().catch(() => ({ footer: '', address: '' }))
  const format = descriptor.pageFormat
    ? await client
        .list<ReportPageFormatRow>('report_page_format', { filter: { name: descriptor.pageFormat } })
        .then((rows) => rows[0] ?? null)
        .catch(() => null)
    : null
  const chrome = resolveReportChrome(global, format)

  // Report text/table-column labels (ReportRenderer's `locale` prop) follow
  // the SAME preferred/default precedence every other server render uses
  // (resolveEffectiveLocale) — read off the report token's own identity
  // (getMyLocalePreferences, since there's no session cookie here) rather
  // than any query param, so a report always prints in the REQUESTING
  // user's own language. Additive, same posture as chrome/company above: a
  // failed read (or preferring the source language) prints the untranslated
  // source strings, never a 404.
  const preferences = await client.getMyLocalePreferences().catch(() => null)
  const locale = preferences
    ? resolveEffectiveLocale(
        preferences,
        translationRegistry.locales().map((info) => info.locale),
      )
    : null

  return (
    <div
      data-report-ready=""
      className="eerp-report-page"
      style={
        {
          '--eerp-report-text': chrome.colors.text,
          '--eerp-report-text-muted': chrome.colors.textMuted,
          '--eerp-report-border': chrome.colors.border,
          '--eerp-report-accent': chrome.colors.accent,
        } as CSSProperties
      }
    >
      {chrome.pageSizeCss && <style>{`@page { size: ${chrome.pageSizeCss}; }`}</style>}
      {withHeader && (chrome.address || companyLogo) && (
        <div className="eerp-report-chrome-header" style={{ padding: `0 ${chrome.paddingPx}px` }}>
          {chrome.address && <div className="eerp-report-chrome-address">{chrome.address}</div>}
          {companyLogo && <img className="eerp-report-chrome-logo" src={companyLogo} alt="Company logo" />}
        </div>
      )}
      <div className="eerp-report-content" style={{ padding: chrome.paddingPx }}>
        <ReportRenderer descriptor={descriptor} record={record} locale={locale} />
      </div>
      {withFooter && chrome.footer && <div className="eerp-report-chrome-footer">{chrome.footer}</div>}
    </div>
  )
}
