import { create } from 'zustand'
import { changedThread, initialWorkspace, isolateLegacyFiles, useRuntime, useWorkspace } from './state'
import { activateCheckpoints, forgetCheckpoints, retryCheckpoints } from './checkpoints'
import { activateAutopilot, forgetAutopilot } from './autopilot'
import { useEditor } from './editor'
import { clearLegacyCheckpoints, readLegacyCheckpoints } from './legacyCheckpoints'
import { FIRST_PROJECT, type Project, type ProjectChange } from './projectTypes'
import { usePreviewOutput } from './preview'
import { dirtyTab, emptyEditor, syncTabs, type EditorSession } from '../workspace/editor'
import { latestTasks } from '../workspace/checkpoints'
import { STORAGE } from './storage'
import type { Workspace } from './types'
import { legacyWorkspace, loadWorkspace, workspaceBytes, workspaceDatabase, WorkspaceConflict, type WorkspaceDb } from './workspaceDb'

type StorageState = {
  ready: boolean
  phase: 'opening' | 'saving' | 'saved' | 'error'
  temporary: boolean
  conflict: boolean
  migration: 'none' | 'verified' | 'retained'
  error: string
  savedBytes: number | null
  usage: number | null
  quota: number | null
}

const legacy = { read: () => localStorage.getItem(STORAGE), remove: () => localStorage.removeItem(STORAGE) }
export const useWorkspaceStorage = create<StorageState>(() => ({
  ready: false, phase: 'opening', temporary: false, conflict: false, migration: 'none',
  error: '', savedBytes: null, usage: null, quota: null,
}))

export const useProjects = create<{ active: string; projects: Project[]; busy: boolean }>(() => ({
  active: FIRST_PROJECT, projects: [{ id: FIRST_PROJECT, name: 'Workspace' }], busy: false,
}))

const sessions = new Map<string, { editor: EditorSession; runtime: ReturnType<typeof useRuntime.getState> }>()
let projectId = FIRST_PROJECT
let replacing = false
let database: WorkspaceDb | undefined
let revision = ''
let opening: Promise<void> | undefined
let writing: Promise<boolean> | undefined
let pending: Workspace | undefined
let timer: ReturnType<typeof setTimeout> | undefined
let estimatedAt = 0

function message(error: unknown) {
  if (error instanceof WorkspaceConflict) return error.message
  if (error instanceof Error && error.name === 'QuotaExceededError') return 'Browser storage quota was reached. Export your files or free space, then retry.'
  if (error instanceof Error && ['SecurityError', 'InvalidStateError', 'NotAllowedError'].includes(error.name))
    return 'IndexedDB is unavailable. Check your browser’s storage settings and retry.'
  return error instanceof Error ? error.message : 'The browser could not save the workspace.'
}

function failure(error: unknown) {
  useWorkspaceStorage.setState({ phase: 'error', error: message(error), conflict: error instanceof WorkspaceConflict })
  void refreshStorageEstimate(true)
}

export async function refreshStorageEstimate(force = false) {
  if (!force && Date.now() - estimatedAt < 10_000) return
  estimatedAt = Date.now()
  try {
    const estimate = await navigator.storage?.estimate?.()
    useWorkspaceStorage.setState({ usage: estimate?.usage ?? null, quota: estimate?.quota ?? null })
  } catch { useWorkspaceStorage.setState({ usage: null, quota: null }) }
}

const warnOnExit = (event: BeforeUnloadEvent) => {
  if (!pending && !writing && ![...sessions.values()].some(session => session.editor.tabs.some(dirtyTab))) return
  event.preventDefault()
  event.returnValue = ''
}
function protectUnsaved(enabled: boolean) {
  if (typeof window === 'undefined') return
  if (enabled) window.addEventListener('beforeunload', warnOnExit)
  else window.removeEventListener('beforeunload', warnOnExit)
}

