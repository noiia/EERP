import 'server-only'
import { cookies } from 'next/headers'
import { revalidateTag } from 'next/cache'
import { parseError } from './errors'
import type { EntityListOptions } from './list-options'
import type { GraphAggregateRequest, GraphAggregateRow } from './graph'
import type { AttachmentAnchor, AttachmentMeta } from './attachments-client'
import type { PictureAnchor, PictureMeta } from './pictures-client'
import type { ViewFieldsConfig } from './view-fields'
import type { ChatterVisibilityConfig } from './chatter-visibility'
import type { StatusBarConfig } from './status-bar-config'

export type { EntityListOptions } from './list-options'
export type { ViewFieldsConfig } from './view-fields'
export type { ChatterVisibilityConfig } from './chatter-visibility'
import {
  ACCESS_COOKIE,
  ACCESS_TTL_SECONDS,
  GO_REFRESH_COOKIE,
  REFRESH_COOKIE,
  REFRESH_TTL_SECONDS,
  parseSetCookie,
  sessionCookieOptions,
} from './session-cookies'

// The BFF data client. Runs SERVER-SIDE only (RSC, route handlers, Server Actions)
// — the browser never calls Go directly. Reads attach the Bearer token from the
// session cookie and join the Next Data Cache via fetch tags; writes revalidate the
// entity tag so the next server render reflects the mutation.
//
// On a 401 it refreshes the session exactly once and retries once. Refresh tokens
// are single-use (rotation), so a double refresh would trip theft detection — every
// concurrent 401 therefore shares ONE in-flight refresh. A failed refresh clears the
// cookie and signals session-expired; callers (the host) redirect to /login.
//
// That reactive refresh can only run from a Route Handler/Server Action — Next
// forbids writing cookies during a Server Component render, and `proxy.ts`
// (apps/shell — Next's "middleware" file convention, renamed) is the one place that
// runs ahead of every RSC render and CAN write cookies, so it proactively rotates the
// session before render whenever the access cookie is missing. A 401 that still
// reaches here from an RSC read (e.g. Go revoked the token mid-window) fails closed
// instead of refreshing: spending Go's single-use refresh token without being able to
// persist the rotated cookie would silently brick the next real refresh attempt,
// which is worse than surfacing this one 401.

function baseUrl(): string {
  const apiBase = process.env.API_BASE
  if (!apiBase) throw new Error('API_BASE is not set — the server cannot reach the backend')
  const version = process.env.API_VERSION ?? '1'
  return `${apiBase}/api/v${version}`
}

type SessionExpiredHandler = () => void | Promise<void>
let sessionExpiredHandler: SessionExpiredHandler | null = null

/** Register what happens when the session can't be refreshed (host wires a redirect). */
export function onSessionExpired(handler: SessionExpiredHandler | null): void {
  sessionExpiredHandler = handler
}

// True once cookies() confirms we're in a Route Handler/Server Action/middleware
// (writes allowed) rather than a Server Component render (writes forbidden). Probed
// via a throwaway delete rather than checked structurally — Next exposes no public
// API for "can I write cookies right now," only the thrown error on an actual attempt.
async function canWriteCookies(store: Awaited<ReturnType<typeof cookies>>): Promise<boolean> {
  try {
    store.delete('__eerp_cookie_probe')
    return true
  } catch (err) {
    if (err instanceof Error && err.message.includes('Cookies can only be modified')) return false
    throw err
  }
}

// Shared across all callers in the process: a single refresh round-trip absorbs
// every concurrent 401. Reset once settled so a later expiry can refresh again.
let inflightRefresh: Promise<boolean> | null = null

