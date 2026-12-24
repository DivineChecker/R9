import { accountKey } from './storage.ts'
import { validUsageLedger } from '../usage/ledger'
import { validGitHubSource } from '../github/repository'
import { latestTasks } from '../workspace/checkpoints'
import { emptyWorkspace, FIRST_PROJECT, projectName, type ProjectChange, type ProjectDirectory, type ProjectHistory } from './projectTypes'
import type { Workspace } from './types'

export const WORKSPACE_DATABASE = accountKey('rev9-studio-workspace')
const table = 'workspace'
const catalog = 'projects'
const historyKey = (id: string) => ['history', id]

type WorkspaceRecord = {
  revision: string
  workspace: Workspace
  verified: boolean
  legacyDigest: string | null
}
type Legacy = { read: () => string | null; remove: () => void }
export type WorkspaceDb = ReturnType<typeof workspaceDatabase>

export class WorkspaceConflict extends Error {
  constructor() {
    super('Another tab saved this workspace. Export your changes before reloading to get the latest copy.')
  }
}

type ProjectSnapshot = { directory: ProjectDirectory; record: WorkspaceRecord }
const defaultProject = { id: FIRST_PROJECT, name: 'Workspace' }
const missingProject = () => new Error('This project was deleted or could not be opened. Reopen Projects to refresh the list.')
const invalidWorkspace = () => new Error('The IndexedDB workspace could not be read safely.')