function switchSession(workspace: Workspace, previous: Workspace) {
  const outgoing = workspace.threads[0]
  const incoming = previous.threads.find(item => item.fileId
    ? !workspace.threads.some(thread => thread.fileId === item.fileId)
    : item.chat.length && item.chat[0].id === workspace.chat[0]?.id)
  const key = (id: string) => projectId + '/' + id
  if (outgoing && (outgoing.chat[0]?.id === previous.chat[0]?.id || outgoing.fileId) && !previous.threads.includes(outgoing)) {
    const id = outgoing.chat[0]?.id ?? outgoing.fileId
    const editor = useEditor.getState()
    const { pending } = useRuntime.getState()
    if (id && (editor.tabs.length || pending.length))
      sessions.set(key(id), { editor, runtime: { ...useRuntime.getInitialState(), pending } })
  }
  const id = incoming?.chat[0]?.id ?? incoming?.fileId
  const session = id ? sessions.get(key(id)) : undefined
  if (id) sessions.delete(key(id))
  useEditor.setState(session ? syncTabs({ ...session.editor, visible: false }, workspace.files) : emptyEditor, true)
  usePreviewOutput.setState(usePreviewOutput.getInitialState(), true)
  useRuntime.setState({ ...useRuntime.getInitialState(), execution: useRuntime.getState().execution, chatEpoch: useRuntime.getState().chatEpoch + 1,
    pending: session?.runtime.pending ?? [] }, true)
}

function queue(workspace: Workspace, previous: Workspace) {
  if (replacing) return
  if (changedThread(workspace, previous)) switchSession(workspace, previous)
  else if (workspace.threads !== previous.threads) {
    // Deleting an archived conversation keeps its files and unsaved drafts recoverable.
    const removed = previous.threads.find(item => !workspace.threads.includes(item))
    const id = removed?.chat[0]?.id
    const replacement = workspace.threads.find(item => item.fileId && item.tree === removed?.tree)
    if (id) {
      const session = sessions.get(projectId + '/' + id)
      if (replacement && session) sessions.set(projectId + '/' + replacement.fileId, session)
      sessions.delete(projectId + '/' + id)
    }
  }
  pending = workspace
  protectUnsaved(true)
  const { phase, temporary } = useWorkspaceStorage.getState()
  if (temporary || phase === 'error') return
  if (phase !== 'saving') useWorkspaceStorage.setState({ phase: 'saving' })
  if (timer !== undefined || writing) return
  timer = setTimeout(() => { void flushWorkspace() }, 160)
}

export function openWorkspace() {
  if (useWorkspaceStorage.getState().ready) return Promise.resolve()
  if (opening) return opening
  useWorkspaceStorage.setState({ phase: 'opening', error: '', conflict: false })
  opening = (async () => {
    try {
      if (typeof indexedDB === 'undefined') throw new Error('IndexedDB is unavailable in this browser.')
      database = workspaceDatabase()
      let migration: StorageState['migration'] = 'none'
      if (!await database.directory()) {
        const existing = await loadWorkspace(database, legacy, initialWorkspace)
        migration = existing.migration
        const history = await readLegacyCheckpoints()
        if (await database.initializeProjects(history)) {
          try {
            const verified = await database.history(FIRST_PROJECT)
            if (JSON.stringify(verified) === JSON.stringify({ ...history, tasks: latestTasks(history.tasks) }))
              await clearLegacyCheckpoints(history)
          } catch { /* Keep the legacy copy when verification or cleanup fails. */ }
        }
      }
      const { directory, record } = await database.project()
      activateProject(directory.active, record)
      useProjects.setState({ active: directory.active, projects: directory.projects })
      useWorkspace.subscribe(queue)
      useWorkspaceStorage.setState({ ready: true, migration })
      void refreshStorageEstimate()
    } catch (error) { failure(error) }
  })().finally(() => { opening = undefined })
  return opening
}

// Never overwrite a previously unreadable database with a temporary copy.
export function openTemporaryWorkspace() {
  const state = useWorkspaceStorage.getState()
  if (state.ready || state.phase !== 'error') return
  try { useWorkspace.setState(isolateLegacyFiles(legacyWorkspace(legacy.read(), initialWorkspace)), true) }
  catch { /* Keep the original bytes and open with the in-memory starter. */ }
  activateCheckpoints(projectId)
  activateAutopilot(projectId)
  useWorkspace.subscribe(queue)
  useWorkspaceStorage.setState({ ready: true, temporary: true })
}

