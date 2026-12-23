'use client'
import type { EntityListOptions } from '../api/list-options'
import { createOpsContext } from './ops-context'
import type { Point } from './diagram/collide'

// How relation widgets reach OTHER entities' data. Kept apart from EntityActions on
// purpose: those are the view's own entity, pre-bound; these are entity-generic, for
// the entities relation fields point at. See ops-context.tsx for the shared wiring
// contract (host provides bound Server Actions once; null with no provider is inert).

/** Related records are opaque to the engine beyond their id. */
export interface RelationRecord {
  id: string
  [key: string]: unknown
}

/** A free-text box the user drew on their diagram (its position is in `positions`
 * under its id), linked to the boxes whose ids are in `links`. */
export interface DiagramNote {
  id: string
  text: string
  links: string[]
}

/** A user's own saved WBS/PERT arrangement: box positions, folded node ids and notes. */
export interface ViewLayout {
  positions: Record<string, Point>
  folded: string[]
  notes?: DiagramNote[]
}

export interface RelationOps {
  list: (entity: string, options?: EntityListOptions) => Promise<RelationRecord[]>
  get: (entity: string, id: string) => Promise<RelationRecord>
  /** Junction-row creation (m2m link). Go re-authorizes the POST per route. */
  create: (entity: string, body: Record<string, unknown>) => Promise<RelationRecord>
  /** Junction-row removal (m2m unlink). */
  remove: (entity: string, id: string) => Promise<void>
  /**
   * Edit one related record — a one2many row double-clicked in its embedded
   * table opens the creation wizard on it. Optional, fail-open: without it,
   * rows stay read-only.
   */
  update?: (entity: string, id: string, body: Record<string, unknown>) => Promise<RelationRecord>
  /**
   * The search bar's group-by section (docs/adr/ADR-014-search-filter-bar.md):
   * every distinct value of column (+ count) among rows matching options'
   * filters. Optional and fail-open (undefined, not a rejected promise) for
   * a host that hasn't wired the Server Action yet — same posture the
   * field-level group-gating client mirror takes.
   */
  distinctValues?: (
    entity: string,
    column: string,
    options?: EntityListOptions,
  ) => Promise<{ value: string; total: number }[]>
  /**
   * One page of records plus the total over EVERY row matching options'
   * filters — what list/kanban/calendar counts and server-side paging read.
   * Optional, same fail-open posture as distinctValues: without it, views
   * fall back to the records the page was seeded with.
   */
  listPage?: (entity: string, options?: EntityListOptions) => Promise<{ records: RelationRecord[]; total: number; totalEstimated?: true }>
  getViewLayout?: (entity: string, mode: 'wbs' | 'pert') => Promise<ViewLayout>
  /** Optional, fail-open: without both layout ops, positions just aren't saved. */
  saveViewLayout?: (entity: string, mode: 'wbs' | 'pert', layout: ViewLayout) => Promise<void>
  /** A record's server step, `POST /{entity}/{id}/{action}` — lets a relation
   * wizard's on_change ask the server (OnChangeContext.action). Optional. */
  action?: (entity: string, id: string, action: string, body?: unknown) => Promise<unknown>
  /** A record's server read, `GET /{entity}/{id}/{name}` (a sale document's
   * tax detail). Optional: without it, what reads it isn't shown. */
  read?: (entity: string, id: string, name: string) => Promise<unknown>
}

const relationOpsContext = createOpsContext<RelationOps>()

/** Host wiring: mount once (root layout) with bound Server Action references. */
export const RelationOpsProvider = relationOpsContext.Provider

/** The relation widgets' data path — null when the host mounted no provider. */
export const useRelationOps = relationOpsContext.useOps
