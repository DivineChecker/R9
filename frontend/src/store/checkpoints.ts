import { create } from 'zustand'
import { contentAt, planRevert, compareTask, latestTasks, snapshot, preserveLaterEdits, type Checkpoint, type Snapshot } from '../workspace/checkpoints'
import { useWorkspace } from './state'
import type { Baseline } from './projectTypes'
import type { WorkspaceDb } from './workspaceDb'

type History = { tasks: Checkpoint[]; unsaved: string[]; loading: boolean; unavailable: boolean }
export const useCheckpoints = create<History>(() => ({ tasks: [], unsaved: [], loading: true, unavailable: false }))

type Context = { id: string; db?: WorkspaceDb }
let context: Context = { id: '' }
let loaded: Promise<void> = Promise.resolve()
const pending = new Map<string, Map<string, Checkpoint>>()
let activeSnapshot: Snapshot | undefined
let activeBaseline: Baseline | undefined

export function activateCheckpoints(id: string, db?: WorkspaceDb) {
  const scope = { id, db }
  context = scope
  const buffered = [...(pending.get(id)?.values() ?? [])]
  const tasks = latestTasks(buffered)
  useCheckpoints.setState({ tasks, unsaved: tasks.map(task => task.id), loading: !!db, unavailable: !db })
  loaded = db ? db.history(id).then(saved => {
    if (context === scope) {
      useCheckpoints.setState(state => ({ tasks: latestTasks([...saved.tasks, ...state.tasks]), loading: false }))
    }
  }).catch(() => {
    if (context === scope) useCheckpoints.setState({ loading: false, unavailable: true })
  }) : Promise.resolve()
}

export function forgetCheckpoints(id: string) {
  pending.delete(id)
}

async function saveBatch(scope: Context, batch: Checkpoint[]) {
  if (!scope.db) throw new Error('Checkpoint storage is unavailable.')
  if (!batch.length) return scope.db.history(scope.id)
  const saved = await scope.db.history(scope.id, history => ({ ...history, tasks: latestTasks([...history.tasks, ...batch]) }))
  const records = pending.get(scope.id)
  for (const item of batch) if (records?.get(item.id) === item) records.delete(item.id)
  if (records && !records.size) pending.delete(scope.id)
  if (context === scope) useCheckpoints.setState({
    tasks: latestTasks([...saved.tasks, ...(records?.values() ?? [])]),
    unsaved: [...(records?.keys() ?? [])], unavailable: false,
  })
  return saved
}

export async function retryCheckpoints(id = context.id) {
  const scope = id === context.id ? context : { id, db: context.db }
  if (context === scope) await loaded
  try {
    const saved = await saveBatch(scope, [...(pending.get(scope.id)?.values() ?? [])])
    if (context === scope) useCheckpoints.setState(state => ({
      tasks: latestTasks([...saved.tasks, ...state.tasks.filter(item => pending.get(scope.id)?.has(item.id))]),
      unavailable: false,
    }))
    return true
  } catch {
    if (context === scope) useCheckpoints.setState({ unavailable: true })
    return false
  }
}

async function baseline(scope: Context, write?: Baseline) {
  if (!scope.db) throw new Error('Checkpoint storage is unavailable.')
  const next = await scope.db.history(scope.id, write ? saved => ({ ...saved, baseline: write }) : undefined)
  return next.baseline
}

export async function prepareAutopilotCheckpoint(id: string, resume: boolean) {
  const scope = context
  if (resume) {
    const saved = await baseline(scope)
    if (!saved || saved.id !== id) throw new Error('The Autopilot starting checkpoint could not be recovered.')
    if (!saved.paused) return saved
    const resumed = { id, created: saved.created, before: preserveLaterEdits(saved.before, saved.paused, useWorkspace.getState()) }
    await baseline(scope, resumed)
    return resumed
  }
  const starting = { id, created: Date.now(), before: snapshot(useWorkspace.getState()) }
  await baseline(scope, starting)
  return starting
}

export async function saveAutopilotPause(starting: Baseline) {
  await baseline(context, { ...starting, paused: snapshot(useWorkspace.getState()) })
}

// A save during a running task is a human edit. Reverts must preserve it.
export function recordManualSave(path: string, content: string) {
  if (!activeSnapshot) return
  activeSnapshot.files[path] = content
  if (activeBaseline) {
    const scope = context
    void baseline(scope, activeBaseline).catch(() => {
      if (context === scope) useCheckpoints.setState({ unavailable: true })
    })
  }
}

// Rebuild the starting snapshot from the previous Code diff, excluding any
// paths the user changed or reverted while the task was paused.
export function resumeCodeSnapshot(id: string) {
  const task = useCheckpoints.getState().tasks.find(item => item.id === id)
  const current = useWorkspace.getState()
  if (!task) return
  const changes = task.changes.filter(file => contentAt(current.files, file.path) === file.after)
  const before = planRevert({ ...task, changes }, current).next
  return before ? { before, created: task.created } : undefined
}

// Code and Autopilot are mutually exclusive. Keep the pre-task tree in
// the same project history so Revert spans both sides of a page reload.
export async function prepareCodeCheckpoint(id: string, resume: boolean, interrupted: boolean) {
  const scope = context
  if (!scope.db) return
  await loaded
  if (interrupted) {
    const saved = await baseline(scope)
    if (saved?.id === id) return saved
  }
  const prior = resume && resumeCodeSnapshot(id)
  const starting = { id, ...(prior || { created: Date.now(), before: snapshot(useWorkspace.getState()) }) }
  await baseline(scope, starting)
  return starting
}

export function startCheckpoint(id: string, durable?: Baseline, resumeCode = false) {
  const scope = context
  const prior = resumeCode ? resumeCodeSnapshot(id) : undefined
  const before = durable?.before ?? prior?.before ?? snapshot(useWorkspace.getState())
  activeSnapshot = before
  activeBaseline = durable
  const created = durable?.created ?? prior?.created ?? Date.now()
  return (status: Checkpoint['status']) => {
    if (activeSnapshot === before) { activeSnapshot = undefined; activeBaseline = undefined }
    const record = compareTask(id, created, status, before, useWorkspace.getState())
    if (context !== scope) return record
    const records = pending.get(scope.id) ?? new Map<string, Checkpoint>()
    records.set(id, record)
    const tasks = latestTasks([...useCheckpoints.getState().tasks, record])
    const visible = new Set(tasks.map(task => task.id))
    for (const key of records.keys()) if (!visible.has(key)) records.delete(key)
    pending.set(scope.id, records)
    useCheckpoints.setState({ tasks, unsaved: [...records.keys()] })
    void loaded.then(() => saveBatch(scope, [record])).catch(() => {
      if (context === scope) useCheckpoints.setState({ unavailable: true })
    })
    return record
  }
}
