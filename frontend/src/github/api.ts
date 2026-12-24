import { branchName, object, repositoryPart, sha, type Repository } from './repository.ts'

const origin = 'https://api.github.com'

export function fineGrainedToken(value: string) {
  const token = value.trim()
  if (!/^github_pat_[A-Za-z0-9_]{20,500}$/.test(token))
    throw new Error('Enter a GitHub fine-grained personal access token.')
  return token
}

export function githubApi(repository: Repository, secret: string, signal: AbortSignal, request: typeof fetch = fetch) {
  const token = fineGrainedToken(secret)
  const repo = repository
  if (!repositoryPart.test(repo.owner) || !repositoryPart.test(repo.repo)) throw new Error('Invalid GitHub repository.')
  const root = '/repos/' + encodeURIComponent(repo.owner) + '/' + encodeURIComponent(repo.repo)

  async function json(path: string, operation: string, body?: object, missing = false): Promise<unknown> {
    signal.throwIfAborted()
    if ((root + path).includes(token) || (body && JSON.stringify(body).includes(token)))
      throw new Error('Keep tokens out of repository data and messages.')
    let response: Response
    try {
      response = await request(origin + root + path, {
        method: body ? 'POST' : 'GET',
        headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + token,
          ...(body ? { 'Content-Type': 'application/json' } : {}) },
        credentials: 'omit', redirect: 'error', cache: 'no-store',
        signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
    } catch {
      signal.throwIfAborted()
      throw new Error(operation + ' could not contact GitHub or timed out.')
    }
    if (missing && response.status === 404) return null
    if (!response.ok) {
      const status = response.status
      const reason = status === 401 ? 'Check that the token is valid and has not expired.' :
        status === 429 || response.headers.get('x-ratelimit-remaining') === '0' ? 'GitHub rate limit reached. Wait before retrying.' :
        status === 403 ? 'Check the token’s repository access, approval, and permissions.' :
        status === 404 ? 'The repository or branch is unavailable to this token.' :
        status === 409 || status === 422 ? 'GitHub rejected the operation. Check the repository rules and branch state.' :
        'Try again after checking GitHub and the repository.'
      throw new Error(operation + ' failed (HTTP ' + status + '). ' + reason)
    }
    try { return await response.json() }
    catch { throw new Error(operation + ' returned an invalid response.') }
  }

  return {
    async repository() {
      const data = await json('', 'Read repository')
      if (!object(data) || typeof data.id !== 'number' || !Number.isSafeInteger(data.id) || data.id <= 0 ||
        typeof data.full_name !== 'string' || data.full_name.toLowerCase() !== (repo.owner + '/' + repo.repo).toLowerCase() ||
        typeof data.default_branch !== 'string' || typeof data.archived !== 'boolean')
        throw new Error('GitHub returned unexpected repository information.')
      return { id: data.id, defaultBranch: branchName(data.default_branch), archived: data.archived }
    },
    async reference(branch: string) {
      const name = branchName(branch)
      const ref = 'refs/heads/' + name
      const data = await json('/git/ref/heads/' + name.split('/').map(encodeURIComponent).join('/'), 'Read branch', undefined, true)
      if (data === null) return null
      if (!object(data) || data.ref !== ref || !object(data.object) || data.object.type !== 'commit')
        throw new Error('GitHub did not return the exact requested branch.')
      return sha(data.object.sha)
    },
    async commitTree(commit: string) {
      const data = await json('/git/commits/' + sha(commit), 'Read commit')
      if (!object(data) || data.sha !== commit || !object(data.tree)) throw new Error('GitHub returned unexpected commit information.')
      return sha(data.tree.sha)
    },
    async tree(tree: string) {
      const data = await json('/git/trees/' + sha(tree) + '?recursive=1', 'Read file tree')
      if (!object(data) || data.sha !== tree || !Array.isArray(data.tree) ||
        data.truncated !== false || data.tree.length > 10_000) throw new Error('GitHub returned an incomplete or oversized file tree (limit 10,000 entries).')
      const paths = new Set<string>()
      return data.tree.map(item => {
        if (!object(item) || typeof item.path !== 'string' || !item.path || item.path.length > 4096 ||
          typeof item.mode !== 'string' || !['blob', 'tree', 'commit'].includes(String(item.type)) || paths.has(item.path))
          throw new Error('GitHub returned an invalid tree entry.')
        paths.add(item.path)
        const size = typeof item.size === 'number' && Number.isSafeInteger(item.size) && item.size >= 0 ? item.size : null
        return { path: item.path, mode: item.mode, type: String(item.type), sha: sha(item.sha), size }
      })
    },
    async blob(id: string, size: number) {
      const data = await json('/git/blobs/' + sha(id), 'Read file')
      if (!object(data) || data.sha !== id || data.size !== size || data.encoding !== 'base64' ||
        typeof data.content !== 'string' || data.content.length > Math.ceil(size / 3) * 5 + 120)
        throw new Error('GitHub returned an invalid or oversized file.')
      let bytes: Uint8Array
      try { bytes = Uint8Array.from(atob(data.content), char => char.charCodeAt(0)) }
      catch { throw new Error('GitHub returned an invalid file encoding.') }
      if (bytes.length !== size) throw new Error('GitHub returned a file of an unexpected size.')
      return bytes
    },
    async createTree(base: string, tree: GitChange[]) {
      const data = await json('/git/trees', 'Create Git tree', { base_tree: sha(base), tree })
      return sha(object(data) ? data.sha : null)
    },
    async commit(tree: string, base: string, message: string) {
      const data = await json('/git/commits', 'Create commit', { tree: sha(tree), parents: [sha(base)], message })
      return sha(object(data) ? data.sha : null)
    },
    async createBranch(branch: string, commit: string) {
      const ref = 'refs/heads/' + branchName(branch)
      const data = await json('/git/refs', 'Create branch', { ref, sha: sha(commit) })
      if (!object(data) || data.ref !== ref || !object(data.object) || data.object.sha !== commit)
        throw new Error('GitHub did not confirm the new branch. Check the repository before retrying.')
    },
    async pullRequest(head: string, base: string, title: string, body: string) {
      const data = await json('/pulls', 'Open pull request', { head: branchName(head), base: branchName(base), title, body })
      if (!object(data) || typeof data.number !== 'number' || !Number.isSafeInteger(data.number) || data.number < 1)
        throw new Error('GitHub did not confirm the pull request. Check the repository before retrying.')
      return data.number
    },
  }
}

export type GitHubApi = ReturnType<typeof githubApi>
export type GitChange = { path: string; mode: '100644' | '100755'; type: 'blob' } &
  ({ content: string } | { sha: null })
