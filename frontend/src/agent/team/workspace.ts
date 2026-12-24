import { checkedPath } from '../../sandbox/outputs'
import { own } from '../../shared'
import type { FileChange } from '../../workspace/checkpoints'
import { contentAt } from '../../workspace/checkpoints'
import { dirtyTab, type EditorSession } from '../../workspace/editor'
import { matches, parentPaths } from '../../workspace/paths'
import { draftTree, writeFile, type FileTree } from '../../workspace/writes'

export function assignedWorkspace(source: FileTree, paths: string[]): FileTree {
  return {
    files: Object.fromEntries(paths.filter(path => own(source.files, path)).map(path => [path, source.files[path]])),
    folders: [...new Set(paths.flatMap(parentPaths))].filter(path => source.folders.includes(path)),
  }
}

export function stagedChanges(before: FileTree, after: FileTree) {
  const changes: FileChange[] = []
  for (const path of new Set([...Object.keys(before.files), ...Object.keys(after.files)])) {
    const original = contentAt(before.files, path)
    const updated = contentAt(after.files, path)
    if (original !== updated) changes.push({ path, before: original, after: updated })
  }
  return changes
}

export function planAgentMerge(current: FileTree, editor: EditorSession, changes: FileChange[]) {
  const tree = draftTree(current)
  const conflicts: string[] = []
  const applied: string[] = []
  const dirty = editor.tabs.filter(dirtyTab).map(tab => tab.path)
  for (const { path, before, after } of changes) {
    checkedPath(path)
    const saved = contentAt(current.files, path)
    if (saved === after) continue
    if (dirty.some(draft => matches(path, draft) || matches(draft, path)) || saved !== before) { conflicts.push(path); continue }
    try {
      if (after === null) delete tree.files[path]
      else writeFile(tree, path, after)
      applied.push(path)
    } catch { conflicts.push(path) }
  }
  return conflicts.length ? { conflicts, applied: [], tree: null } : { conflicts, applied, tree }
}