export function flushWorkspace(retry = false): Promise<boolean> {
  clearTimeout(timer)
  timer = undefined
  if (writing) return writing
  const status = useWorkspaceStorage.getState()
  if (!database || !status.ready || status.temporary || status.conflict || (status.phase === 'error' && !retry))
    return Promise.resolve(false)
  if (!pending) return Promise.resolve(true)

  useWorkspaceStorage.setState({ phase: 'saving', error: '' })
  const db = database
  const target = projectId
  writing = (async () => {
    let size = useWorkspaceStorage.getState().savedBytes
    while (pending) {
      const snapshot = pending
      pending = undefined
      try {
        const record = await db.save(snapshot, revision, target)
        revision = record.revision
        size = workspaceBytes(snapshot)
      } catch (error) {
        pending ??= snapshot
        useWorkspaceStorage.setState({ savedBytes: size })
        failure(error)
        return false
      }
    }
    protectUnsaved([...sessions.values()].some(session => session.editor.tabs.some(dirtyTab)))
    useWorkspaceStorage.setState({ phase: 'saved', savedBytes: size })
    void refreshStorageEstimate()
    return true
  })().finally(() => { writing = undefined })
  return writing
}

export async function assertWorkspaceCurrent() {
  if (useWorkspaceStorage.getState().temporary) return
  const project = projectId
  await flushWorkspace()
  const latest = await database?.read(project)
  if (project === projectId && latest?.revision === revision) return
  const error = new WorkspaceConflict()
  failure(error)
  throw error
}

function activateProject(id: string, record: { workspace: Workspace; revision: string }) {
  projectId = id
  revision = record.revision
  const session = sessions.get(id)
  sessions.delete(id)
  replacing = true
  useEditor.setState(emptyEditor, true)
  useWorkspace.setState(isolateLegacyFiles(record.workspace), true)
  replacing = false
  if (session) useEditor.setState(syncTabs({ ...session.editor, visible: false }, record.workspace.files), true)
  useRuntime.setState(session?.runtime ?? useRuntime.getInitialState(), true)
  usePreviewOutput.setState(usePreviewOutput.getInitialState(), true)
  activateCheckpoints(id, database)
  activateAutopilot(id)
  useWorkspaceStorage.setState({ phase: 'saved', error: '', conflict: false, savedBytes: workspaceBytes(record.workspace) })
}

export async function refreshProjects() {
  if (!database || useWorkspaceStorage.getState().temporary || useProjects.getState().busy) return
  const directory = await database.directory()
  if (directory && !useProjects.getState().busy) useProjects.setState({ projects: directory.projects })
}

export async function changeProject(change: ProjectChange) {
  if (!database || useWorkspaceStorage.getState().temporary) throw new Error('Projects require IndexedDB storage.')
  if (useRuntime.getState().testRun?.running) throw new Error('Stop or finish the tests before changing projects.')
  if (useProjects.getState().busy || useRuntime.getState().taskId) throw new Error('Finish or pause the task before changing projects.')
  useProjects.setState({ busy: true })
  try {
    if (!await flushWorkspace(true)) throw new Error(useWorkspaceStorage.getState().error || 'Save this project before continuing.')
    if (change.kind === 'duplicate' && !await retryCheckpoints(change.id))
      throw new Error('Save pending checkpoints before duplicating the project.')
    const { directory, record } = await database.changeProject(change, projectId, revision)
    if (directory.active !== projectId) {
      if (change.kind !== 'delete' || change.id !== projectId)
        sessions.set(projectId, { editor: useEditor.getState(), runtime: useRuntime.getState() })
      activateProject(directory.active, record)
    }
    if (change.kind === 'delete') {
      for (const id of sessions.keys()) if (id === change.id || id.startsWith(change.id + '/')) sessions.delete(id)
      forgetCheckpoints(change.id)
      forgetAutopilot(change.id)
    }
    protectUnsaved(!!pending || [...sessions.values()].some(session => session.editor.tabs.some(dirtyTab)))
    useProjects.setState({ active: directory.active, projects: directory.projects })
  } catch (error) {
    if (error instanceof WorkspaceConflict) failure(error)
    throw new Error(message(error), { cause: error })
  } finally { useProjects.setState({ busy: false }) }
}