export function workspaceDatabase(name = WORKSPACE_DATABASE, factory: IDBFactory = indexedDB) {
  function transaction<T>(keys: IDBValidKey[], write: boolean, result: (data: unknown[], store: IDBObjectStore) => T) {
    return new Promise<T>((resolve, reject) => {
      const request = factory.open(name, 2)
      let blocked = false
      request.onblocked = () => {
        blocked = true
        reject(new Error('IndexedDB is blocked. Close other Rev9 tabs and retry.'))
      }
      request.onupgradeneeded = () => {
        if (blocked) request.transaction?.abort()
        else if (!request.result.objectStoreNames.contains(table)) request.result.createObjectStore(table)
      }
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const database = request.result
        try {
          if (blocked) return
          const tx = database.transaction(table, write ? 'readwrite' : 'readonly', { durability: 'strict' })
          let next: T
          let failure: unknown
          tx.oncomplete = () => resolve(next)
          tx.onabort = () => reject(failure ?? tx.error ?? new Error('The workspace transaction was aborted.'))
          const store = tx.objectStore(table)
          const reads = keys.map(key => store.get(key))
          reads[reads.length - 1].onsuccess = () => {
            try { next = result(reads.map(read => read.result), store) }
            catch (error) { failure = error; tx.abort() }
          }
        } catch (error) { reject(error) }
        finally { database.close() }
      }
    })
  }

  function parseRecord(value: unknown): WorkspaceRecord | undefined {
    if (value === undefined) return
    if (!object(value) || typeof value.revision !== 'string' || typeof value.verified !== 'boolean' || !validWorkspace(value.workspace))
      throw invalidWorkspace()
    return value as WorkspaceRecord
  }

  function parseDirectory(value: unknown): ProjectDirectory | undefined {
    if (value === undefined) return
    if (!object(value) || !Array.isArray(value.projects) || !value.projects.some(project => project?.id === value.active) ||
      !value.projects.every(project => object(project) && typeof project.id === 'string' && typeof project.name === 'string'))
      throw new Error('The saved project list could not be read safely.')
    return value as ProjectDirectory
  }

  function requiredRecord(value: unknown) {
    const record = parseRecord(value)
    if (!record?.verified) throw missingProject()
    return record
  }

  const directory = () => transaction([catalog], false, ([value]) => parseDirectory(value))
  const read = (id = FIRST_PROJECT) => transaction([id], false, ([value]) => parseRecord(value))

  return {
    read,
    directory,
    change: (update: (record: WorkspaceRecord | undefined) => WorkspaceRecord | undefined) =>
      transaction([catalog, FIRST_PROJECT], true, ([list, value], store) => {
        const previous = parseRecord(value)
        const next = update(previous)
        if (next && next !== previous) {
          if (list !== undefined) throw new WorkspaceConflict()
          store.put(next, FIRST_PROJECT)
        }
        return next
      }),
    save: (workspace: Workspace, expected: string, id = FIRST_PROJECT) =>
      transaction([id], true, ([value], store) => {
        const previous = parseRecord(value)
        if (!previous?.verified || previous.revision !== expected) throw new WorkspaceConflict()
        const next = { ...previous, revision: crypto.randomUUID(), workspace }
        store.put(next, id)
        return next
      }),
    initializeProjects: (history: ProjectHistory) => transaction([catalog, FIRST_PROJECT], true, ([list, first], store) => {
      const existing = parseDirectory(list)
      if (existing) return false
      requiredRecord(first)
      store.put({ active: FIRST_PROJECT, projects: [defaultProject] }, catalog)
      store.put({ ...history, tasks: latestTasks(history.tasks) }, historyKey(FIRST_PROJECT))
      return true
    }),
    async project(): Promise<ProjectSnapshot> {
      for (let attempt = 0; attempt < 4; attempt++) {
        const list = await directory()
        if (!list) throw missingProject()
        const current = await transaction([catalog, list.active], false, ([value, workspace]) => {
          const latest = parseDirectory(value)
          if (latest?.active === list.active) return { directory: latest, record: requiredRecord(workspace) }
        })
        if (current) return current
      }
      throw new Error('The active project changed in another tab. Retry opening the workspace.')
    },
    async changeProject(change: ProjectChange, active: string, expected: string): Promise<ProjectSnapshot> {
      const source = 'id' in change ? change.id : active
      const list = await directory()
      if (!list) throw missingProject()
      const replacement = change.kind === 'delete' && source === active ? list.projects.find(project => project.id !== source)?.id : undefined
      const keys = [catalog, active, source, historyKey(source), replacement ?? active]
      return transaction(keys, true, ([value, current, target, history, next], store) => {
        const latest = parseDirectory(value)
        if (!latest || !latest.projects.some(project => project.id === source)) throw missingProject()
        const activeRecord = requiredRecord(current)
        if (activeRecord.revision !== expected) throw new WorkspaceConflict()
        let record = activeRecord
        let selected = active
        let projects = latest.projects
        if (change.kind === 'rename') {
          const name = projectName(change.name)
          projects = projects.map(project => project.id === source ? { ...project, name } : project)
        } else if (change.kind === 'open') {
          record = requiredRecord(target)
          selected = source
        } else if (change.kind === 'delete') {
          projects = projects.filter(project => project.id !== source)
          if (source === active) {
            if (replacement && projects.some(project => project.id === replacement)) {
              selected = replacement
              record = requiredRecord(next)
            } else if (projects.length) {
              throw new Error('The project list changed in another tab. Reopen Projects and try again.')
            } else {
              selected = crypto.randomUUID()
              record = newRecord(emptyWorkspace)
              projects = [{ id: selected, name: 'Workspace' }]
              store.add(record, selected)
            }
          }
          store.delete(source)
          store.delete(historyKey(source))
        } else if (change.kind === 'create' || change.kind === 'duplicate') {
          const name = projectName(change.name)
          selected = crypto.randomUUID()
          record = newRecord(change.kind === 'create' ? (change.workspace ?? emptyWorkspace) : requiredRecord(target).workspace)
          projects = [...projects, { id: selected, name }]
          store.add(record, selected)
          if (change.kind === 'duplicate') {
            const saved = history as ProjectHistory | undefined
            if (saved?.tasks.length) store.put({ tasks: saved.tasks }, historyKey(selected))
          }
        }
        const directory = { active: selected, projects }
        store.put(directory, catalog)
        return { directory, record }
      })
    },
    history: (id: string, update?: (history: ProjectHistory) => ProjectHistory) =>
      transaction([catalog, historyKey(id)], !!update, ([value, previous], store) => {
        if (!parseDirectory(value)?.projects.some(project => project.id === id)) throw missingProject()
        const history = (previous as ProjectHistory | undefined) ?? { tasks: [] }
        const next = update ? update(history) : history
        if (update) store.put(next, historyKey(id))
        return next
      }),
  }
}

function newRecord(workspace: Workspace): WorkspaceRecord {
  if (!validWorkspace(workspace)) throw invalidWorkspace()
  return { revision: crypto.randomUUID(), workspace, verified: true, legacyDigest: null }
}

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const messages = (value: unknown) => Array.isArray(value) && value.every(message => object(message) &&
  typeof message.id === 'string' && (message.role === 'user' || message.role === 'assistant') && typeof message.text === 'string')
