import { own } from '../shared.ts'
import type { Workspace } from '../store/types'
import { parentPaths } from './paths.ts'

export const MAX_FILE_CHARS = 750_000
export type FileTree = Pick<Workspace, 'files' | 'folders'>

// The agent and importer use the same write constraints. Mutate a private
// working copy so a batch can be validated before a single store update.
export function draftTree({ files, folders }: FileTree): FileTree {
  return { files: { ...files }, folders: [...folders] }
}

export function writeFolder(tree: FileTree, path: string) {
  const dirs = [...parentPaths(path), path]
  if (dirs.some(dir => own(tree.files, dir))) throw new Error('A file blocks this folder.')
  for (const dir of dirs) if (!tree.folders.includes(dir)) tree.folders.push(dir)
}

export function writeFile(tree: FileTree, path: string, content: string, createOnly = false) {
  if (content.length > MAX_FILE_CHARS) throw new Error('A file can contain up to 750,000 characters.')
  if (tree.folders.includes(path) || (createOnly && own(tree.files, path))) throw new Error('That path already exists.')
  const parents = parentPaths(path)
  if (parents.some(parent => own(tree.files, parent))) throw new Error('A parent path is a file.')
  for (const dir of parents) if (!tree.folders.includes(dir)) tree.folders.push(dir)
  tree.files[path] = content
}
