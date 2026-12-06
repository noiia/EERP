'use client'
import { useEffect } from 'react'
import { useT } from '@eerp/core-front'

// Finds the Save button Ctrl/Cmd+Enter should press: the focused form's submit
// button first, else a visible "Save" button — inside the topmost open dialog
// when one is open, so a dialog's Save wins over the page behind it.
export function findSaveButton(doc: Document, saveLabel: string): HTMLButtonElement | null {
  const visible = (b: HTMLButtonElement) => !b.disabled && b.getClientRects().length > 0
  const form = doc.activeElement instanceof Element ? doc.activeElement.closest('form') : null
  const submit = form ? Array.from(form.querySelectorAll<HTMLButtonElement>('button[type="submit"]')).find(visible) : undefined
  if (submit) return submit
  const dialogs = doc.querySelectorAll('[role="dialog"]')
  const root: ParentNode = dialogs.length > 0 ? dialogs[dialogs.length - 1] : doc
  const isSave = (b: HTMLButtonElement) =>
    (b.getAttribute('aria-label') ?? b.textContent ?? '').trim() === saveLabel
  return Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find((b) => isSave(b) && visible(b)) ?? null
}

// Global Ctrl/Cmd+Enter = Save on any view that shows a Save button. Handlers
// that already use the chord (chatter, Teams composer) preventDefault, so they win.
export function SaveShortcut() {
  const t = useT()
  const saveLabel = t('Save')
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.defaultPrevented || e.isComposing) return
      const button = findSaveButton(document, saveLabel)
      if (!button) return
      e.preventDefault()
      button.click()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [saveLabel])
  return null
}
