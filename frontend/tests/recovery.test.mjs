import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

registerHooks({ resolve(name, ctx, next) { return next(name.startsWith('.') && !/\.\w+$/.test(name) ? name + '.ts' : name, ctx) } })
const { takeReload, watchReload, trackExternalAction, reloadConnection } = await import('../src/agent/recovery.ts')
const { activateAutopilot, defaultConfig, newRun, saveAutopilot, useAutopilot } = await import('../src/store/autopilot.ts')
const { activateCheckpoints, prepareCodeCheckpoint, startCheckpoint } = await import('../src/store/checkpoints.ts')
const { useWorkspace } = await import('../src/store/state.ts')

const storage = new Map()
const store = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) }
let navigation = 'reload'
Object.defineProperties(globalThis, {
  window: { value: new EventTarget() },
  sessionStorage: { value: store }, localStorage: { value: store },
  performance: { value: { getEntriesByType: () => [{ type: navigation }] } },
})
const task = { id: 'stream', goalId: 'goal', project: 'current', mode: 'Code' }
const target = { id: 'provider', model: 'model', key: 'never store this' }
const profile = { ...target, remember: true, provider: 'custom', endpoint: 'https://example.com/v1', format: 'openai', useRelay: false }
const goal = { id: task.goalId, role: 'user', text: 'private task' }
const reply = { id: task.id, role: 'assistant', text: '' }
const pause = { goalId: goal.id, options: { mode: 'Code' }, interrupted: true }
const chat = [goal, { ...reply, pausedCode: pause }]
const recover = () => takeReload(task.project, chat, null, target, profile)
function leave(mode = 'Code', safe = true) {
  const stop = watchReload({ ...task, mode }, target, () => safe)
  window.dispatchEvent(new Event('pagehide'))
  stop()
}

test('only the departing page hands off one same-tab Code resume, without credentials or prompt', () => {
  const stop = watchReload(task, target, () => true)
  assert.equal(recover(), undefined)
  window.dispatchEvent(new Event('pagehide'))
  stop()
  assert.equal(storage.size, 1)
  assert.doesNotMatch([...storage.values()][0], /never store this|private task/)
  assert.deepEqual(recover(), { mode: 'Code', id: task.id, approved: false })
  assert.equal(recover(), undefined)
})

test('provider opt-in is bound to the same connection and never stores the key', () => {
  for (const next of [profile, { ...profile, remember: false }, { ...profile, endpoint: 'https://other.example' }]) {
    const stop = watchReload(task, target, () => true, () => reloadConnection(profile))
    window.dispatchEvent(new Event('pagehide'))
    stop()
    assert.doesNotMatch([...storage.values()][0], /never store this/)
    assert.equal(takeReload(task.project, chat, null, target, next).approved, next === profile)
  }
})

test('reject missing keys, changed targets, changed project or chat, expired tickets and ordinary visits', () => {
  for (const args of [
    [task.project, chat, null, target, undefined], ['other', chat, null, target, profile],
    [task.project, chat, null, { ...target, model: 'new' }, profile],
    [task.project, [goal, reply], null, target, profile],
    [task.project, [...chat, goal], null, target, profile],
    [task.project, [goal, { ...reply, pausedCode: { ...pause, interrupted: undefined } }], null, target, profile],
  ]) {
    leave()
    assert.equal(takeReload(...args), undefined)
    assert.equal(recover(), undefined)
  }
  leave()
  for (const [key, value] of storage) storage.set(key, JSON.stringify({ ...JSON.parse(value), at: 0 }))
  assert.equal(recover(), undefined)
  leave()
  navigation = 'navigate'
  assert.equal(recover(), undefined)
  navigation = 'reload'
  assert.equal(recover(), undefined)
})

test('no replay after completion, pending approval, user abort, or mid-build and remote execution', () => {
  watchReload(task, target, () => true)()
  window.dispatchEvent(new Event('pagehide'))
  assert.equal(recover(), undefined)
  leave('Code', false)
  assert.equal(recover(), undefined)
  const release = trackExternalAction('runBuild')
  const second = trackExternalAction('runSSH')
  leave()
  assert.equal(recover(), undefined)
  release()
  leave()
  assert.equal(recover(), undefined)
  second()
  leave()
  assert.ok(recover())
})

test('Autopilot can resume interrupted work with existing progress but never manual pauses or terminal runs', () => {
  const run = { ...newRun({ id: task.id, goalId: goal.id, thread: goal.id, config: defaultConfig, detail: 'Quick' }),
    checkpointReady: true, usage: { rounds: 3, tokens: 500, estimatedTokens: 200 } }
  function restore(saved) {
    saveAutopilot({ run: saved })
    activateAutopilot(task.project)
    leave('Autopilot')
    return takeReload(task.project, [goal, reply], useAutopilot.getState().run, target, profile)
  }
  const restored = restore(run)
  assert.equal(restored.goal, goal.text)
  assert.deepEqual(restored.run.usage, run.usage)
  assert.equal(restore({ ...run, checkpointReady: false }), undefined)
  for (const status of ['paused', 'stopped', 'verified', 'failed', 'limited']) {
    assert.equal(restore({ ...run, status, reason: 'done' }), undefined)
  }
})

test('Code restores the original Revert baseline after a reload between file writes', async () => {
  let history = { tasks: [] }
  const db = { async history(_, change) {
    if (change) history = structuredClone(change(history))
    return structuredClone(history)
  } }
  activateCheckpoints(task.project, db)
  useWorkspace.setState({ files: { 'a.js': 'original' }, active: 'a.js', folders: [] })
  await prepareCodeCheckpoint(task.id, false, false)
  useWorkspace.setState({ files: { 'a.js': 'first edit' } })
  activateCheckpoints(task.project, db)
  const saved = await prepareCodeCheckpoint(task.id, true, true)
  const finish = startCheckpoint(task.id, saved, true)
  useWorkspace.setState({ files: { 'a.js': 'second edit' } })
  const diff = finish('completed')
  assert.equal(diff.changes[0].before, 'original')
  assert.equal(diff.changes[0].after, 'second edit')
})

test('a browser canceling fetch during navigation does not tear down recovery before pagehide', async () => {
  const { createRouter } = await import('../src/providers/router.ts')
  const { newProfile } = await import('../src/providers/directory.ts')
  const provider = { ...newProfile('openai'), ...target, prefs: { model: target.model, manual: [target.model], list: [], hidden: [] } }
  const directory = { profiles: [provider], active: provider.id, roles: {}, fallbacks: [] }
  const stop = watchReload(task, target, () => true)
  const router = createRouter(directory, new Set([target.id]), async () => false,
    new AbortController().signal, () => {}, async () => {
      // Chromium rejects the fetch and drains microtasks before pagehide.
      setTimeout(() => window.dispatchEvent(new Event('pagehide')), 0)
      throw new TypeError('Failed to fetch')
    })
  await assert.rejects(router.request('coder', { messages: [], system: '', stream: true, max_tokens: 20 }).finally(stop),
    /Failed to fetch/)
  assert.equal(recover()?.id, task.id)
})
