import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'

registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith('.') && !/\.\w+$/.test(name) ? name + '.ts' : name, context)
  },
})

const { workspaceDatabase, loadWorkspace, workspaceBytes, WorkspaceConflict } = await import('../src/store/workspaceDb.ts')
const { STORAGE } = await import('../src/store/storage.ts')
const initial = {
  files: { 'starter.py': '' }, folders: [], active: 'starter.py',
  chat: [], threads: [], memory: '', summarized: 0, tokens: { input: 0, output: 0 },
}
const original = {
  files: { 'src/app.py': 'print("保存")', 'docs/empty.md': '' }, folders: ['src', 'docs'], active: 'src/app.py',
  chat: [{ id: 'abc', role: 'user', text: 'Keep this chat' }],
  threads: [{ chat: [{ id: 'def', role: 'assistant', text: 'Archived message' }], memory: 'archive notes', summarized: 1 }],
  memory: 'active notes', summarized: 1, tokens: { input: 700, output: 430 },
}
function db() { return workspaceDatabase('test-workspace', new IDBFactory()) }
function legacy(seed = original) {
  let value = JSON.stringify(seed)
  return { read: () => value, remove: () => { value = null }, write: next => { value = JSON.stringify(next) } }
}

test('migrates the complete snapshot once and removes the legacy copy only after read-back and commit', async () => {
  const backend = db()
  const source = legacy()
  const originalRemove = source.remove
  const phases = []
  source.remove = () => {
    assert.deepEqual(phases, ['read', 'committed draft', 'read', 'committed verified'])
    originalRemove()
  }
  const watched = {
    async read() {
      phases.push('read')
      const value = await backend.read()
      assert.notEqual(source.read(), null)
      return value
    },
    async change(update) {
      const value = await backend.change(update)
      phases.push(value.verified ? 'committed verified' : 'committed draft')
      assert.notEqual(source.read(), null)
      return value
    },
  }
  const first = await loadWorkspace(watched, source, initial)
  assert.deepEqual(first.record.workspace, original)
  assert.equal(first.migration, 'verified')
  assert.equal(source.read(), null)

  const saved = await backend.save({ ...original, active: '', files: {} }, first.record.revision)
  const reopened = await loadWorkspace(backend, source, initial)
  assert.equal(reopened.record.revision, saved.revision)
  assert.deepEqual(reopened.record.workspace.files, {})
  assert.ok(workspaceBytes(original) > JSON.stringify(original).length)
})

test('a quota failure or lost read-back leaves the original intact and allows retry', async () => {
  const backend = db()
  const source = legacy()
  await assert.rejects(loadWorkspace({
    ...backend, async change() { throw new DOMException('no space', 'QuotaExceededError') },
  }, source, initial), { name: 'QuotaExceededError' })
  assert.equal(source.read(), JSON.stringify(original))
  assert.equal(await backend.read(), undefined)

  let reads = 0
  await assert.rejects(loadWorkspace({
    ...backend, async read() {
      if (++reads === 2) throw new Error('Browser closed before verification')
      return backend.read()
    },
  }, source, initial), /before verification/)
  assert.equal(source.read(), JSON.stringify(original))
  assert.equal((await backend.read()).verified, false)

  const rebuilt = await loadWorkspace(backend, source, initial)
  assert.deepEqual(rebuilt.record.workspace, original)
  assert.equal(rebuilt.record.verified, true)
  assert.equal(source.read(), null)
})

test('mismatched data fails verification and a legacy copy edited later is retained', async () => {
  const backend = db()
  const source = legacy()
  const remove = source.remove
  source.remove = () => { throw new DOMException('Storage unavailable', 'SecurityError') }
  await assert.rejects(loadWorkspace({
    ...backend, async read() {
      const record = await backend.read()
      return record && { ...record, workspace: { ...record.workspace, memory: 'different' } }
    },
  }, source, initial), /verification failed/)
  assert.equal(source.read(), JSON.stringify(original))
  const verified = await loadWorkspace(backend, source, initial)
  assert.equal(verified.migration, 'retained')
  const later = { ...original, active: 'some-change' }
  source.write(later)
  source.remove = remove
  assert.deepEqual((await loadWorkspace(backend, source, initial)).record.workspace, original)
  assert.equal(source.read(), JSON.stringify(later))
})

test('invalid legacy JSON remains untouched for recovery', async () => {
  const backend = db()
  const source = { read: () => '{"invalid":', remove: () => assert.fail('Should not remove corrupted original') }
  await assert.rejects(loadWorkspace(backend, source, initial), /existing workspace could not be read/)
  assert.equal(await backend.read(), undefined)
})

test('each save checks the previous revision in the same transaction', async () => {
  const backend = db()
  const { record } = await loadWorkspace(backend, legacy(), initial)
  const outcome = await Promise.allSettled([
    backend.save({ ...original, active: 'first' }, record.revision),
    backend.save({ ...original, active: 'second' }, record.revision),
  ])
  assert.equal(outcome.filter(result => result.status === 'fulfilled').length, 1)
  assert.ok(outcome.find(result => result.status === 'rejected').reason instanceof WorkspaceConflict)
  assert.equal((await backend.read()).workspace.active, outcome.find(result => result.status === 'fulfilled').value.workspace.active)
})

test('coalesced workspace saves survive reload and quota errors expose a retry', async t => {
  const factory = new IDBFactory()
  const ls = new Map([[STORAGE, JSON.stringify(original)]])
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: factory })
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => ls.get(key) ?? null, removeItem: key => ls.delete(key),
  } })
  const { openWorkspace, flushWorkspace, useWorkspaceStorage, assertWorkspaceCurrent } = await import('../src/store/workspaceStorage.ts')
  const { useWorkspace } = await import('../src/store/state.ts')
  await openWorkspace()
  assert.equal(useWorkspaceStorage.getState().phase, 'saved')
  assert.deepEqual(useWorkspace.getState(), original)
  assert.equal(ls.has(STORAGE), false)

  const put = IDBObjectStore.prototype.put
  const stub = t.mock.method(IDBObjectStore.prototype, 'put', function () {
    throw new DOMException('No space', 'QuotaExceededError')
  })
  useWorkspace.setState({ memory: 'unsaved because of quota' })
  assert.equal(await flushWorkspace(), false)
  assert.match(useWorkspaceStorage.getState().error, /quota/)
  assert.equal((await workspaceDatabase().read()).workspace.memory, original.memory)
  assert.equal(useWorkspace.getState().memory, 'unsaved because of quota')
  stub.mock.restore()
  assert.equal(IDBObjectStore.prototype.put, put)

  useWorkspace.setState({ memory: 'updated after failure' })
  assert.equal(await flushWorkspace(true), true)
  assert.equal(useWorkspaceStorage.getState().phase, 'saved')
  const restored = await workspaceDatabase().read()
  assert.equal(restored.workspace.memory, 'updated after failure')
  assert.equal(useWorkspaceStorage.getState().savedBytes, workspaceBytes(restored.workspace))

  await workspaceDatabase().save({ ...restored.workspace, memory: 'other tab' }, restored.revision)
  await assert.rejects(assertWorkspaceCurrent(), WorkspaceConflict)
  useWorkspace.setState({ memory: 'stale' })
  assert.equal(await flushWorkspace(true), false)
  assert.equal((await workspaceDatabase().read()).workspace.memory, 'other tab')
})
