import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { gitHubFixture } from './fixtures/github.mjs'

registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith('.') && !/\.\w+$/.test(name) ? name + '.ts' : name, context)
  },
})
const { githubApi, fineGrainedToken } = await import('../src/github/api.ts')
const { importBranch } = await import('../src/github/import.ts')
const { preparePush, pushReviewed, openReviewedPullRequest } = await import('../src/github/push.ts')
const { repositoryOf, branchName } = await import('../src/github/repository.ts')
const { workspaceDatabase, loadWorkspace } = await import('../src/store/workspaceDb.ts')
const { emptyWorkspace } = await import('../src/store/projectTypes.ts')

async function fixture(branch = 'development/sample') {
  const data = gitHubFixture()
  const signal = new AbortController().signal
  const api = githubApi(data.repo, data.token, signal, data.fetch)
  const imported = await importBranch(api, data.repo, branch, [data.token], signal)
  return { ...data, api, imported, source: imported.source }
}

test('GitHub input accepts only GitHub repo paths, fine-grained tokens and valid refs', () => {
  assert.deepEqual(repositoryOf('https://github.com/fixture/demo.git'), { owner: 'fixture', repo: 'demo' })
  for (const raw of ['https://example.invalid/fixture/demo', 'https://github.com@evil.invalid/fixture/demo',
    'fixture/demo/private', 'fixture/../', 'fixture/demo?query=1']) assert.throws(() => repositoryOf(raw))
  for (const raw of ['refs/heads/main', '../main', 'main..foo', 'a/b.lock', '/main', 'a//b', 'bad branch'])
    assert.throws(() => branchName(raw))
  assert.equal(branchName('rev9/feature'), 'rev9/feature')
  assert.throws(() => fineGrainedToken('ghp_do_not_use_classic_tokens'))
})

test('imports an exact branch into a durable project and excludes credentials and special entries', async () => {
  const { token, base, imported, source, state, files } = await fixture()
  assert.equal(source.branch, 'development/sample')
  assert.equal(source.commit, base)
  assert.deepEqual(Object.keys(imported.tree.files), ['run.sh', 'obsolete.txt', '.github/workflows/ci.yml'])
  assert.equal(imported.tree.files['run.sh'], files['run.sh'])
  assert.deepEqual(source.executable, ['run.sh'])
  assert.deepEqual(imported.skipped.map(item => item.path).sort(), ['.env', 'link', 'photo.png', 'sensitive.txt'])
  assert.equal(state.calls.filter(call => call.path.startsWith('/git/blobs/')).length, 4)
  const db = workspaceDatabase('github-project-fixture')
  await loadWorkspace(db, { read: () => null, remove: () => {} }, emptyWorkspace)
  await db.initializeProjects({ tasks: [] })
  const { record, directory } = await db.project()
  const added = await db.changeProject({ kind: 'create', name: 'GitHub sample', workspace: {
    ...emptyWorkspace, ...imported.tree, github: source,
  } }, directory.active, record.revision)
  assert.deepEqual((await db.project()).record.workspace.github, source)
  assert.ok(!JSON.stringify(added.record).includes(token))
})

test('review uses reads, and approval makes one commit and creates a new ref without disturbing skipped files', async () => {
  const { api, source, state, base, tree, nextTree, nextCommit, token } = await fixture()
  const files = {
    'run.sh': 'echo changed\n',
    'new.txt': 'Hello\n',
    'link/a.txt': 'Cannot replace the remote symlink',
    '.github/workflows/ci.yml': 'Cannot edit workflows with minimal permissions',
    'local.txt': token,
  }
  const review = await preparePush(api, source, files, 'rev9/change', 'Update source', [token])
  assert.deepEqual(review.changes.map(item => item.path), ['new.txt', 'obsolete.txt', 'run.sh'])
  assert.deepEqual(review.excluded.map(item => item.path), ['.github/workflows/ci.yml', 'link/a.txt', 'local.txt'])
  assert.equal(state.calls.some(call => call.method !== 'GET'), false)
  const pushed = await pushReviewed(api, review)
  assert.deepEqual(pushed, { branch: 'rev9/change', commit: nextCommit })
  const writes = state.calls.filter(call => call.method !== 'GET')
  assert.deepEqual(writes, [
    { method: 'POST', path: '/git/trees', body: { base_tree: tree, tree: [
      { mode: '100644', path: 'new.txt', type: 'blob', content: 'Hello\n' },
      { mode: '100644', path: 'obsolete.txt', type: 'blob', sha: null },
      { mode: '100755', path: 'run.sh', type: 'blob', content: 'echo changed\n' },
    ] } },
    { method: 'POST', path: '/git/commits', body: { message: 'Update source', parents: [base], tree: nextTree } },
    { method: 'POST', path: '/git/refs', body: { ref: 'refs/heads/rev9/change', sha: nextCommit } },
  ])
  assert.equal(state.branches.get('main'), base)
  assert.equal(await openReviewedPullRequest(api, source, pushed, 'Update sample', 'Change description', [token]), 17)
  assert.deepEqual(state.calls.at(-1).body, { base: 'development/sample', head: 'rev9/change', title: 'Update sample', body: 'Change description' })
})

test('rejects default, existing and stale branches before writes', async () => {
  const { api, state, source } = await fixture()
  const files = { ...source.baseline, 'new.js': 'example\n' }
  await assert.rejects(preparePush(api, source, files, 'MAIN', 'Update', []), /default branch/)
  await assert.rejects(preparePush(api, source, files, 'development/sample', 'Update', []), /imported branch/)
  const plan = await preparePush(api, source, files, 'rev9/new', 'Update', [])
  state.branches.set('rev9/new', source.commit)
  await assert.rejects(pushReviewed(api, plan), /already exists/)
  state.branches.delete('rev9/new')
  state.branches.set(source.branch, 'e'.repeat(40))
  await assert.rejects(pushReviewed(api, plan), /has moved/)
  assert.equal(state.calls.some(call => call.method !== 'GET'), false)
})

test('checks the default again after commit and never overwrites a concurrent branch', async () => {
  const fixture1 = await fixture()
  const fixture2 = await fixture()
  for (const { api, state, source } of [fixture1, fixture2]) {
    const plan = await preparePush(api, source, { ...source.baseline, 'new.js': '' }, 'rev9/new', 'Update', [])
    if (state === fixture1.state) {
      state.onCommit = () => { state.repository.default_branch = 'rev9/new' }
      await assert.rejects(pushReviewed(api, plan), /default branch/)
      assert.ok(!state.calls.some(call => call.path === '/git/refs'))
    } else {
      const unrelated = 'f'.repeat(40)
      state.onBranch = branch => { state.branches.set(branch, unrelated) }
      await assert.rejects(pushReviewed(api, plan), /HTTP 422/)
      assert.equal(state.branches.get('rev9/new'), unrelated)
      assert.equal(state.calls.filter(call => call.path === '/git/refs').length, 1)
    }
    assert.ok(state.calls.every(call => ['GET', 'POST'].includes(call.method)))
  }
})
