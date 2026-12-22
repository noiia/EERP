'use server'
import { createServerApiClient, isActionError, settleAction, type ActionError } from '@eerp/core-front/server'
import { expireSiteTags } from '@/website/site-cache'

// Generic entity Server Actions. Writes never go client -> Go; the client form store
// invokes these (server-side), which call Go through the BFF ApiClient and revalidate
// the entity tag. The catch-all binds `entity` to produce per-entity EntityActions.
//
// Failures come back as an ActionError VALUE, never thrown: a thrown error's
// message is stripped in production builds. EntityView unwraps them back into a
// thrown ApiError on the client (unwrapEntityActions).

export async function createRecord(entity: string, body: unknown): Promise<unknown> {
  const result = await settleAction(() => createServerApiClient().create(entity, body))
  if (!isActionError(result)) expireSiteTags(entity)
  return result
}

export async function updateRecord(entity: string, id: string, body: unknown): Promise<unknown> {
  const result = await settleAction(() => createServerApiClient().update(entity, id, body))
  if (!isActionError(result)) expireSiteTags(entity)
  return result
}

export async function removeRecord(entity: string, id: string): Promise<void | ActionError> {
  const result = await settleAction(() => createServerApiClient().remove(entity, id))
  if (!isActionError(result)) expireSiteTags(entity)
  return result
}

export async function restoreRecord(entity: string, id: string): Promise<unknown> {
  const result = await settleAction(() => createServerApiClient().restore(entity, id))
  if (!isActionError(result)) expireSiteTags(entity)
  return result
}

// A record's server-side workflow step (POST /{entity}/{id}/{action}, e.g.
// sale's quote confirm/send/accept) — header buttons' runAction.
export async function recordAction(
  entity: string,
  id: string,
  action: string,
  body?: unknown,
  revalidate?: string[],
): Promise<unknown> {
  const result = await settleAction(() => createServerApiClient().action(entity, id, action, body, revalidate))
  if (!isActionError(result)) expireSiteTags(entity)
  return result
}
