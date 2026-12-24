import { ApiError } from '@eerp/core-front/server'

// What a Server Action answers instead of throwing: Next masks an error thrown in a
// Server Action (production shows a generic digest), so a save reports its failure as
// a value the form can show. Go's own message (an ApiError) passes through; anything
// else (network, a bug) becomes the caller's fallback, never a raw internal error.
// Not a 'use server' file: it exports plain helpers the action files import.

export type SaveFailure = { ok: false; message: string }
export type SaveResult = { ok: true } | SaveFailure

/** The failure half alone, so results that carry data on success (`{ok: true, path}`) take it too. */
export function toFailure(e: unknown, fallback: string): SaveFailure {
  return { ok: false, message: e instanceof ApiError ? e.message : fallback }
}

/** Runs a save and answers ok, or the failure; never throws. */
export async function attempt(fn: () => Promise<unknown>, fallback: string): Promise<SaveResult> {
  try {
    await fn()
    return { ok: true }
  } catch (e) {
    return toFailure(e, fallback)
  }
}
