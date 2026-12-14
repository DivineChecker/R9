import { own } from '../shared.ts'
import type { FilesMap, Workspace } from '../store/types'
import { matches, parentPaths } from './paths.ts'

export const CHECKPOINT_LIMIT = 20

export type Snapshot = Pick<Workspace, 'files' | 'folders' | 'active'>
export type FileChange = { path: string; before: string | null; after: string | null }
export type Checkpoint = {
  id: string
  created: number
  status: 'completed' | 'stopped' | 'failed'
  changes: FileChange[]
  addedFolders: string[]
  deletedFolders: string[]
  previousActive: string
}

export function snapshot({ files, folders, active }: Snapshot): Snapshot {
  return { files: { ...files }, folders: [...folders], active }
}

export const contentAt = (files: FilesMap, path: string) => own(files, path) ? files[path] : null

// Only the changed parts of each snapshot need to survive the task. Null means
// absent, which is distinct from a newly created or deleted empty file.
export function compareTask(id: string, created: number, status: Checkpoint['status'], before: Snapshot, after: Snapshot): Checkpoint {
  const changes: FileChange[] = []
  for (const path of new Set([...Object.keys(before.files), ...Object.keys(after.files)])) {
    const a = contentAt(before.files, path)
    const b = contentAt(after.files, path)
    if (a !== b) changes.push({ path, before: a, after: b })
  }
  changes.sort((a, b) => a.path.localeCompare(b.path))
  const oldDirs = new Set(before.folders)
  const newDirs = new Set(after.folders)
  return {
    id, created, status, changes, previousActive: before.active,
    addedFolders: after.folders.filter(path => !oldDirs.has(path)),
    deletedFolders: before.folders.filter(path => !newDirs.has(path)),
  }
}

// Edits made while a task is paused belong to the user. Move those paths
// into the baseline so reverting the resumed task preserves those edits.
export function preserveLaterEdits(before: Snapshot, pause: Snapshot, current: Snapshot): Snapshot {
  const updated = snapshot(before)
  const delta = compareTask('', 0, 'stopped', pause, current)
  for (const file of delta.changes) {
    if (file.after === null) delete updated.files[file.path]
    else updated.files[file.path] = file.after
  }
  const deleted = new Set(delta.deletedFolders)
  updated.folders = [...new Set([...updated.folders.filter(path => !deleted.has(path)), ...delta.addedFolders])]
  return updated
}

export function planRevert(checkpoint: Checkpoint, current: Snapshot, only?: string) {
  const selected = checkpoint.changes.filter(item => only === undefined || item.path === only)
  const pending = selected.filter(item => contentAt(current.files, item.path) !== item.before)
  const conflicts = pending.filter(item => contentAt(current.files, item.path) !== item.after).map(item => item.path)
  const files = { ...current.files }
  const dirs = new Set(current.folders)
  const blocked = new Set<string>()
  const removed: string[] = []
  const restored: string[] = []

  // Apply deletions first so a task that replaced a file with a directory
  // can be undone in a single operation. Never recursively remove later work.
  for (const item of pending) if (item.before === null) delete files[item.path]
  const relevant = (dir: string) => only === undefined || matches(only, dir)
  const candidates = checkpoint.addedFolders.filter(relevant).sort((a, b) => b.length - a.length)
  for (const dir of candidates) {
    if (!dirs.has(dir)) continue
    if (Object.keys(files).some(path => matches(path, dir))) continue
    if ([...dirs].some(path => path !== dir && matches(path, dir))) continue
    dirs.delete(dir)
    removed.push(dir)
  }
  function ensureFolder(dir: string) {
    if (own(files, dir)) blocked.add(dir)
    else if (!dirs.has(dir)) { dirs.add(dir); restored.push(dir) }
  }
  for (const dir of checkpoint.deletedFolders.filter(relevant)) {
    for (const parent of parentPaths(dir)) ensureFolder(parent)
    ensureFolder(dir)
  }
  for (const item of pending) {
    if (item.before === null) continue
    if (dirs.has(item.path)) blocked.add(item.path)
    for (const parent of parentPaths(item.path)) ensureFolder(parent)
    files[item.path] = item.before
  }
  const active = own(files, current.active) ? current.active :
    pending.some(item => item.path === checkpoint.previousActive && item.before !== null) ? checkpoint.previousActive : ''
  const next = { files, folders: [...dirs], active }
  return {
    pending, conflicts, removed, restored, blocked: [...blocked],
    changed: Boolean(pending.length || removed.length || restored.length),
    next: blocked.size ? null : next,
  }
}

export function latestTasks(tasks: Checkpoint[]) {
  return [...new Map(tasks.map(task => [task.id, task])).values()]
    .sort((a, b) => b.created - a.created).slice(0, CHECKPOINT_LIMIT)
}
