'use client'
import { createOpsContext } from './ops-context'

// How the chatter panel (chatter-panel.tsx) reaches a record's activity feed —
// per-RECORD data, not per-entity settings, so its own context rather than
// folded into GraphOps, the exact same reasoning notebook-ops.tsx already
// gives for its own split. See ops-context.tsx for the shared wiring contract.

export interface ChatterMessageRecord {
  id: string
  author: string
  /** The author's user id — presence-bubble.tsx's AvatarWithPresence keys on
   * this to show their live status next to the message. */
  authorId: string
  /** "message" (posted from the composer), "log" (the form's own summary
   * of an edit, styled muted) or "report" (a generated PDF, posted by Go:
   * `report` names it and `body` lists the emails it was sent to). */
  kind: 'message' | 'log' | 'report'
  body: string
  createdAt: string
  report?: { id: string; name: string }
}

export interface ChatterOps {
  /** Newest first — the feed reads top-down from "most recent". */
  list: (table: string, recordId: string) => Promise<ChatterMessageRecord[]>
  create: (
    table: string,
    recordId: string,
    kind: 'message' | 'log',
    body: string,
  ) => Promise<ChatterMessageRecord>
}

const chatterOpsContext = createOpsContext<ChatterOps>()

/** Host wiring: mount once (root layout) with bound Server Action references. */
export const ChatterOpsProvider = chatterOpsContext.Provider

/** The chatter panel's data path — null when the host mounted no provider. */
export const useChatterOps = chatterOpsContext.useOps