function validTree(tree: unknown): boolean {
  return object(tree) && typeof tree.active === 'string' &&
    (tree.lastPassing === undefined || (object(tree.lastPassing) && count(tree.lastPassing.created) &&
      tree.lastPassing.lastPassing === undefined && validTree(tree.lastPassing))) &&
    (tree.github === undefined || validGitHubSource(tree.github)) &&
    object(tree.files) && Object.values(tree.files).every(content => typeof content === 'string') &&
    Array.isArray(tree.folders) && tree.folders.every(folder => typeof folder === 'string')
}
function thread(value: Record<string, unknown>) {
  return (value.tree === undefined || validTree(value.tree)) &&
    (value.fileId === undefined || typeof value.fileId === 'string') &&
    messages(value.chat) && typeof value.memory === 'string' && count(value.summarized)
}

function validWorkspace(value: unknown): value is Workspace {
  return object(value) && thread(value) && validTree(value) &&
    (value.chatVersions === undefined || (object(value.chatVersions) && Object.entries(value.chatVersions).every(([id, versions]) =>
      object(versions) && count(versions.index) && Array.isArray(versions.others) && versions.index <= versions.others.length &&
      versions.others.every((item: unknown) => object(item) && thread(item) && Array.isArray(item.chat) && item.chat[0]?.id === id)))) &&
    (value.projectNotes === undefined || typeof value.projectNotes === 'string' && value.projectNotes.length <= 6000) &&
    (value.usage === undefined || validUsageLedger(value.usage)) &&
    (value.titles === undefined || (object(value.titles) && Object.values(value.titles).every(title => typeof title === 'string'))) &&
    Array.isArray(value.threads) && value.threads.every(item => object(item) && thread(item)) &&
    object(value.tokens) && count(value.tokens.input) && count(value.tokens.output)
}

export function legacyWorkspace(raw: string | null, initial: Workspace): Workspace {
  if (raw === null) return initial
  let previous: unknown
  try { previous = JSON.parse(raw) } catch { throw new Error('The existing workspace could not be read. Its original copy was kept.') }
  if (!object(previous)) throw new Error('The existing workspace has an invalid format. Its original copy was kept.')
  const workspace = { ...initial, ...previous }
  if (!validWorkspace(workspace)) throw new Error('The existing workspace has an invalid format. Its original copy was kept.')
  return workspace
}

export function workspaceBytes(workspace: Workspace) {
  return new TextEncoder().encode(JSON.stringify(workspace)).byteLength
}

async function digest(raw: string) {
  const value = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw))
  return Array.from(new Uint8Array(value), byte => byte.toString(16).padStart(2, '0')).join('')
}

async function releaseLegacy(record: WorkspaceRecord, legacy: Legacy) {
  if (!record.legacyDigest) return { record, migration: 'none' as const }
  try {
    const raw = legacy.read()
    if (raw === null) return { record, migration: 'verified' as const }
    if (await digest(raw) === record.legacyDigest && legacy.read() === raw) {
      legacy.remove()
      return { record, migration: 'verified' as const }
    }
  } catch { /* The verified workspace is still usable if old storage is locked. */ }
  return { record, migration: 'retained' as const }
}

// A draft record survives a crash between commit and verification. It is never
// authoritative until a separate read has returned the expected workspace.
export async function loadWorkspace(db: WorkspaceDb, legacy: Legacy, initial: Workspace) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const previous = await db.read()
    if (previous?.verified) return releaseLegacy(previous, legacy)
    const raw = legacy.read()
    const workspace = legacyWorkspace(raw, initial)
    const candidate = {
      revision: crypto.randomUUID(), workspace, verified: false,
      legacyDigest: raw === null ? null : await digest(raw),
    }
    const committed = await db.change(record =>
      !record?.verified && record?.revision === previous?.revision ? candidate : record)
    if (committed?.verified) return releaseLegacy(committed, legacy)
    if (committed?.revision !== candidate.revision) continue

    const readBack = await db.read()
    if (readBack?.revision !== candidate.revision) continue
    if (JSON.stringify(readBack.workspace) !== JSON.stringify(workspace))
      throw new Error('IndexedDB verification failed. The original workspace was kept.')
    if (legacy.read() !== raw) continue
    const verified = await db.change(record => record?.revision === candidate.revision
      ? { ...record, verified: true }
      : record)
    if (verified?.verified) return releaseLegacy(verified, legacy)
  }
  throw new Error('Workspace migration was interrupted by another tab. Close other Rev9 tabs and retry.')
}
