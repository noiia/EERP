import { afterEach, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const { createMyEventFeed, revokeMyEventFeed } = vi.hoisted(() => ({
  createMyEventFeed: vi.fn(async () => ({ ok: true as const, path: '/api/v1/calendar/abc.ics' })),
  revokeMyEventFeed: vi.fn(async () => true),
}))
vi.mock('@/lib/event-settings', () => ({ createMyEventFeed, revokeMyEventFeed }))

import EventFeedSettings from './EventFeedSettings'

afterEach(() => vi.clearAllMocks())

it('creates a link and shows it once, absolute', async () => {
  render(<EventFeedSettings enabled={false} />)
  fireEvent.click(screen.getByRole('button', { name: 'Create my calendar link' }))
  const field = (await screen.findByLabelText('Calendar link')) as HTMLInputElement
  expect(field.value).toBe(`${window.location.origin}/api/v1/calendar/abc.ics`)
})

it('renders bare content (the route owns the column), wraps its actions, and shows the created link read-only', async () => {
  render(<EventFeedSettings enabled={false} />)
  const column = screen.getByRole('heading', { name: 'Events calendar feed' }).parentElement
  expect(column).not.toHaveStyle({ maxWidth: '720px' })
  const actions = screen.getByRole('button', { name: 'Create my calendar link' }).parentElement
  expect(actions).toHaveStyle({ flexWrap: 'wrap' })

  fireEvent.click(screen.getByRole('button', { name: 'Create my calendar link' }))
  const field = (await screen.findByLabelText('Calendar link')) as HTMLInputElement
  expect(field.readOnly).toBe(true)
  expect(field.value).toBe(`${window.location.origin}/api/v1/calendar/abc.ics`)
})

it('hides the link again after revoking it', async () => {
  render(<EventFeedSettings enabled />)
  fireEvent.click(screen.getByRole('button', { name: 'Stop the link' }))
  await waitFor(() => expect(revokeMyEventFeed).toHaveBeenCalled())
  expect(screen.queryByLabelText('Calendar link')).toBeNull()
  expect(screen.getByRole('button', { name: 'Create my calendar link' })).toBeTruthy()
})

it('replaces or revokes an existing link', async () => {
  render(<EventFeedSettings enabled />)
  expect(screen.getByRole('button', { name: 'Replace my calendar link' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Stop the link' }))
  await waitFor(() => expect(revokeMyEventFeed).toHaveBeenCalled())
  expect(await screen.findByRole('button', { name: 'Create my calendar link' })).toBeTruthy()
})
