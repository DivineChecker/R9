import assert from 'node:assert/strict'
import test from 'node:test'
import { registerHooks } from 'node:module'

registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith('.') && !/\.\w+$/.test(name) ? name + '.ts' : name, context)
  },
})
const { runAutopilot, verification, workspaceVersion, PauseRun, runSummary } = await import('../src/agent/autopilot.ts')
const { newRun, defaultConfig } = await import('../src/store/autopilot.ts')
const { useWorkspace } = await import('../src/store/state.ts')
const { enforceLimits, emptyUsage, LimitReached } = await import('../src/agent/budget.ts')
const { newProfile } = await import('../src/providers/directory.ts')

let id = 0
const call = (name, input) => ({ type: 'tool_use', id: 'tool-' + ++id, name, input })
const plan = () => call('setPlan', { steps: [{ action: 'Implement and test', target: 'main.js' }] })
const edit = content => call('writeFile', { path: 'main.js', content })
const check = () => call('runCheck', { name: 'Behavior check', language: 'javascript', code: 'throw new Error("test placeholder")' })
const finish = (problems = '') => call('finishGoal', { problems })

function scenario(rounds, options = {}) {
  useWorkspace.setState({ files: { 'main.js': 'initial' }, folders: [], chat: [{ id: 'goal', role: 'user', text: 'Verify behavior' }] })
  let current = newRun({ id: 'run', thread: 'goal', goalId: 'goal', detail: 'Standard', config: { ...defaultConfig, ...options.permissions } })
  const signal = options.signal ?? new AbortController().signal
  const start = () => runAutopilot({
    goal: 'Verify behavior', updates: options.updates, signal, get: () => current, update: progress => { current = { ...current, ...progress } },
    keys: ['test-key-123'], approve: options.approve ?? (async () => { throw Error('Unexpected approval') }),
    runSandbox: options.execute ?? (async () => ({ ok: true, stdout: 'Assertions passed', stderr: '' })),
    router: { planner: false, contextLimit: options.contextLimit, async request(_role, payload) {
      const next = rounds.shift()
      if (!next) throw new LimitReached('Round limit reached.')
      const blocks = typeof next === 'function' ? next(payload) : next
      return { blocks, stopReason: 'tool_calls' }
    } },
  })
  return { start, current: () => current }
}

test('Autopilot plans, fixes a failure, verifies the same check, and records a summary', async () => {
  let attempts = 0
  const run = scenario([
    [plan(), call('updateStep', { step: 1, status: 'running' }), edit('broken'), check()],
    payload => {
      assert.match(JSON.stringify(payload.messages), /Expected true/)
      return [edit('fixed'), check(), call('updateStep', { step: 1, status: 'done' }), finish()]
    },
  ], { execute: async () => ++attempts === 1 ? { ok: false, stdout: '', stderr: 'Expected true' } :
    { ok: true, stdout: 'Assertions passed. test-key-123', stderr: '' } })
  const result = await run.start()
  assert.equal(result.status, 'verified')
  assert.equal(useWorkspace.getState().files['main.js'], 'fixed')
  assert.equal(run.current().steps[0].status, 'done')
  assert.doesNotMatch(run.current().checks[0].detail, /test-key-123/)
  assert.match(runSummary(result.status, '', run.current(), undefined, await workspaceVersion()), /Passed.*Assertions passed/)
})

test('model claims, ordinary runs and stale checks cannot verify a goal', async () => {
  const claim = scenario([[plan(), call('runCode', { language: 'javascript', code: '1' }), finish('No tests available')]])
  assert.equal((await claim.start()).status, 'unverified')
  const stale = scenario([[plan(), check(), edit('modified after check'), finish()]])
  assert.equal((await stale.start()).status, 'unverified')
  assert.equal(verification(stale.current().checks, await workspaceVersion()), false)
})

test('second identical error requires a new approach, third pauses the task', async () => {
  const run = scenario([[plan(), check()], [check()], payload => {
    assert.match(JSON.stringify(payload.messages), /change approach/)
    return [check(), edit('should not write')]
  }], { execute: async () => ({ ok: false, stdout: '', stderr: 'Assertion failed' }) })
  const result = await run.start()
  assert.equal(result.status, 'paused')
  assert.match(result.reason, /same failure occurred three times/)
  assert.equal(useWorkspace.getState().files['main.js'], 'initial')
})

test('ordinary edits proceed directly, while deleting needs its own approval', async () => {
  let approvals = 0
  const run = scenario([[plan(), edit('changed'), call('deleteFile', { path: 'main.js' }), finish()]], {
    approve: async request => {
      approvals++
      assert.equal(request.title, 'Delete workspace file')
      return false
    },
  })
  await run.start()
  assert.equal(approvals, 1)
  assert.equal(useWorkspace.getState().files['main.js'], 'changed')
  const allowed = scenario([[plan(), call('deleteFile', { path: 'main.js' }), finish()]], { permissions: { allowDelete: true } })
  await allowed.start()
  assert.equal(useWorkspace.getState().files['main.js'], undefined)
})

