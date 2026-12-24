import { isBinaryImportPath, FILE_LIMIT, EXPANDED_LIMIT } from '../workspace/imports.ts'
import { redactKnownCredentials } from '../workspace/exports.ts'
import { MAX_FILE_CHARS, writeFile, type FileTree } from '../workspace/writes.ts'
import type { GitHubApi } from './api.ts'
import { branchName, pathIssue, type GitHubSource, type Repository } from './repository.ts'

export type GitHubImport = {
  source: GitHubSource
  tree: FileTree
  skipped: { path: string; reason: string }[]
}
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const batchSize = 4

export async function importBranch(api: GitHubApi, repo: Repository, requested: string, keys: string[],
  signal: AbortSignal, progress = (_done: number, _total: number) => {}): Promise<GitHubImport> {
  const repository = await api.repository()
  const branch = requested.trim() ? branchName(requested) : repository.defaultBranch
  if (redactKnownCredentials(branch, keys) !== branch) throw new Error('The branch name contains a recognized credential.')
  const commit = await api.reference(branch)
  if (!commit) throw new Error('That branch does not exist or is unavailable to the token.')
  const tree = await api.commitTree(commit)
  const entries = await api.tree(tree)
  const imported: FileTree = { files: {}, folders: [] }
  const executable: string[] = []
  const skipped: GitHubImport['skipped'] = []
  const skip = (path: string, reason: string) => skipped.push({ path: redactKnownCredentials(path, keys).slice(0, 240), reason })

  let byteBudget = EXPANDED_LIMIT
  const candidates = entries.filter(entry => {
    if (entry.type === 'tree') return false
    const issue = pathIssue(entry.path, keys)
    if (issue) { skip(entry.path, issue); return false }
    if (entry.type !== 'blob' || !['100644', '100755'].includes(entry.mode)) {
      skip(entry.path, 'Submodule, symlink, or unsupported Git file')
      return false
    }
    if (isBinaryImportPath(entry.path)) { skip(entry.path, 'Binary file or archive'); return false }
    if (entry.size === null || entry.size > MAX_FILE_CHARS * 3) { skip(entry.path, 'File exceeds the import limit'); return false }
    return true
  })

  progress(0, candidates.length)
  let loaded = 0
  for (let i = 0; i < candidates.length; i += batchSize) {
    const batch = candidates.slice(i, i + batchSize).filter(entry => {
      if (loaded >= FILE_LIMIT) { skip(entry.path, 'Repository import reached 500 files'); return false }
      if (entry.size! > byteBudget) { skip(entry.path, 'Repository import reached 8 MiB'); return false }
      byteBudget -= entry.size!
      loaded++
      return true
    })
    signal.throwIfAborted()
    const contents = await Promise.all(batch.map(entry => api.blob(entry.sha, entry.size!)))
    for (const [index, entry] of batch.entries()) {
      const bytes = contents[index]
      let content: string
      try { content = decoder.decode(bytes) }
      catch { skip(entry.path, 'Binary or non-UTF-8 file'); continue }
      if (/[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(content)) { skip(entry.path, 'Binary file'); continue }
      if (content.length > MAX_FILE_CHARS) { skip(entry.path, 'File exceeds the character limit'); continue }
      if (redactKnownCredentials(content, keys) !== content) { skip(entry.path, 'Contains a recognized credential'); continue }
      writeFile(imported, entry.path, content, true)
      if (entry.mode === '100755') executable.push(entry.path)
    }
    progress(Math.min(i + batchSize, candidates.length), candidates.length)
  }
  signal.throwIfAborted()
  if (!Object.keys(imported.files).length) throw new Error('No supported text files were available to import.')
  const source = { ...repo, id: repository.id, branch, commit, tree, baseline: { ...imported.files }, executable }
  return { source, tree: imported, skipped }
}
