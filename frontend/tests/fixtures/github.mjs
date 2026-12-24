export function gitHubFixture() {
  const repo = { owner: 'fixture', repo: 'demo' }
  const token = 'github_pat_browser_fixture_value_123456'
  const base = 'a'.repeat(40)
  const tree = 'b'.repeat(40)
  const nextTree = 'c'.repeat(40)
  const nextCommit = 'd'.repeat(40)
  const missing = Response.json({ message: 'Fixture not found' }, { status: 404 })
  const files = {
    'run.sh': '#!/bin/sh\r\necho original\r\n',
    'obsolete.txt': 'Remove this test file\n',
    '.github/workflows/ci.yml': 'name: fixture\n',
    '.env': 'PASSWORD=fixture_value',
    'photo.png': 'not fetched',
    'sensitive.txt': 'value=' + token,
  }
  const entries = []
  const blobs = new Map()
  for (const [path, text] of Object.entries(files)) {
    const sha = String(entries.length + 1).repeat(40)
    const bytes = new TextEncoder().encode(text)
    entries.push({ type: 'blob', mode: path === 'run.sh' ? '100755' : '100644', path, sha, size: bytes.length })
    blobs.set(sha, { sha, size: bytes.length, encoding: 'base64', content: btoa(String.fromCharCode(...bytes)) })
  }
  entries.push({ type: 'blob', mode: '120000', path: 'link', sha: '9'.repeat(40), size: 3 })
  const state = {
    repository: { id: 42, full_name: 'fixture/demo', default_branch: 'main', archived: false },
    branches: new Map([['main', base], ['development/sample', base]]), entries, calls: [], onCommit: () => {},
    onBranch: () => {},
  }
  async function fetch(input, init) {
    const url = new URL(input)
    if (url.origin !== 'https://api.github.com' || !url.pathname.startsWith('/repos/fixture/demo') ||
      init.headers.Authorization !== 'Bearer ' + token || init.redirect !== 'error' || init.credentials !== 'omit')
      throw new Error('Unexpected request from fixture.')
    const path = url.pathname.slice('/repos/fixture/demo'.length)
    const body = init.body ? JSON.parse(init.body) : null
    state.calls.push({ path, method: init.method, body })
    if (init.method === 'GET') {
      if (path === '') return Response.json(state.repository)
      if (path.startsWith('/git/ref/heads/')) {
        const branch = decodeURIComponent(path.slice('/git/ref/heads/'.length))
        return state.branches.has(branch)
          ? Response.json({ ref: 'refs/heads/' + branch, object: { type: 'commit', sha: state.branches.get(branch) } })
          : missing.clone()
      }
      if (path === '/git/commits/' + base) return Response.json({ sha: base, tree: { sha: tree } })
      if (path === '/git/trees/' + tree && url.searchParams.get('recursive') === '1')
        return Response.json({ sha: tree, truncated: false, tree: state.entries })
      if (path.startsWith('/git/blobs/')) return Response.json(blobs.get(path.slice('/git/blobs/'.length)))
    }
    if (init.method === 'POST') {
      if (path === '/git/trees') return Response.json({ sha: nextTree }, { status: 201 })
      if (path === '/git/commits') {
        state.onCommit()
        return Response.json({ sha: nextCommit }, { status: 201 })
      }
      if (path === '/git/refs') {
        const branch = body.ref.slice('refs/heads/'.length)
        state.onBranch(branch)
        if (state.branches.has(branch)) return Response.json({ message: 'Ref already exists' }, { status: 422 })
        state.branches.set(branch, body.sha)
        return Response.json({ ref: body.ref, object: { sha: body.sha } }, { status: 201 })
      }
      if (path === '/pulls') return Response.json({ number: 17 }, { status: 201 })
    }
    return missing.clone()
  }
  return { repo, token, base, tree, nextTree, nextCommit, state, files, fetch }
}