test('pausing aborts the current execution before recording a check or starting the next tool', async () => {
  const controller = new AbortController()
  const run = scenario([[plan(), check(), edit('should not write')]], { signal: controller.signal, execute: async () => {
    controller.abort(new PauseRun('Paused.'))
    return { ok: true, stdout: '', stderr: '' }
  } })
  assert.equal((await run.start()).status, 'paused')
  assert.equal(run.current().checks.length, 0)
  assert.equal(useWorkspace.getState().files['main.js'], 'initial')
})

test('budget reserves before requests, reconciles usage, caps output and stops exhausted rounds', () => {
  const config = newProfile('openai')
  let usage = emptyUsage
  const input = { system: 'test', messages: [], stream: true, max_tokens: 1000 }
  const guard = enforceLimits({ rounds: 1, tokens: 512, seconds: 5 }, () => usage, next => { usage = next })
  const attempt = guard(config, input)
  assert.equal(usage.rounds, 1)
  assert.equal(usage.tokens, 512)
  assert.ok(attempt.payload.max_tokens < 1000)
  const totals = useWorkspace.getState().tokens
  useWorkspace.setState({ tokens: { input: totals.input + 150, output: totals.output + 200 } })
  attempt.settle(true)
  assert.equal(usage.tokens, 350)
  assert.throws(() => guard(config, input), /round limit/)
  const small = enforceLimits({ rounds: 2, tokens: 512, seconds: 5 }, () => usage, () => {})
  assert.throws(() => small(config, input), /Token limit/)
})

test('resuming preserves the user’s edits to the paused workspace in the revert baseline', async () => {
  const { preserveLaterEdits, compareTask, planRevert } = await import('../src/workspace/checkpoints.ts')
  const before = { files: { 'code.js': 'original', 'notes.md': 'old' }, folders: [], active: 'code.js' }
  const paused = { ...before, files: { 'code.js': 'working draft', 'notes.md': 'old' } }
  const resumed = { ...before, files: { 'code.js': 'working draft', 'notes.md': 'human note' } }
  const amended = preserveLaterEdits(before, paused, resumed)
  const after = { ...resumed, files: { ...resumed.files, 'code.js': 'verified version' } }
  const result = planRevert(compareTask('run', 1, 'completed', amended, after), after)
  assert.deepEqual(result.next.files, { 'code.js': 'original', 'notes.md': 'human note' })
  assert.deepEqual(result.conflicts, [])
})

test('limits account for provider usage even when it exceeds the estimate', () => {
  let usage = emptyUsage
  const p = newProfile('openai')
  const budget = enforceLimits({ rounds: 3, tokens: 512, seconds: 5 }, () => usage, next => { usage = next })
  const attempt = budget(p, { system: 'test', messages: [], stream: true, max_tokens: 1000 })
  const totals = useWorkspace.getState().tokens
  useWorkspace.setState({ tokens: { input: totals.input + 400, output: totals.output + 200 } })
  assert.throws(() => attempt.settle(true), /above the token limit/)
  assert.equal(usage.tokens, 600)
})

test('Autopilot rejects finishGoal after a passing model check if a discovered test fails, then rechecks the repair', async () => {
  const testFile = call('writeFile', { path: 'main.test.js', content: 'test()' })
  const seen = []
  const run = scenario([
    [plan(), edit('broken'), testFile, check(), finish()],
    payload => {
      assert.match(JSON.stringify(payload.messages.at(-1)), /expected a number/)
      return [call('editFile', { path: 'main.js', oldText: 'broken', newText: '42' }), check(), finish()]
    },
  ], { execute: async (_, path, code, signal, options) => {
    if (!path) return { ok: true, stdout: '', stderr: '' }
    seen.push(options.tree.files['main.js'])
    return { ok: seen.at(-1) === '42', stdout: '', stderr: 'expected a number' }
  } })
  assert.equal((await run.start()).status, 'verified')
  assert.deepEqual(seen, ['broken', '42'])
  assert.equal(run.current().checks.length, 2)
  assert.equal(verification(run.current().checks, await workspaceVersion()), true)
})

test('Autopilot interleaves public updates and tools and withholds unsuccessful final claims', async () => {
  const { trackActivity, useActivity } = await import('../src/agent/activity.ts')
  const feed = trackActivity('auto-feed', [], () => {})
  const run = scenario([
    [{ type: 'text', text: 'I’ll inspect the test.' }, plan()],
    [edit('fixed')],
    [{ type: 'text', text: 'Everything passed!' }, finish('No test available')],
  ], { updates: feed.updates })
  assert.equal((await run.start()).status, 'unverified')
  feed.finish()
  assert.deepEqual(useActivity.getState()['auto-feed'].updates.map(entry => entry.text || entry.action),
    ['I’ll inspect the test.', 'Updated the plan', 'Wrote main.js'])
})

