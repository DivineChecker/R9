import { own } from '../shared.ts'
import { binaryOverhead, pack } from '../workspace/content.ts'
import { cleanPath } from '../workspace/paths.ts'
import { draftTree, MAX_FILE_CHARS, writeFile, type FileTree } from '../workspace/writes.ts'

export const limits = { files: 500, bytes: 8 * 1024 * 1024, chars: MAX_FILE_CHARS, binaryBytes: Math.floor((MAX_FILE_CHARS - binaryOverhead) / 4) * 3 }
export type PendingFile = { path: string; before: string | null; after: string; size: number }
export type PendingRun = { id: string; taskId?: string; label: string; failed: boolean; changes: PendingFile[] }

export function checkedPath(value: unknown) {
  const path = cleanPath(value)
  if (path !== value || path.split('/').some(part => part.trim() !== part) ||
    /[\u202a-\u202e\u2066-\u2069]|%(?:2e|2f|5c|00)/i.test(path))
    throw new Error('Invalid sandbox path.')
  return path
}

// The worker is untrusted. Recompute names, sizes and originals in the host.
export function validateOutputs(raw: unknown, tree: FileTree, pending: PendingRun[] = []) {
  if (!Array.isArray(raw) || raw.length > limits.files) throw new Error('Invalid sandbox output or too many files.')
  const draft = draftTree(tree)
  const changes: PendingFile[] = []
  const seen = new Set<string>()
  let count = 0, size = 0
  for (const run of pending) for (const item of run.changes) { count++; size += item.size }
  for (const file of raw) {
    const path = checkedPath(file?.path)
    if (seen.has(path)) throw new Error('Duplicate sandbox output.')
    seen.add(path)
    const data = file.content
    if (!(data instanceof Uint8Array) || !(data.buffer instanceof ArrayBuffer) || data.length > limits.chars * 3)
      throw new Error('Invalid or oversized sandbox output.')
    const after = pack(data)
    const before = own(tree.files, path) ? tree.files[path] : null
    if (after === before) continue
    size += data.length
    if (++count > limits.files || size > limits.bytes)
      throw new Error('Pending files exceed 500 files or 8 MiB. Review earlier runs before trying again.')
    writeFile(draft, path, after)
    changes.push({ path, before, after, size: data.length })
  }
  return changes
}

export function acceptOutputs(tree: FileTree, selected: PendingFile[], allowChanged = false) {
  const next = draftTree(tree)
  for (const item of selected) {
    const path = checkedPath(item.path)
    const current = own(tree.files, path) ? tree.files[path] : null
    if (!allowChanged && current !== item.before && current !== item.after)
      throw new Error('The workspace changed after this run. Review the current contents first.')
    writeFile(next, path, item.after)
  }
  return next
}
