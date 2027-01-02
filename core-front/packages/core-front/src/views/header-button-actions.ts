import type { ViewDescriptor } from './descriptor'
import type { RelationOps } from './relation-ops'

// The header-button-container's behavior layer, mirroring menu-actions.ts's
// MenuActionRegistry exactly — a HeaderButtonDescriptor names its handler by
// NAME (descriptors cross the RSC boundary as props, so a function reference
// cannot survive that trip). The context a handler receives is richer than a
// menu action's (just entity+recordId): a header button typically needs to
// mutate the record it's ON (a workflow status transition) and/or read/create
// OTHER entities' records (e.g. "Accept" creating an invoice from a quote) —
// see setFieldAndCommit/relationOps below.

/** What a header button handler receives. */
export interface HeaderButtonContext {
  entity: string
  recordId: string
  /** The record's current field values, as displayed (the live draft — may
   * include unsaved edits, same as any other in-progress form state). */
  draft: Record<string, unknown>
  /**
   * Patch one or more fields on THIS record and persist them through the
   * SAME commit path Save uses (server action -> Go -> reconcile) — the
   * header-button equivalent of the user editing a field and clicking Save.
   * Resolves to the saved record, or null if the commit was blocked/failed
   * (a required-field guard, a rejected write) — same "null means it didn't
   * happen" contract FormState.commit() already has.
   */
  setFieldAndCommit: (patch: Record<string, unknown>) => Promise<Record<string, unknown> | null>
  /**
   * Entity-generic reads/creates for OTHER entities (RelationOps — the SAME
   * ops the relation widgets use) — null when the host hasn't mounted a
   * RelationOpsProvider, the same inert posture every Ops context takes.
   */
  relationOps: RelationOps | null
  /**
   * Run a server-side workflow step on THIS record — `POST /{entity}/{id}/
   * {action}` (Go checks and applies it; e.g. sale's `confirm`, `send`,
   * `accept`) — then re-seed the form from the `record` Go answers with.
   * `revalidate` names OTHER entities whose cached lists the step changes
   * (e.g. accepting a quote creates an invoice). Resolves to Go's whole
   * answer; a refusal rejects with Go's ApiError, whose message the button
   * row shows. Undefined when the host bound no `EntityActions.action`.
   */
  runAction?: (
    action: string,
    options?: { body?: unknown; revalidate?: string[] },
  ) => Promise<Record<string, unknown>>
  /** Navigate to an ERP path (module-relative, e.g. `/sale/invoice/<id>`). */
  navigate?: (path: string) => void
  /** Ask a question built at click time (the descriptor's `confirm` is a fixed
   * msgid) in the same dialog; resolves true on Confirm. Undefined outside the
   * header button container. */
  confirm?: (message: string) => Promise<boolean>
  /**
   * Open an editable form dialog (amount/date/method/reference-style input)
   * pre-filled from `initial`; resolves to the confirmed values, or null on
   * Cancel — the handler must post only when it resolves non-null. Undefined
   * outside the header button container. This is the only form-input
   * primitive header buttons have: `confirm` is boolean-only.
   */
  promptForm?: (config: PromptFormConfig) => Promise<Record<string, unknown> | null>
}

/** One input in a `promptForm` dialog. JSON-only (descriptors cross the RSC
 * boundary); the container renders a plain MUI input per `type`. */
export interface PromptFormField {
  name: string
  label: string
  type: 'text' | 'number' | 'date' | 'selection'
  /** Pickable values for `type: 'selection'`. */
  options?: string[]
  /** Confirm stays disabled while the field is empty. */
  required?: boolean
}

export interface PromptFormConfig {
  title: string
  fields: PromptFormField[]
  /** Seed values shown on open (e.g. the residual amount, today's date). */
  initial?: Record<string, unknown>
}

export interface HeaderButtonHandler {
  /** Entity the button belongs to — must match the descriptor's entity. */
  entity: string
  /** Globally unique name a HeaderButtonDescriptor's `name` references. */
  name: string
  handler: (ctx: HeaderButtonContext) => void | Promise<void>
}

class HeaderButtonRegistry {
  private readonly buttons = new Map<string, HeaderButtonHandler>()

  register(button: HeaderButtonHandler): void {
    if (this.buttons.has(button.name)) {
      throw new Error(`header button "${button.name}" is already registered`)
    }
    this.buttons.set(button.name, button)
  }

  get(name: string): HeaderButtonHandler | undefined {
    return this.buttons.get(name)
  }

  /** Test-only: forget everything (mirrors menuActionRegistry.clear()). */
  clear(): void {
    this.buttons.clear()
  }
}

/** The shared registry module views files populate at import time. */
export const headerButtonRegistry = new HeaderButtonRegistry()

/** Register a header button handler (see HeaderButtonHandler). Import-time, client-safe. */
export function registerHeaderButtonAction(button: HeaderButtonHandler): void {
  headerButtonRegistry.register(button)
}

/**
 * Validate a descriptor's `headerButtons` at registration: every entry's
 * `name` must be registered for THIS descriptor's entity — the same "fail at
 * registration, not at render/click" discipline validateMenuActions applies
 * to the options menu. A no-op when `headerButtons` is omitted.
 */
export function validateHeaderButtons(descriptor: ViewDescriptor): void {
  for (const button of descriptor.headerButtons ?? []) {
    const registered = headerButtonRegistry.get(button.name)
    if (!registered) {
      throw new Error(`header button "${button.name}" is not registered`)
    }
    if (registered.entity !== descriptor.entity) {
      throw new Error(
        `header button "${button.name}" belongs to entity "${registered.entity}", not "${descriptor.entity}"`,
      )
    }
  }
}
