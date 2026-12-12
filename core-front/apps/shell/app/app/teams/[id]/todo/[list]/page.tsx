import { notFound } from 'next/navigation'
import { activeModuleNames } from '@/lib/module-state'
import { requireAuth } from '@/lib/session'

export default async function TeamTodoListPage({ params }: { params: Promise<{ id: string; list: string }> }) {
  const { id, list } = await params
  await requireAuth(`/teams/${id}/todo/${list}`)
  if (!(await activeModuleNames()).has('teams')) notFound()
  return null // the layout's TeamsShell draws the workspace
}
