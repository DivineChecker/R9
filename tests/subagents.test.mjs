import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith('.') && !/\.\w+$/.test(name) ? name + '.ts' : name, context)
  },
})

const { createDelegation } = await import('../src/agent/team/delegation.ts')
const { planAgentMerge } = await import('../src/agent/team/workspace.ts')
const { subagentTarget, serialApprovals, agentApproval } = await import('../src/agent/team/routing.ts')
const { runAutopilot, StopRun } = await import('../src/agent/autopilot.ts')
const { enforceLimits, emptyUsage, LimitReached } = await import('../src/agent/budget.ts')
const { newRun, defaultConfig } = await import('../src/store/autopilot.ts')
const { newProfile, removeTargets } = await import('../src/providers/directory.ts')
const { createRouter } = await import('../src/providers/router.ts')
const { ProviderError } = await import('../src/providers/errors.ts')
const { useWorkspace } = await import('../src/store/state.ts')
const { useEditor } = await import('../src/store/editor.ts')
const { emptyEditor } = await import('../src/workspace/editor.ts')

let id = 0
const call = (name, input) => ({ type: 'tool_use', id: 'call-' + ++id, name, input })
const spawn = (role, task, ...files) => call('spawnAgent', { role, task, files })
const report = (did = 'Reviewed assigned files') => call('reportResult', { did, failed: [] })
const response = (...blocks) => ({ blocks, stopReason: 'tool_calls', replay: { source: 'test', message: { role: 'assistant', content: blocks } } })
const work = [{ title: 'First independent item', status: 'pending' }, { title: 'Second independent item', status: 'pending' }]
function setup(config = {}, steps = work) {
  useWorkspace.setState({ files: { 'a.js': 'old-a', 'b.js': 'old-b', 'secret.txt': 'private-scope' }, folders: [], active: 'a.js', chat: [] })
  useEditor.setState(emptyEditor)
  let current = { ...newRun({ id: 'run', thread: 'thread', goalId: 'goal', detail: 'Standard', config: { ...defaultConfig, ...config } }), steps }
  return { get: () => current, update: patch => { current = { ...current, ...patch } } }
}
const tick = () => new Promise(resolve => setImmediate(resolve))

test('parallel tools run up to the configured maximum and keep request order', async () => {
  const state = setup()
  let active = 0
  let peak = 0
  const gates = []
  const team = createDelegation({ ...state, signal: new AbortController().signal, approve: async () => true, clean: s => s,
    openRouter: () => ({ async request(_, payload) {
      assert.ok(!payload.tools.some(tool => ['spawnAgent', 'writeFile', 'runCode'].includes(tool.name)))
      active++
      peak = Math.max(peak, active)
      await new Promise(resolve => gates.push(resolve))
      active--
      return response(report())
    } }) })
  const calls = Array.from({ length: 5 }, (_, i) => spawn('explorer', 'Find test path ' + i, 'a.js'))
  const pending = team.batch(calls)
  await tick()
  assert.equal(active, 3)
  while (gates.length || active) {
    for (const resolve of gates.splice(0)) resolve()
    await tick()
  }
  const answers = await pending
  assert.equal(peak, 3)
  assert.deepEqual(answers.map(answer => answer.tool_use_id), calls.map(call => call.id))
  assert.ok(state.get().agents.every(agent => agent.status === 'completed'))
})

test('a small single-step task and disabled delegation do not start agents', async () => {
  for (const state of [setup({}, work.slice(0, 1)), setup({ maxAgents: 0 })]) {
    const result = await createDelegation({ ...state, signal: new AbortController().signal, approve: async () => true,
      clean: s => s, openRouter: () => assert.fail('Should stay with main') }).batch([spawn('coder', 'Edit a', 'a.js')])
    assert.equal(result[0].is_error, true)
    assert.equal(state.get().agents, undefined)
  }
})

test('coders stage private edits, cannot read other files, and merge atomically with draft and sibling conflict checks', async () => {
  const state = setup()
  const team = createDelegation({ ...state, signal: new AbortController().signal, approve: async () => true, clean: s => s,
    openRouter: agent => {
      let round = 0
      return { async request(_, payload) {
        if (++round === 1) return response(call('readFile', { path: 'secret.txt' }),
          call('writeFile', { path: 'a.js', content: 'updated-' + agent.id }))
        assert.match(JSON.stringify(payload.messages), /outside your assigned files/)
        assert.doesNotMatch(JSON.stringify(payload.messages), /private-scope/)
        assert.equal(useWorkspace.getState().files['a.js'], 'old-a')
        return response(report('Staged change'))
      } }
    } })
  const reports = await team.batch([spawn('coder', 'Edit a', 'a.js'), spawn('coder', 'Different edit', 'a.js')])
  assert.deepEqual(JSON.parse(reports[0].content).changed, ['a.js'])
  const merge = id => team.review(call('mergeAgentChanges', { agentId: id }))
  assert.equal(merge('1').is_error, undefined)
  assert.equal(useWorkspace.getState().files['a.js'], 'updated-1')
  assert.deepEqual(JSON.parse(merge('2').content).conflicts, ['a.js'])
  assert.equal(useWorkspace.getState().files['a.js'], 'updated-1')
  const proposed = team.review(call('readAgentChange', { agentId: '2', path: 'a.js' }))
  assert.equal(JSON.parse(proposed.content).proposed, 'updated-2')
  const plan = planAgentMerge(useWorkspace.getState(), { ...emptyEditor, tabs: [{ path: 'b.js', base: 'old-b', text: 'my draft', version: 0 }] }, [
    { path: 'b.js', before: 'old-b', after: 'new-b' }, { path: 'c.js', before: null, after: 'new-c' },
  ])
  assert.deepEqual(plan.conflicts, ['b.js'])
  assert.equal(plan.tree, null)
  assert.deepEqual(plan.applied, [])
})

