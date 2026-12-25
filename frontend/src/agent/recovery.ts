import type { Profile, Target } from '../providers/types'
import type { AutoRun } from '../store/autopilot'
import type { Chat } from '../store/types'
import { accountKey } from '../store/storage'

export const reloadReason = 'Interrupted by reload. Resume to continue from the saved workspace.'
const key = accountKey('rev9-reload-task-v1')
type Task = { id: string; goalId: string; project: string; mode: 'Code' | 'Autopilot' }
type Ticket = Task & { at: number; profile: string; model: string; approved?: string }
let externalActions = 0

// A build or remote command can outlive the document. Never automatically
// resubmit its goal while the outcome is unknown, including parallel calls.
export function trackExternalAction(name: string) {
  if (!['runBuild', 'runFreestyle', 'runSSH', 'browserTab'].includes(name)) return
  externalActions++
  return () => { externalActions-- }
}

// A user can extend provider consent for this task only. Match the same
// tab-stored connection without copying its API key into the ticket.
export function reloadConnection(profile?: Profile) {
  if (profile?.remember && profile.key)
    return JSON.stringify([profile.id, profile.provider, profile.endpoint, profile.format, profile.useRelay])
}

// Only the departing document leaves a ticket. A tab duplicated while the
// task runs therefore cannot inherit permission to resume it.
export function watchReload(task: Task, target: Target, canResume: () => boolean, approval?: () => string | undefined) {
  const save = (event: PageTransitionEvent) => {
    if (event.persisted || externalActions || !canResume()) return
    const ticket: Ticket = { ...task, at: Date.now(), profile: target.id, model: target.model, approved: approval?.() }
    try { sessionStorage.setItem(key, JSON.stringify(ticket)) } catch { /* Manual Resume is still available. */ }
  }
  window.addEventListener('pagehide', save)
  return () => window.removeEventListener('pagehide', save)
}

export function takeReload(project: string, chat: Chat[], run: AutoRun | null, target: Target, profile?: Profile) {
  try {
    const raw = sessionStorage.getItem(key)
    if (!raw) return
    sessionStorage.removeItem(key)
    const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
    if (navigation?.type !== 'reload' || !profile?.key || target.id !== profile.id || !target.model) return
    const task: Ticket = JSON.parse(raw)
    const age = Date.now() - task.at
    if (!(age >= 0 && age < 120_000) || task.project !== project ||
      task.profile !== target.id || task.model !== target.model) return
    const approved = !!task.approved && task.approved === reloadConnection(profile)
    const last = chat.at(-1)
    const goal = chat.at(-2)
    if (last?.role !== 'assistant' || last.id !== task.id || goal?.role !== 'user' ||
      goal.id !== task.goalId || !goal.text.trim()) return
    if (task.mode === 'Autopilot' && run?.status === 'paused' && run.reason === reloadReason &&
      run.id === last.id && run.goalId === goal.id && run.thread === chat[0].id && run.checkpointReady)
      return { mode: task.mode, approved, run, goal: goal.text }
    if (task.mode === 'Code' && last.pausedCode?.interrupted && last.pausedCode.goalId === goal.id &&
      last.pausedCode.options.mode === 'Code' && run?.status !== 'paused' && run?.status !== 'running')
      return { mode: task.mode, approved, id: last.id }
  } catch { /* Storage or navigation timing unavailable. Leave the saved task paused. */ }
}
