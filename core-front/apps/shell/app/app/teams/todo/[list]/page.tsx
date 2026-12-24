import { notFound } from 'next/navigation'
import { activeModuleNames } from '@/lib/module-state'
import { requireAuth } from '@/lib/session'

export default async function PersonalTodoListPage({ params }: { params: Promise<{ list: string }> }) {
  const { list } = await params
  await requireAuth(`/teams/todo/${list}`)
  if (!(await activeModuleNames()).has('teams')) notFound()
  return null // the layout's TeamsShell draws the workspace
}