test('deletion approval names the requesting agent and a stop cancels running and queued work', async () => {
  const state = setup({ maxAgents: 1 })
  const controller = new AbortController()
  const approvals = []
  const team = createDelegation({ ...state, signal: controller.signal, clean: s => s, approve: async (request, signal) => {
    assert.equal(signal, controller.signal)
    approvals.push(request.title)
    controller.abort(new StopRun('Stop all'))
    return false
  }, openRouter: agent => {
    assert.equal(agent.id, '1')
    return { request: async () => response(call('deleteFile', { path: 'a.js' })) }
  } })
  await assert.rejects(team.batch([spawn('coder', 'Delete a file', 'a.js'), spawn('coder', 'Edit b', 'b.js')]), /Stop all/)
  assert.match(approvals[0], /Coder 1 · Stage a file deletion/)
  assert.deepEqual(state.get().agents.map(agent => agent.status), ['stopped', 'stopped'])
  assert.equal(useWorkspace.getState().files['a.js'], 'old-a')
})

test('shared reservations settle out of order without losing other agents’ rounds, tokens or spend', () => {
  const p = newProfile('openai')
  const config = { ...p, model: 'managed', prefs: { ...p.prefs, list: [{ id: 'managed', price: { input: 2, output: 4 } }] } }
  let usage = emptyUsage
  const budget = enforceLimits({ rounds: 3, tokens: 10000, seconds: 9 }, () => usage, value => { usage = value }, { spendLimit: 0.1 })
  const payload = { system: '', messages: [], stream: true, max_tokens: 1000 }
  const first = budget(config, payload, '1')
  const second = budget(config, payload, '2')
  const third = budget(config, payload)
  assert.throws(() => budget(config, payload), LimitReached)
  third.settle(true, { input: 100, output: 10 })
  first.settle(true, { input: 200, output: 20 })
  second.settle(true, { input: 300, output: 30 })
  assert.equal(usage.rounds, 3)
  assert.equal(usage.tokens, 660)
  assert.ok(Math.abs(usage.cost - 0.00144) < 1e-12)
})

test('the coordinator reruns a check after merging and ignores a subagent-only claim', async () => {
  const state = setup()
  const signal = new AbortController().signal
  const mainCheck = () => call('runCheck', { name: 'Main integration check', language: 'javascript', code: 'console.log("test")' })
  const scripts = [
    response(mainCheck(), spawn('coder', 'Edit independently', 'a.js')),
    response(call('mergeAgentChanges', { agentId: '1' })),
    response(mainCheck(), call('finishGoal', { problems: '' })),
  ]
  let mainChecks = 0
  const outcome = await runAutopilot({ ...state, goal: 'Verify', signal, approve: async () => true, keys: [],
    runSandbox: async () => {
      assert.equal(useWorkspace.getState().files['a.js'], mainChecks++ ? 'changed' : 'old-a')
      return { ok: true, stdout: 'Main check passed', stderr: '' }
    },
    router: { planner: false, request: async (_, payload) => {
      assert.ok(payload.tools.some(tool => tool.name === 'spawnAgent'))
      if (scripts.length === 1) assert.equal(state.get().checks[0].version, '')
      return scripts.shift()
    } },
    openAgentRouter: () => {
      const steps = [response(call('writeFile', { path: 'a.js', content: 'changed' }), report('Changed a'))]
      return { request: async () => steps.shift() }
    },
  })
  assert.equal(outcome.status, 'verified')
  assert.equal(state.get().agents[0].status, 'merged')
  assert.equal(mainChecks, 2)
})

test('role routing uses the chosen connection and rate-limit backoff preserves agent consent and request budget', async () => {
  const p = newProfile('openai')
  const q = newProfile('anthropic')
  const connect = (config, id, model) => ({ ...config, id, key: 'fixture', model, prefs: { ...config.prefs, model, list: [{ id: model }] } })
  const main = connect(p, 'main', 'default')
  const reviewer = connect(q, 'reviewer', 'review-model')
  const configured = { id: reviewer.id, model: reviewer.model }
  const directory = { profiles: [main, reviewer], active: main.id, roles: {}, fallbacks: [], agentRoles: { reviewer: configured } }
  assert.equal(subagentTarget(directory, 'reviewer').id, reviewer.id)
  assert.equal(subagentTarget(directory, 'coder', reviewer.model).id, reviewer.id)
  assert.deepEqual(removeTargets(directory, reviewer.id).agentRoles, {})
  const delays = []
  const notices = []
  const shared = new Map()
  const consents = new Set()
  const signal = new AbortController().signal
  const attempts = []
  let sends = 0
  const approve = serialApprovals(async request => { notices.push(request.title); return true })
  const route = (id, label) => createRouter(directory, consents, agentApproval(approve, label), signal, () => {},
    async () => {
      if (++sends === 1) throw new ProviderError('Rate limited', 429, false, 900)
      return response(report())
    }, async ms => { delays.push(ms) }, (_, payload, agent) => {
      attempts.push(agent)
      return { payload, settle() {} }
    }, { target: configured, agent: id, consents: shared })
  const payload = { system: '', messages: [], stream: true, max_tokens: 500 }
  await Promise.all([route('1', 'Reviewer 1').request('coder', payload), route('2', 'Reviewer 2').request('coder', payload)])
  assert.deepEqual(delays, [900])
  assert.equal(notices.length, 1)
  assert.match(notices[0], /Reviewer 1 · Share workspace/)
  assert.deepEqual(attempts.sort(), ['1', '1', '2'])
})