function refreshSession(): Promise<boolean> {
  if (!inflightRefresh) {
    inflightRefresh = (async (): Promise<boolean> => {
      const store = await cookies()
      const refreshToken = store.get(REFRESH_COOKIE)?.value
      if (!refreshToken) return false

      const res = await fetch(`${baseUrl()}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: refreshToken }),
        cache: 'no-store',
      })
      if (!res.ok) return false

      const data: unknown = await res.json().catch(() => null)
      const { access_token: accessToken, expires_in: expiresIn } =
        (data as { access_token?: unknown; expires_in?: unknown } | null) ?? {}
      if (typeof accessToken !== 'string') return false

      store.set(
        ACCESS_COOKIE,
        accessToken,
        sessionCookieOptions(typeof expiresIn === 'number' ? expiresIn : ACCESS_TTL_SECONDS),
      )
      // Go rotates the refresh token via a Set-Cookie header, not the JSON body.
      const rotated = parseSetCookie(res.headers, GO_REFRESH_COOKIE)
      if (rotated) {
        store.set(REFRESH_COOKIE, rotated, sessionCookieOptions(REFRESH_TTL_SECONDS))
      }
      return true
    })().finally(() => {
      inflightRefresh = null
    })
  }
  return inflightRefresh
}

async function clearSession(): Promise<void> {
  const store = await cookies()
  store.delete(ACCESS_COOKIE)
  store.delete(REFRESH_COOKIE)
  if (sessionExpiredHandler) await sessionExpiredHandler()
}

// Next 16's revalidateTag requires a cache-life profile alongside the tag. The tag
// is purged on every mutation regardless of profile; 'max' is the documented named
// profile applied to whatever repopulates the entry on the next server render.
const REVALIDATE_PROFILE = 'max'

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE'

// tags: the Data Cache tags for a GET, or null to force no-store — per-user and
// per-tenant responses must never land in the shared cache. tokenOverride bypasses
// the session cookie entirely (see fetchWithRefresh's own doc comment on why).
async function authedFetch(
  method: Method,
  path: string,
  tags: string[] | null,
  body?: unknown,
  tokenOverride?: string,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  const token = tokenOverride ?? (await cookies()).get(ACCESS_COOKIE)?.value
  const headers: Record<string, string> = { ...extraHeaders }
  if (token) headers.Authorization = `Bearer ${token}`

  const init: RequestInit & { next?: { tags: string[] } } = { method, headers }
  // Tag check instead of instanceof: the FormData parsed from an incoming Request
  // (undici) and the ambient global are different constructors under test runners.
  if (Object.prototype.toString.call(body) === '[object FormData]') {
    // Multipart passthrough (picture uploads): fetch derives the boundary-carrying
    // Content-Type itself — setting one manually would corrupt the body.
    init.body = body as FormData
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    init.body = JSON.stringify(body)
  }
  // Tagged GETs participate in the Data Cache (revalidated by mutations); everything
  // else — mutations and untagged session-scoped reads — never caches.
  if (method === 'GET' && tags) init.next = { tags }
  else init.cache = 'no-store'

  return fetch(`${baseUrl()}${path}`, init)
}

// The session-semantics core shared by every Go call: Bearer from the cookie,
// refresh-once on 401, clear-and-throw when the refresh doesn't stick. Returns
// the (possibly non-OK) response so callers decide how to read the body — JSON
// (request) or a raw stream (streamPicture).
async function fetchWithRefresh(
  method: Method,
  path: string,
  tags: string[] | null,
  body?: unknown,
  tokenOverride?: string,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  let res = await authedFetch(method, path, tags, body, tokenOverride, extraHeaders)

  if (res.status === 401) {
    if (tokenOverride) {
      // A caller-supplied token (e.g. the PDF print route's short-lived,
      // query-param token — docs/adr/ADR-010) has no session cookie behind
      // it and no refresh token to rotate. A 401 here means the token is
      // simply invalid/expired — fail closed instead of touching any of the
      // cookie-refresh machinery below, which doesn't apply to it.
      throw await parseError(res)
    }
    if (!(await canWriteCookies(await cookies()))) {
      // RSC render: middleware already had its one legal chance to refresh ahead of
      // this request. Refreshing again here could spend Go's single-use refresh
      // token with no way to persist the rotation — fail closed instead of crashing
      // or silently bricking the next real refresh.
      throw await parseError(res)
    }
    const refreshed = await refreshSession()
    if (refreshed) res = await authedFetch(method, path, tags, body, undefined, extraHeaders)
    if (res.status === 401) {
      await clearSession()
      throw await parseError(res)
    }
  }
  return res
}

async function request<T>(
  method: Method,
  path: string,
  tags: string[] | null,
  body?: unknown,
  tokenOverride?: string,
  extraHeaders?: Record<string, string>,
): Promise<T> {
  const res = await fetchWithRefresh(method, path, tags, body, tokenOverride, extraHeaders)

  if (!res.ok) throw await parseError(res)
  if (res.status === 204) return undefined as T

  const text = await res.text()
  return (text ? (JSON.parse(text) as T) : (undefined as T))
}

/** Shared by listQuery and the distinct=<column> query string — every
 * filter/search/in/range param the generic list endpoint accepts. */
function appendListParams(params: URLSearchParams, options?: EntityListOptions): void {
  if (!options) return
  for (const [col, value] of Object.entries(options.filter ?? {})) {
    params.set(`filter[${col}]`, value)
  }
  for (const [col, value] of Object.entries(options.search ?? {})) {
    params.set(`search[${col}]`, value)
  }
  for (const [col, values] of Object.entries(options.in ?? {})) {
    params.set(`in[${col}]`, values.join(','))
  }
  for (const [col, values] of Object.entries(options.nin ?? {})) {
    params.set(`nin[${col}]`, values.join(','))
  }
  for (const [prefix, m] of [
    ['gt', options.gt],
    ['gte', options.gte],
    ['lt', options.lt],
    ['lte', options.lte],
    ['near', options.near],
    ['within', options.within],
    ['covers', options.covers],
    ['inside', options.inside],
  ] as const) {
    for (const [col, value] of Object.entries(m ?? {})) {
      params.set(`${prefix}[${col}]`, value)
    }
  }
  for (const col of options.empty ?? []) params.set(`empty[${col}]`, '1')
  if (options.order) params.set('order', options.order)
  if (options.page) params.set('page', String(options.page))
  if (options.pageSize) params.set('page_size', String(options.pageSize))
}

function listQuery(options?: EntityListOptions): string {
  const params = new URLSearchParams()
  appendListParams(params, options)
  const qs = params.toString()
  return qs ? `?${qs}` : ''
}

function aggregateQuery(req: GraphAggregateRequest, options?: EntityListOptions): string {
  const params = new URLSearchParams()
  params.set('aggregate', req.aggregate)
  if (req.value) params.set('value', req.value)
  if (req.x) params.set('x', req.x)
  if (req.bucket) params.set('bucket', req.bucket)
  if (req.group) params.set('group', req.group)
  // Paging is meaningless for an aggregate — every matching row counts.
  appendListParams(params, options ? { ...options, page: undefined, pageSize: undefined } : undefined)
  return `?${params.toString()}`
}

function distinctQuery(column: string, options?: EntityListOptions): string {
  const params = new URLSearchParams()
  params.set('distinct', column)
  appendListParams(params, options)
  return `?${params.toString()}`
}

export interface ServerApiClient {
  list<T>(entity: string, options?: EntityListOptions): Promise<T[]>
  get<T>(entity: string, id: string): Promise<T>
  create<T>(entity: string, body: unknown): Promise<T>
  update<T>(entity: string, id: string, body: unknown): Promise<T>
  /** Soft delete by default (ADR-003) — archives the record server-side. */
  remove(entity: string, id: string): Promise<void>
  /** Undoes a SOFT delete via Go's generic `POST /:id/restore` — returns the
   * restored record. */
  restore<T>(entity: string, id: string): Promise<T>
  /** A record's workflow step — `POST /{entity}/{id}/{action}` — revalidating
   * the entity's tag plus every `revalidate` one. */
  action<T>(entity: string, id: string, action: string, body?: unknown, revalidate?: string[]): Promise<T>
  /**
   * entity's Kanban status field / Calendar date field, as configured from
   * Settings -> Views (docs/roadmaps/list-view-modes.md, ADR-006). Never
   * cached (tenant-wide settings, like preferences) — always a fresh read.
   */
  getViewFields(entity: string): Promise<ViewFieldsConfig>
  /**
   * entity's form chatter-panel visibility override, as configured from
   * Settings -> Apps -> :module ("Form chatter panel" row). Never cached,
   * same posture as getViewFields.
   */
  getChatterVisibility(entity: string): Promise<ChatterVisibilityConfig>
  /**
   * entity's form status-breadcrumb override (field + steps), as configured
   * from Settings -> Apps -> :module. Never cached, same posture as
   * getChatterVisibility.
   */
  getStatusBarConfig(entity: string): Promise<StatusBarConfig>
  /** A form's context: GET `path` (ViewDescriptor.formContext), never cached. */
  getFormContext(path: string): Promise<Record<string, unknown>>
  /**
   * A boolean/picture widget's configured box size, either the workspace-wide
   * Base default (module: 'base') or one specific app's own override
   * (Settings -> Apps) — `null` when unset at that level. Never cached, same
   * posture as getViewFields.
   */
  getPictureSize(module: string): Promise<{ width: number; height: number } | null>
  /**
   * The workspace-wide PDF report letterhead (Settings -> Global settings ->
   * Reports) — footer/address text stamped on every generated report unless
   * a report_page_format row overrides it (report-chrome.ts). Never cached,
   * same posture as getViewFields/getPictureSize; empty strings when unset.
   */
  getReportsLayout(): Promise<{ footer: string; address: string }>
  /**
   * The caller's active company (multi-company) — its id/name only (the
   * `/me/preferences` response shape), never null once ResolveActive has
   * bootstrapped one server-side; only absent if this read itself failed.
   * Never cached, same posture as getReportsLayout.
   */
  getMyActiveCompany(): Promise<{ id: string; name: string; currency_decimals?: number } | null>
  /**
   * The caller's language preferences — same `/me/preferences` response as
   * getMyActiveCompany, just the preferred_locale/default_locale pair
   * instead. The print route (apps/shell/app/print/report) is the one
   * caller: it has no session cookie to resolve a locale from (see
   * createServerApiClient's own doc comment on tokenOverride), so it reads
   * this off the SAME short-lived report token every other print-route read
   * already uses, then resolves the effective locale itself (same
   * resolveEffectiveLocale precedence every other server render uses) before
   * handing it to ReportRenderer.
   */
  getMyLocalePreferences(): Promise<{ preferred_locale: string | null; default_locale: string | null }>
  /**
   * Like list(), but also returns Go's `total` row count — the tree view's
   * loader uses this (not list()) so Graph mode's aggregate widgets (Phase 5,
   * docs/roadmaps/list-view-modes.md) can tell a full fetch from a
   * page_size-truncated one, without a second request.
   */
  listWithTotal<T>(entity: string, options?: EntityListOptions): Promise<{ records: T[]; total: number; totalEstimated?: true }>
  /**
   * The search bar's group-by section (docs/adr/ADR-014-search-filter-bar.md):
   * every distinct value of column (+ row count) among rows matching options'
   * filters, server-computed over the FULL dataset — never the client's
   * already-fetched page. Reuses the ordinary list endpoint's own
   * filter/search/in/range params and group-gating check (?distinct=column
   * rather than a new route, so no new auto-derived permission is needed).
   */
  distinctValues(
    entity: string,
    column: string,
    options?: EntityListOptions,
  ): Promise<{ value: string; total: number }[]>
  /** Graph server-side aggregation over every row matching options' filters
   * (ADR-023) — same route/permission as the list, like distinctValues. */
  aggregate(entity: string, req: GraphAggregateRequest, options?: EntityListOptions): Promise<GraphAggregateRow[]>
}

class ServerApiClientImpl implements ServerApiClient {
  // tokenOverride, when set, is used for EVERY call this instance makes instead
  // of the session cookie — see createServerApiClient's doc comment.
  constructor(private readonly tokenOverride?: string) {}

  // Go's ORM server mounts list/create at `/{entity}` (no trailing slash) and the
  // rest at `/{entity}/{id}`. List returns a paginated envelope { data, total, ... };
  // single-record endpoints return the record object directly.
  async list<T>(entity: string, options?: EntityListOptions): Promise<T[]> {
    const { records } = await this.listWithTotal<T>(entity, options)
    return records
  }

  async listWithTotal<T>(
    entity: string,
    options?: EntityListOptions,
  ): Promise<{ records: T[]; total: number; totalEstimated?: true }> {
    // Filtered variants cache under their own URL key but share the entity tag,
    // so every mutation of the entity revalidates them too.
    const body = await request<unknown>(
      'GET',
      `/${entity}${listQuery(options)}`,
      [entity],
      undefined,
      this.tokenOverride,
    )
    if (Array.isArray(body)) return { records: body as T[], total: body.length }
    const envelope = body as { data?: unknown; total?: unknown; total_estimated?: unknown } | null
    const data = envelope?.data
    const records = Array.isArray(data) ? (data as T[]) : []
    // A bare-array response (no envelope) has no `total` — records.length is
    // the only honest answer, same as the paginated envelope's own total
    // being exactly what Go counted server-side.
    const total = typeof envelope?.total === 'number' ? envelope.total : records.length
    return envelope?.total_estimated === true ? { records, total, totalEstimated: true } : { records, total }
  }

  async distinctValues(
    entity: string,
    column: string,
    options?: EntityListOptions,
  ): Promise<{ value: string; total: number }[]> {
    const body = await request<{ values?: { value: string; total: number }[] }>(
      'GET',
      `/${entity}${distinctQuery(column, options)}`,
      [entity],
      undefined,
      this.tokenOverride,
    )
    return body.values ?? []
  }

  async aggregate(
    entity: string,
    req: GraphAggregateRequest,
    options?: EntityListOptions,
  ): Promise<GraphAggregateRow[]> {
    const body = await request<{ groups?: GraphAggregateRow[] }>(
      'GET',
      `/${entity}${aggregateQuery(req, options)}`,
      [entity],
      undefined,
      this.tokenOverride,
    )
    return body.groups ?? []
  }

  get<T>(entity: string, id: string): Promise<T> {
    return request<T>('GET', `/${entity}/${id}`, [entity], undefined, this.tokenOverride)
  }

  async create<T>(entity: string, body: unknown): Promise<T> {
    const created = await request<T>('POST', `/${entity}`, [entity], body, this.tokenOverride)
    revalidateTag(entity, REVALIDATE_PROFILE)
    return created
  }

  async update<T>(entity: string, id: string, body: unknown): Promise<T> {
    const updated = await request<T>('PUT', `/${entity}/${id}`, [entity], body, this.tokenOverride)
    revalidateTag(entity, REVALIDATE_PROFILE)
    return updated
  }

  async remove(entity: string, id: string): Promise<void> {
    await request<void>('DELETE', `/${entity}/${id}`, [entity], undefined, this.tokenOverride)
    revalidateTag(entity, REVALIDATE_PROFILE)
  }

  /** Undoes a SOFT delete — Go's generic CRUD mounts `POST /:id/restore` for
   * every soft-deletable table (`core/orm/server`'s own route, 404 for a
   * table that isn't). Returns the restored record so a caller (the undo
   * toast's onRecover) can put it straight back into local state instead of
   * re-fetching. */
  async restore<T>(entity: string, id: string): Promise<T> {
    const restored = await request<T>(
      'POST',
      `/${entity}/${id}/restore`,
      [entity],
      undefined,
      this.tokenOverride,
    )
    revalidateTag(entity, REVALIDATE_PROFILE)
    return restored
  }

  async action<T>(entity: string, id: string, action: string, body?: unknown, revalidate: string[] = []): Promise<T> {
    const out = await request<T>(
      'POST',
      `/${entity}/${id}/${encodeURIComponent(action)}`,
      [entity],
      body,
      this.tokenOverride,
    )
    for (const tag of [entity, ...revalidate]) revalidateTag(tag, REVALIDATE_PROFILE)
    return out
  }

  async getViewFields(entity: string): Promise<ViewFieldsConfig> {
    const raw = await request<{
      kanban_status_field: string | null
      calendar_date_field: string | null
      enable_graphs: boolean | null
      gantt_start_field?: string | null
      gantt_end_field?: string | null
    }>('GET', `/settings/views/${entity}/fields`, null, undefined, this.tokenOverride)
    return {
      kanbanStatusField: raw.kanban_status_field ?? null,
      calendarDateField: raw.calendar_date_field ?? null,
      enableGraphs: raw.enable_graphs ?? null,
      ganttStartField: raw.gantt_start_field ?? null,
      ganttEndField: raw.gantt_end_field ?? null,
    }
  }

  async getChatterVisibility(entity: string): Promise<ChatterVisibilityConfig> {
    const raw = await request<{ enabled: boolean | null }>(
      'GET',
      `/settings/views/${entity}/chatter`,
      null,
      undefined,
      this.tokenOverride,
    )
    return { enabled: raw.enabled ?? null }
  }

  async getFormContext(path: string): Promise<Record<string, unknown>> {
    const raw = await request<unknown>('GET', path.startsWith('/') ? path : `/${path}`, null, undefined, this.tokenOverride)
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  }

  async getStatusBarConfig(entity: string): Promise<StatusBarConfig> {
    const raw = await request<{ field: string | null; steps: string[] | null }>(
      'GET',
      `/settings/views/${entity}/status_bar`,
      null,
      undefined,
      this.tokenOverride,
    )
    return { field: raw.field ?? null, steps: raw.steps ?? null }
  }

  async getPictureSize(module: string): Promise<{ width: number; height: number } | null> {
    const raw = await request<{ size: { width: number; height: number } | null }>(
      'GET',
      `/settings/apps/${module}/picture-size`,
      null,
      undefined,
      this.tokenOverride,
    )
    return raw.size ?? null
  }

  getReportsLayout(): Promise<{ footer: string; address: string }> {
    return request<{ footer: string; address: string }>(
      'GET',
      '/settings/reports/layout',
      null,
      undefined,
      this.tokenOverride,
    )
  }

  async getMyActiveCompany(): Promise<{ id: string; name: string; currency_decimals?: number } | null> {
    const raw = await request<{ active_company: { id: string; name: string; currency_decimals?: number } | null }>(
      'GET',
      '/me/preferences',
      null,
      undefined,
      this.tokenOverride,
    )
    return raw.active_company ?? null
  }

  async getMyLocalePreferences(): Promise<{ preferred_locale: string | null; default_locale: string | null }> {
    const raw = await request<{ preferred_locale: string | null; default_locale: string | null }>(
      'GET',
      '/me/preferences',
      null,
      undefined,
      this.tokenOverride,
    )
    return { preferred_locale: raw.preferred_locale ?? null, default_locale: raw.default_locale ?? null }
  }
}

/** Construct a request-scoped client bound to the current session cookie. */
/**
 * Construct a request-scoped client. With no argument it's bound to the
 * current session cookie (every existing call site). Pass an explicit
 * `tokenOverride` for a request that has no session cookie at all — the ONE
 * current caller is the PDF print route (docs/adr/ADR-010), reading a
 * short-lived token Go minted into the URL's `?token=` query param, since a
 * Server Component render cannot write cookies and pdf-service's headless
 * Chrome carries no browser session to begin with. An overridden client
 * never refreshes on 401 (see fetchWithRefresh) — there is no refresh token
 * behind a scoped token, so a 401 just fails.
 */
export function createServerApiClient(tokenOverride?: string): ServerApiClient {
  return new ServerApiClientImpl(tokenOverride)
}

/**
 * Authed request to a non-entity backend endpoint (self-service preferences, tenant
 * settings — anything with a dedicated handler instead of the generic CRUD surface).
 * Shares the entity client's session semantics (Bearer from the cookie, refresh-once
 * on 401, ApiError on failure) but always bypasses the Data Cache: these responses
 * are per-user or per-tenant, so a shared cache entry would leak state across
 * sessions. `path` is relative to the versioned API base (e.g. "/me/preferences").
 */
export function apiRequest<T>(
  method: Method,
  path: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Promise<T> {
  return request<T>(method, path, null, body, undefined, extraHeaders)
}

// ── Picture service (Go side of the BFF proxy) ───────────────────────────────
// The /api/pictures BFF route handlers call these; the browser-facing half
// (what widgets use) is src/api/pictures-client.ts on the client barrel.
// Binary, per-tenant content — never cached, so every call bypasses the Data
// Cache the way apiRequest does.

/**
 * Forward a multipart upload to Go. `form` carries table_name / record_id /
 * field plus the `file` part — the BFF route passes the browser's FormData
 * through untouched.
 */
export async function uploadPicture(form: FormData): Promise<PictureMeta> {
  const res = await fetchWithRefresh('POST', '/pictures', null, form)
  if (!res.ok) throw await parseError(res)
  return (await res.json()) as PictureMeta
}

/**
 * Resolve an anchor to its picture metadata; null when the field has none.
 * `tokenOverride` lets the PDF print route (no session cookie, see
 * `createServerApiClient`'s doc comment) resolve pictures the same way it
 * resolves the record itself — every other caller (the BFF route handlers)
 * omits it and rides the normal session-cookie/refresh path.
 */
export async function findPicture(anchor: PictureAnchor, tokenOverride?: string): Promise<PictureMeta | null> {
  const query = new URLSearchParams({
    table: anchor.table,
    record: anchor.recordId,
    field: anchor.field,
  })
  const res = await fetchWithRefresh('GET', `/pictures?${query}`, null, undefined, tokenOverride)
  if (res.status === 404) return null
  if (!res.ok) throw await parseError(res)
  return (await res.json()) as PictureMeta
}

/**
 * Fetch a picture's bytes from Go. Returns the raw Response so the BFF route
 * can stream body + content type back to the browser without buffering.
 * `tokenOverride`: see findPicture.
 */
export async function streamPicture(id: string, tokenOverride?: string): Promise<Response> {
  const res = await fetchWithRefresh('GET', `/pictures/${id}`, null, undefined, tokenOverride)
  if (!res.ok) throw await parseError(res)
  return res
}

/** A user's avatar from Go (404 when none); the raw Response, like streamPicture. */
export async function streamAvatar(userId: string): Promise<Response> {
  const res = await fetchWithRefresh('GET', `/avatars/${encodeURIComponent(userId)}`, null)
  if (!res.ok) throw await parseError(res)
  return res
}

/**
 * Resolve a picture anchor straight to a `data:` URL, or null when the field
 * has no picture — the print route's own need (docs/adr/ADR-011): a
 * ReportImageNode's value must be usable as an `<img src>` by the time
 * pdf-service's headless Chrome navigates to the print page, which carries
 * no session of its own to fetch a `/pictures/:id` URL live. Inlining the
 * bytes at render time sidesteps that entirely — no extra auth plumbing for
 * Chrome, no separate network round trip during the print.
 */
export async function resolvePictureDataURL(anchor: PictureAnchor, tokenOverride?: string): Promise<string | null> {
  const meta = await findPicture(anchor, tokenOverride)
  if (!meta) return null
  const res = await streamPicture(meta.id, tokenOverride)
  const bytes = Buffer.from(await res.arrayBuffer())
  return `data:${meta.mime};base64,${bytes.toString('base64')}`
}

export async function deletePicture(id: string): Promise<void> {
  const res = await fetchWithRefresh('DELETE', `/pictures/${id}`, null)
  if (!res.ok) throw await parseError(res)
}

// ── Attachments (internal/attachments — the non-image sibling of pictures) ────

/** Forward a multipart upload to Go — same shape as uploadPicture. */
export async function uploadAttachment(form: FormData): Promise<AttachmentMeta> {
  const res = await fetchWithRefresh('POST', '/attachments', null, form)
  if (!res.ok) throw await parseError(res)
  return (await res.json()) as AttachmentMeta
}

/** Resolve an anchor to its attachment metadata; null when the field has none. */
export async function findAttachment(anchor: AttachmentAnchor): Promise<AttachmentMeta | null> {
  const query = new URLSearchParams({
    table: anchor.table,
    record: anchor.recordId,
    field: anchor.field,
  })
  const res = await fetchWithRefresh('GET', `/attachments?${query}`, null)
  if (res.status === 404) return null
  if (!res.ok) throw await parseError(res)
  return (await res.json()) as AttachmentMeta
}

/**
 * Fetch an attachment's bytes from Go. Returns the raw Response so the BFF
 * route can stream body + content type + Content-Disposition back to the
 * browser without buffering — same shape as streamPicture.
 */
export async function streamAttachment(id: string): Promise<Response> {
  const res = await fetchWithRefresh('GET', `/attachments/${id}`, null)
  if (!res.ok) throw await parseError(res)
  return res
}

/**
 * Teams BFF passthrough: forwards one call to /api/v1/teams<path> and returns the
 * raw Response even when not OK, so the route relays Go's status, error envelope,
 * streams and Content-Disposition untouched. Only a failed session refresh throws.
 */
export async function proxyTeams(method: Method, path: string, body?: unknown): Promise<Response> {
  return fetchWithRefresh(method, `/teams${path}`, null, body)
}

/**
 * POS BFF passthrough: forwards one call to /api/v1/pos<path> (bootstrap, sync,
 * card payments, archive download) and returns the raw Response even when not OK,
 * so the till can read Go's error envelope and status. Only a failed refresh throws.
 */
export async function proxyPos(method: Method, path: string, body?: unknown): Promise<Response> {
  return fetchWithRefresh(method, `/pos${path}`, null, body)
}

/** Authenticated editor configuration only; storage callbacks never use an ERP cookie. */
export async function officeSession(source: string, id: string, lang: string): Promise<Response> {
  return fetchWithRefresh(
    'GET',
    `/office/${encodeURIComponent(source)}/${encodeURIComponent(id)}/session?${new URLSearchParams({ lang })}`,
    null,
  )
}

/**
 * Project plan exchange BFF passthrough (ADR-042): forwards one call to
 * /api/v1<path> — path is `/<scopeEntity>/<id>/exchange/<format>/<action>` — and
 * returns the raw Response even when not OK, so the route relays Go's status,
 * error envelope, the export stream and its Content-Disposition untouched. The
 * export is a download and the preview/apply are uploads, so nothing here reads
 * or buffers a body. Only a failed session refresh throws.
 */
export async function proxyExchange(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Response> {
  return fetchWithRefresh(method, path, null, body)
}

export async function deleteAttachment(id: string): Promise<void> {
  const res = await fetchWithRefresh('DELETE', `/attachments/${id}`, null)
  if (!res.ok) throw await parseError(res)
}

// ── Cron (docs/adr/ADR-016-cron-scheduler.md) ────────────────────────────────

/**
 * Fetch a cron_history run's log file from Go. Returns the raw Response so
 * the BFF route can stream body + content type back to the browser without
 * buffering — same shape as streamPicture/streamReportPDF.
 */
export async function streamCronHistoryLog(id: string): Promise<Response> {
  const res = await fetchWithRefresh('GET', `/cron_history/${id}/log`, null)
  if (!res.ok) throw await parseError(res)
  return res
}

// ── PDF reports (Go side of the BFF proxy) ───────────────────────────────────
// The /api/reports BFF route handlers call these (docs/adr/ADR-010,
// docs/roadmaps/pdf-reports.md Phase 4) — the same session-cookie path every
// other write in this file uses; NOT the tokenOverride path, which is the
// PRINT ROUTE's own separate, unauthenticated-by-cookie call back to Go.

/**
 * Trigger report generation. Go's response carries ITS OWN download_url (a
 * Go API path, `/api/v1/reports/pdf?key=...`) — translated here to this
 * BFF's own proxy path so the browser is handed something it can actually
 * reach without an Authorization header of its own.
 */
export async function generateReportPDF(name: string, recordId: string): Promise<{ downloadURL: string }> {
  const res = await fetchWithRefresh(
    'POST',
    `/reports/${encodeURIComponent(name)}/${encodeURIComponent(recordId)}/pdf`,
    null,
  )
  if (!res.ok) throw await parseError(res)
  const body = (await res.json()) as { download_url: string }
  const key = new URL(body.download_url, 'http://internal').searchParams.get('key') ?? ''
  return { downloadURL: `/api/reports/pdf?key=${encodeURIComponent(key)}` }
}

/**
 * Fetch a generated report's bytes from Go. Returns the raw Response so the
 * BFF route can stream body + content type back to the browser without
 * buffering — same shape as streamPicture.
 */
export async function streamReportPDF(key: string): Promise<Response> {
  const res = await fetchWithRefresh('GET', `/reports/pdf?key=${encodeURIComponent(key)}`, null)
  if (!res.ok) throw await parseError(res)
  return res
}

/**
 * One recorded report PDF — what a chatter "report" entry shows. Go checks
 * report:<name>:read and the record's visibility; `download` asks for an
 * attachment Content-Disposition instead of inline.
 */
export async function streamReportOutput(id: string, download: boolean): Promise<Response> {
  const res = await fetchWithRefresh(
    'GET',
    `/reports/outputs/${encodeURIComponent(id)}${download ? '?download=1' : ''}`,
    null,
  )
  if (!res.ok) throw await parseError(res)
  return res
}
