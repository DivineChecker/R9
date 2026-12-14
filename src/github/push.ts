import { own } from '../shared.ts'
import type { FilesMap } from '../store/types.ts'
import { contentAt, type FileChange } from '../workspace/checkpoints.ts'
import { isBinaryImportPath, EXPANDED_LIMIT, FILE_LIMIT } from '../workspace/imports.ts'
import { redactKnownCredentials } from '../workspace/exports.ts'
import { parentPaths } from '../workspace/paths.ts'
import { MAX_FILE_CHARS } from '../workspace/writes.ts'
import type { GitChange, GitHubApi } from './api.ts'
import { branchName, pathIssue, type GitHubSource } from './repository.ts'

export type PushReview = {
  source: GitHubSource
  files: FilesMap
  branch: string
  message: string
  changes: FileChange[]
  excluded: { path: string; reason: string }[]
}
export type PushedBranch = { branch: string; commit: string }

async function checkRepository(api: GitHubApi, source: GitHubSource, branch: string) {
  const repository = await api.repository()
  if (repository.id !== source.id) throw new Error('This repository no longer matches the imported project.')
  if (repository.archived) throw new Error('This repository is archived.')
  const lower = branch.toLowerCase()
  if (lower === repository.defaultBranch.toLowerCase()) throw new Error('Rev9 Studio never pushes to the default branch.')
  if (lower === source.branch.toLowerCase()) throw new Error('Choose a new branch name that differs from the imported branch.')
}

async function checkTarget(api: GitHubApi, source: GitHubSource, branch: string) {
  await checkRepository(api, source, branch)
  const [base, target] = await Promise.all([api.reference(source.branch), api.reference(branch)])
  if (target) throw new Error('That branch already exists. Choose a new branch name.')
  if (base !== source.commit) throw new Error('The imported branch has moved or been removed. Reimport it into a new project and reapply your edits before pushing.')
}

function safeText(text: string, label: string, max: number, keys: string[]) {
  const value = text.trim()
  if (!value || value.length > max || /\0/.test(value)) throw new Error('Enter ' + label + ' of up to ' + max + ' characters.')
  if (redactKnownCredentials(value, keys) !== value) throw new Error('Remove the credential from ' + label + '.')
  return value
}

export async function preparePush(api: GitHubApi, source: GitHubSource, files: FilesMap, target: string,
  description: string, keys: string[]): Promise<PushReview> {
  const branch = branchName(target)
  if (redactKnownCredentials(branch, keys) !== branch) throw new Error('Remove the credential from the branch name.')
  const message = safeText(description, 'a commit message', 1000, keys)
  await checkTarget(api, source, branch)
  if (await api.commitTree(source.commit) !== source.tree) throw new Error('The imported tree does not match the GitHub commit.')
  const entries = await api.tree(source.tree)
  const remote = new Map(entries.map(entry => [entry.path, entry.type]))
  const changes: FileChange[] = []
  const excluded: PushReview['excluded'] = []
  let bytes = 0
  for (const path of [...new Set([...Object.keys(source.baseline), ...Object.keys(files)])].sort()) {
    const before = contentAt(source.baseline, path)
    const after = contentAt(files, path)
    if (before === after) continue
    let reason = pathIssue(path, keys)
    if (!reason && /(^|\/)\.github\/workflows(?:\/|$)/i.test(path)) reason = 'GitHub Actions workflow changes require separate permissions'
    if (!reason && before === null && (remote.has(path) || parentPaths(path).some(parent => remote.has(parent) && remote.get(parent) !== 'tree')))
      reason = 'Would replace an existing Git path'
    if (!reason && before !== null && remote.get(path) !== 'blob') reason = 'The imported file is missing from the Git tree'
    if (!reason && after !== null) {
      if (isBinaryImportPath(path) || /[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(after)) reason = 'Binary file or archive'
      else if (after.length > MAX_FILE_CHARS) reason = 'File exceeds the character limit'
      else if (redactKnownCredentials(after, keys) !== after) reason = 'Contains a recognized credential'
    }
    if (reason) { excluded.push({ path: redactKnownCredentials(path, keys), reason }); continue }
    if (after !== null) bytes += new TextEncoder().encode(after).length
    if (changes.length >= FILE_LIMIT || bytes > EXPANDED_LIMIT) throw new Error('This push exceeds 500 changes or 8 MiB of text.')
    changes.push({ path, before, after })
  }
  return { source, files, branch, message, changes, excluded }
}

export async function pushReviewed(api: GitHubApi, review: PushReview): Promise<PushedBranch> {
  const { source, branch, message, changes } = review
  if (!changes.length) throw new Error('There are no changes to push.')
  if (!changes.every(({ path, before, after }) => before === contentAt(source.baseline, path) && after === contentAt(review.files, path)))
    throw new Error('The files changed after review.')
  await checkTarget(api, source, branch)
  const executable = new Set(source.executable)
  const tree = changes.map(({ path, after }): GitChange => ({
    path,
    mode: executable.has(path) ? '100755' : '100644',
    type: 'blob',
    ...(after === null ? { sha: null } : { content: after }),
  }))
  const resultTree = await api.createTree(source.tree, tree)
  if (resultTree === source.tree) throw new Error('The reviewed changes did not produce a new Git tree.')
  const commit = await api.commit(resultTree, source.commit, message)
  // The only ref mutation is create-only. A concurrent ref creation cannot turn
  // this request into an update, even if the target was made the default branch.
  await checkRepository(api, source, branch)
  try { await api.createBranch(branch, commit) }
  catch (error) {
    const confirmed = await api.reference(branch).catch(() => null)
    if (confirmed !== commit) throw error
  }
  return { branch, commit }
}

export async function openReviewedPullRequest(api: GitHubApi, source: GitHubSource, pushed: PushedBranch,
  title: string, body: string, keys: string[]) {
  const subject = safeText(title, 'a pull request title', 240, keys)
  if (body.length > 20_000 || redactKnownCredentials(body, keys) !== body)
    throw new Error('Keep the pull request description within 20,000 characters and remove any credentials.')
  const repository = await api.repository()
  if (repository.id !== source.id || repository.archived) throw new Error('This repository is unavailable.')
  if (await api.reference(pushed.branch) !== pushed.commit) throw new Error('The pushed branch changed. Review it on GitHub before opening a pull request.')
  return api.pullRequest(pushed.branch, source.branch, subject, body.trim())
}