test('Autopilot requires an independent SSH check after a remote action', async t => {
  const { useAccess } = await import('../src/access/session.ts')
  useAccess.setState({ ssh: { id: 'fixture', alias: 'fixture', user: 'deploy', host: 'demo.test', port: 22 } })
  t.after(() => useAccess.setState({}, true))
  const commands = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/remote-terminal/ssh/run')
    commands.push(JSON.parse(options.body).command)
    return Response.json({ code: 0, output: 'fixture server output' })
  })
  const opts = { approve: async () => true }
  const change = () => call('runSSH', { command: 'apply change' })
  const verify = () => call('runSSH', { command: 'check health', check: true })
  const localOnly = scenario([[plan(), change(), check(), finish()]], opts)
  assert.equal((await localOnly.start()).status, 'unverified')
  const stale = scenario([[plan(), verify(), change(), finish()]], opts)
  assert.equal((await stale.start()).status, 'unverified')
  const checked = scenario([[plan(), change(), verify(), finish()]], opts)
  assert.equal((await checked.start()).status, 'verified')
  assert.equal(commands.length, 5)
  assert.doesNotMatch(JSON.stringify(checked.current()), /fixture server output/)
})

test('Autopilot counts only approved, passing Freestyle checks on the latest saved workspace', async t => {
  const { useAccess } = await import('../src/access/session.ts')
  useAccess.setState({ freestyle: crypto.randomUUID() }, true)
  t.after(() => useAccess.setState({}, true))
  let code = 0
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/remote-terminal/freestyle/run')
    assert.equal(JSON.parse(options.body).files[0].path, 'main.js')
    return Response.json({ code, output: 'private fixture output' })
  })
  const opts = { approve: async () => true }
  const check = (verify = true) => call('runFreestyle', { paths: ['main.js'], command: 'test -f main.js', name: 'Exists', check: verify })
  const run = (steps, options = opts) => scenario([[plan(), ...steps, finish()]], options).start()
  assert.equal((await run([check(false)])).status, 'unverified')
  assert.equal((await run([check()], { approve: async () => false })).status, 'unverified')
  assert.equal((await run([check(), edit('later')])).status, 'unverified')
  assert.equal((await run([edit('now'), check()])).status, 'verified')
  code = 1
  assert.equal((await run([check()])).status, 'unverified')
})

test('Autopilot summarizes older turns and keeps one copy of its live goal', async () => {
  const run = scenario([
    payload => {
      assert.match(payload.system, /session notes/)
      assert.doesNotMatch(payload.messages[0].content, /Verify behavior/)
      return [{ type: 'text', text: 'Retain the original endpoint.' }]
    },
    payload => {
      assert.match(payload.system, /Retain the original endpoint/)
      assert.equal(JSON.stringify(payload.messages).match(/Verify behavior/g)?.length, 1)
      assert.doesNotMatch(JSON.stringify(payload.messages), /older discussion/)
      return [plan(), check(), finish()]
    },
  ], { contextLimit: () => 8192 })
  useWorkspace.setState({ memory: '', summarized: 0, chat: [
    { id: 'past', role: 'user', text: 'older discussion' },
    { id: 'answer', role: 'assistant', text: 'x'.repeat(20000) },
    ...useWorkspace.getState().chat,
    { id: 'run', role: 'assistant', text: '' },
  ] })
  const outcome = await run.start()
  assert.equal(outcome.status, 'verified', outcome.reason)
  assert.equal(useWorkspace.getState().summarized, 2)
})

test('Autopilot retains its plan through compaction and exits on verified completion', async () => {
  const run = scenario([[plan()], ...Array.from({ length: 20 }, (_, i) => [edit('revision ' + i)]), payload => {
    assert.match(payload.messages[0].content, /Verify behavior/)
    assert.match(payload.messages[0].content, /Implement and test/)
    assert.match(payload.messages[0].content, /Earlier actions/)
    assert.ok(payload.messages.length < 16)
    return [check(), call('updateStep', { step: 1, status: 'done' }), finish()]
  }])
  const result = await run.start()
  assert.equal(result.status, 'verified', result.reason)
  assert.equal(useWorkspace.getState().files['main.js'], 'revision 19')
})

test('Autopilot pauses repeated empty turns without marking incomplete work successful', async () => {
  const run = scenario([[plan()], [], [], [], [edit('unreachable')]])
  const result = await run.start()
  assert.equal(result.status, 'paused')
  assert.match(result.reason, /without progress/)
  assert.equal(useWorkspace.getState().files['main.js'], 'initial')
})
