import { beforeEach, describe, expect, it, vi } from 'vitest'

const redirect = vi.fn((url: string) => { throw new Error(`REDIRECT ${url}`) })
const notFound = vi.fn(() => { throw new Error('NOT_FOUND') })
vi.mock('next/navigation', () => ({ redirect: (u: string) => redirect(u), notFound: () => notFound() }))
vi.mock('@/lib/session', () => ({ requireAuth: vi.fn() }))
const active = vi.fn()
vi.mock('@/lib/module-state', () => ({ activeModuleNames: () => active() }))
const apiRequest = vi.fn()
vi.mock('@eerp/core-front/server', () => ({
  apiRequest: (...a: unknown[]) => apiRequest(...a),
  erpPath: (p: string) => `/app${p}`,
}))

import TeamPage from './[id]/page'
import DirectPage from './direct/page'
import TeamChannelPage from './[id]/channels/[channel]/page'
import FilesPage from './[id]/files/page'
import SharedPage from './shared/page'
import DirectChannelPage from './direct/[channel]/page'
import LinkPage from './links/[token]/page'
import TeamTodoPage from './[id]/todo/[list]/page'
import TodoListsPage from './todo/page'
import PersonalTodoPage from './todo/[list]/page'
import { render, screen } from '@testing-library/react'

describe('teams pages', () => {
  beforeEach(() => {
    active.mockResolvedValue(new Set(['teams']))
    apiRequest.mockReset()
  })

  it('/teams/[id] redirects to the first channel', async () => {
    apiRequest.mockResolvedValue({ data: [{ id: 'c1' }, { id: 'c2' }] })
    await expect(TeamPage({ params: Promise.resolve({ id: 't1' }) })).rejects.toThrow('REDIRECT /app/teams/t1/channels/c1')
    expect(apiRequest).toHaveBeenCalledWith('GET', '/teams/t1/channels')
  })

  it('/teams/[id] is a 404 when Go refuses the team', async () => {
    apiRequest.mockRejectedValue(new Error('nope'))
    await expect(TeamPage({ params: Promise.resolve({ id: 't1' }) })).rejects.toThrow('NOT_FOUND')
  })

  it('/teams/direct redirects to the latest conversation, else renders the empty workspace', async () => {
    apiRequest.mockResolvedValue({ data: [{ id: 'd1' }] })
    await expect(DirectPage()).rejects.toThrow('REDIRECT /app/teams/direct/d1')
    apiRequest.mockResolvedValue({ data: [] })
    await expect(DirectPage()).resolves.toBeNull()
  })

  it('chat pages are a 404 while the module is inactive', async () => {
    active.mockResolvedValue(new Set())
    await expect(TeamChannelPage({ params: Promise.resolve({ id: 't1', channel: 'c1' }) })).rejects.toThrow('NOT_FOUND')
    await expect(DirectChannelPage({ params: Promise.resolve({ channel: 'd1' }) })).rejects.toThrow('NOT_FOUND')
    active.mockResolvedValue(new Set(['teams']))
    apiRequest.mockResolvedValue({ data: [{ id: 'c1' }] })
    await expect(TeamChannelPage({ params: Promise.resolve({ id: 't1', channel: 'c1' }) })).resolves.toBeNull()
    expect(apiRequest).toHaveBeenCalledWith('GET', '/teams/t1/channels')
    await expect(DirectChannelPage({ params: Promise.resolve({ channel: 'd1' }) })).resolves.toBeNull()
  })

  it('a channel page is a 404 for a non-member or a deleted channel', async () => {
    apiRequest.mockRejectedValue(new Error('nope'))
    await expect(TeamChannelPage({ params: Promise.resolve({ id: 't1', channel: 'c1' }) })).rejects.toThrow('NOT_FOUND')
    apiRequest.mockResolvedValue({ data: [{ id: 'c2' }] })
    await expect(TeamChannelPage({ params: Promise.resolve({ id: 't1', channel: 'c1' }) })).rejects.toThrow('NOT_FOUND')
  })

  it('the files page is a 404 for a non-member', async () => {
    apiRequest.mockRejectedValue(new Error('nope'))
    await expect(FilesPage({ params: Promise.resolve({ id: 't1' }) })).rejects.toThrow('NOT_FOUND')
    expect(apiRequest).toHaveBeenCalledWith('GET', '/teams/t1')
  })

  it('files and shares pages are a 404 while the module is inactive', async () => {
    apiRequest.mockResolvedValue({})
    await expect(FilesPage({ params: Promise.resolve({ id: 't1' }) })).resolves.toBeNull()
    await expect(SharedPage()).resolves.toBeNull()
    active.mockResolvedValue(new Set())
    await expect(FilesPage({ params: Promise.resolve({ id: 't1' }) })).rejects.toThrow('NOT_FOUND')
    await expect(SharedPage()).rejects.toThrow('NOT_FOUND')
  })

  it('a download link page signs in first, names the file and links to the BFF download', async () => {
    const { requireAuth } = await import('@/lib/session')
    apiRequest.mockResolvedValue({ name: 'doc.txt', size: 5 })
    render(await LinkPage({ params: Promise.resolve({ token: 'abc' }) }))
    expect(requireAuth).toHaveBeenCalledWith('/teams/links/abc')
    expect(apiRequest).toHaveBeenCalledWith('GET', '/teams/links/abc')
    expect(screen.getByText('doc.txt')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Download file' })).toHaveAttribute('href', '/api/teams/links/abc/download')
  })

  it('a dead download link says so instead of offering a download', async () => {
    apiRequest.mockRejectedValue(new Error('404'))
    render(await LinkPage({ params: Promise.resolve({ token: 'abc' }) }))
    expect(screen.getByText('This link has expired, been revoked, or does not exist.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Download file' })).toBeNull()
  })

  it('both to-do scopes keep their auth and module gates, drawing nothing themselves', async () => {
    await expect(TeamTodoPage({ params: Promise.resolve({ id: 't1', list: 'l1' }) })).resolves.toBeNull()
    await expect(TodoListsPage()).resolves.toBeNull()
    await expect(PersonalTodoPage({ params: Promise.resolve({ list: 'l2' }) })).resolves.toBeNull()
    active.mockResolvedValue(new Set())
    await expect(TeamTodoPage({ params: Promise.resolve({ id: 't1', list: 'l1' }) })).rejects.toThrow('NOT_FOUND')
    await expect(TodoListsPage()).rejects.toThrow('NOT_FOUND')
    await expect(PersonalTodoPage({ params: Promise.resolve({ list: 'l2' }) })).rejects.toThrow('NOT_FOUND')
  })

  it('a download link page is a 404 while the module is inactive', async () => {
    active.mockResolvedValue(new Set())
    await expect(LinkPage({ params: Promise.resolve({ token: 'abc' }) })).rejects.toThrow('NOT_FOUND')
  })
})
