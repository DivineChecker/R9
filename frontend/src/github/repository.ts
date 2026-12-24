import { checkedPath } from '../sandbox/outputs.ts'
import type { FilesMap } from '../store/types.ts'
import { isCredentialPath, redactKnownCredentials } from '../workspace/exports.ts'

export type Repository = { owner: string; repo: string }
export type GitHubSource = Repository & {
  id: number
  branch: string
  commit: string
  tree: string
  baseline: FilesMap
  executable: string[]
}

export const object = (data: unknown): data is Record<string, unknown> =>
  typeof data === 'object' && data !== null && !Array.isArray(data)

export const repositoryPart = /^(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/

export function repositoryOf(raw: string): Repository {
  let value = raw.trim()
  if (value.startsWith('https://github.com/')) value = value.slice('https://github.com/'.length)
  value = value.replace(/\/$/, '').replace(/\.git$/, '')
  const [owner, repo, extra] = value.split('/')
  if (!repositoryPart.test(owner ?? '') || !repositoryPart.test(repo ?? '') || extra !== undefined)
    throw new Error('Enter a GitHub repository as owner/repo or an https://github.com repository URL.')
  return { owner, repo }
}

export function branchName(raw: string) {
  const name = raw.trim()
  if (!name || name.length > 240 || name === '@' || name === 'HEAD' || /[\s~^:?*\[\\\x00-\x1f\x7f]/.test(name) ||
    name.startsWith('-') || name.startsWith('refs/') || /[\u202a-\u202e\u2066-\u2069]/.test(name) || name.includes('..') || name.includes('@{') || name.endsWith('.') ||
    name.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.lock')))
    throw new Error('Enter a valid Git branch name.')
  return name
}

export const isSha = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value)
export function sha(value: unknown) {
  if (!isSha(value)) throw new Error('GitHub returned an invalid object ID.')
  return value
}

export function pathIssue(path: string, keys: string[]) {
  try { checkedPath(path) } catch { return 'Unsafe workspace path' }
  if (/(^|\/)(?:\.git|node_modules)(\/|$)/i.test(path)) return 'Excluded directory'
  if (isCredentialPath(path) || redactKnownCredentials(path, keys) !== path) return 'Sensitive path'
  return ''
}

export function validGitHubSource(value: unknown): value is GitHubSource {
  if (!object(value) || typeof value.owner !== 'string' || !repositoryPart.test(value.owner) ||
    typeof value.repo !== 'string' || !repositoryPart.test(value.repo) || typeof value.id !== 'number' ||
    !Number.isSafeInteger(value.id) || value.id <= 0 || typeof value.branch !== 'string' ||
    !isSha(value.commit) || !isSha(value.tree) || !object(value.baseline) ||
    !Array.isArray(value.executable)) return false
  try {
    if (branchName(value.branch) !== value.branch) return false
    const baseline = value.baseline
    return Object.entries(baseline).every(([path, content]) => checkedPath(path) === path && typeof content === 'string') &&
      value.executable.every(path => typeof path === 'string' && Object.hasOwn(baseline, path))
  } catch { return false }
}
