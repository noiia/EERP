'use client'
import { createContext, useContext, useMemo, type ReactNode } from 'react'
import type { SerializedError } from '../api/errors'
import { useT } from '../i18n/translate'
import type { FieldDescriptor } from './descriptor'

// A form's context: values a field condition may test that aren't part of the
// record — e.g. a workspace setting deciding whether a field is editable
// (warehouse's automatic product reference). A form view names a settings
// endpoint in `ViewDescriptor.formContext`; the loader reads it server-side
// and FormRenderer provides its JSON here. Conditions see each key as
// `context.<key>` (`{ field: 'context.auto_reference', op: 'eq', value: true }`)
// — merged only into what conditions read, never into the draft, so nothing
// of it is ever sent with a save or lost when the record reloads.

const FormContextValues = createContext<Record<string, unknown> | null>(null)

export function FormContextProvider({ values, children }: { values?: Record<string, unknown> | null; children: ReactNode }) {
  return <FormContextValues.Provider value={values ?? null}>{children}</FormContextValues.Provider>
}

/** The record field conditions evaluate against: the draft, plus the form's
 * context as `context.<key>` keys. */
export function useConditionRecord(draft: Record<string, unknown>): Record<string, unknown> {
  const values = useContext(FormContextValues)
  if (!values) return draft
  const out: Record<string, unknown> = { ...draft }
  for (const [key, value] of Object.entries(values)) out[`context.${key}`] = value
  return out
}

// ── Scoped field-error presentation feedback ────────────────────────────────
//
// Presentation only: the store's error and the draft stay the source of
// truth. A VALIDATION_ERROR's `fields` are mapped onto the descriptor's
// fields (an address field owns its `<name>_*` sub-columns, mirroring
// splitMissingFields in error-alert.tsx) and each mapped field gets one
// localized helper. The provider is scoped: LayoutForm always wraps its
// subtree in one, so an embedded form (e.g. a relation wizard) never
// inherits a parent form's error, and a parent never sees a child's.
// Feedback follows the existing error lifecycle — when the store error is
// replaced or cleared (successful commit, reset, edit), the mapping below
// recomputes and the helpers disappear with it.

export interface FieldErrorSource {
  code: string
  fields?: string[]
}

export interface FieldErrorFeedback {
  /** Mapped field name -> localized helper text. */
  errors: Record<string, string>
  /** Reported name -> localized helper text, keyed by the name as reported
   * (e.g. `address_city`), so a composite field can flag the exact sub-input
   * instead of the whole field. */
  subErrors: Record<string, string>
  /** Mapped field names, de-duplicated. */
  fieldNames: readonly string[]
  /** The validation error this feedback was built from, or null. */
  error: FieldErrorSource | null
}

const FieldErrorContext = createContext<FieldErrorFeedback | null>(null)

/** Resolve a reported name to the descriptor field that owns it, if any. */
export function resolveErrorField(name: string, fields: FieldDescriptor[]): FieldDescriptor | undefined {
  return fields.find((f) => f.name === name || (f.type === 'address' && name.startsWith(`${f.name}_`)))
}

export function FieldErrorProvider({
  error,
  fields,
  children,
}: {
  error?: SerializedError | FieldErrorSource | null
  fields?: FieldDescriptor[]
  children: ReactNode
}) {
  const t = useT()
  const value = useMemo<FieldErrorFeedback>(() => {
    if (!error || error.code !== 'VALIDATION_ERROR' || !fields || !error.fields?.length) {
      return { errors: {}, subErrors: {}, fieldNames: [], error: null }
    }
    const errors: Record<string, string> = {}
    const subErrors: Record<string, string> = {}
    for (const name of error.fields) {
      const field = resolveErrorField(name, fields)
      if (field) {
        errors[field.name] = t('This field is required.')
        subErrors[name] = t('This field is required.')
      }
    }
    return { errors, subErrors, fieldNames: Object.keys(errors), error }
  }, [error, fields, t])
  return <FieldErrorContext.Provider value={value}>{children}</FieldErrorContext.Provider>
}

/** The localized helper for one field from the nearest FieldErrorProvider,
 * or undefined when the field has no reported error. */
export function useFieldError(name: string): string | undefined {
  return useContext(FieldErrorContext)?.errors[name]
}

/** The localized helper for one reported name (e.g. an address sub-column
 * such as `address_city`) from the nearest FieldErrorProvider, or undefined
 * when that exact name was not reported. */
export function useSubFieldError(name: string): string | undefined {
  return useContext(FieldErrorContext)?.subErrors[name]
}

/** The nearest scope's validation feedback, for layout/focus handling. */
export function useFieldErrorFeedback(): FieldErrorFeedback {
  return useContext(FieldErrorContext) ?? { errors: {}, subErrors: {}, fieldNames: [], error: null }
}
