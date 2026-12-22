import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith('.') && !/\.\w+$/.test(name) ? name + '.ts' : name, context)
  },
})
Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => null } })

const { runAgent } = await import('../src/agent/loop.ts')
const { continuationOptions, CONTINUE_PROMPT } = await import('../src/chat/threads.ts')
const { activateCheckpoints, useCheckpoints } = await import('../src/store/checkpoints.ts')
const { useWorkspace } = await import('../src/store/state.ts')
const { workspaceDatabase } = await import('../src/store/workspaceDb.ts')
const { openWorkspace, flushWorkspace } = await import('../src/store/workspaceStorage.ts')

await openWorkspace()
const db = workspaceDatabase()
const options = { mode: 'Code', detail: 'Standard' }
const prompt = { id: 'goal', role: 'user', text: 'Build and check the game' }
const reply = { id: 'answer', role: 'assistant', text: '' }
const textBlock = text => ({ type: 'text', text })
const write = (id, path) => ({ type: 'tool_use', id, name: 'writeFile', input: { path, content: 'saved' } })
const browserChecks = { preview: async (path, files) => {
  assert.equal(path, 'index.html')
  assert.ok(files[path])
} }
const deny = async () => { throw new Error('Unexpected approval') }

function routerFor(replies, planner = false) {
  return { planner, retries: 3, async request(role, payload, stream) {
    const next = replies.shift()
    assert.ok(next, 'Unexpected extra model request')
    const response = typeof next === 'function' ? next(role, payload) : next
    for (const block of response.blocks) if (block.type === 'text') stream(block.text)
    return response
  } }
}

test('retries a capped response with smaller steps and leaves its tool calls unexecuted', async () => {
  activateCheckpoints('output-retry')
  useWorkspace.setState({ files: {}, chat: [prompt, reply], memory: '', summarized: 0 })
  const replies = [
    { stopReason: 'tool_calls', blocks: [write('first', 'index.html')] },
    { stopReason: 'max_tokens', blocks: [textBlock('I started the game.'), write('incomplete', 'unfinished.js')] },
    (role, payload) => {
      assert.equal(role, 'coder')
      assert.match(payload.system, /one small tool call at a time/)
      assert.match(payload.system, /I started the game/)
      assert.match(JSON.stringify(payload.messages), /Saved index.html/)
      assert.doesNotMatch(JSON.stringify(payload.messages), /unfinished.js/)
      return { stopReason: 'tool_calls', blocks: [write('recovery', 'game.js')] }
    },
    { stopReason: 'stop', blocks: [textBlock('Game files saved.')] },
  ]
  await runAgent(options, routerFor(replies), prompt.text, new AbortController().signal, deny, reply.id, undefined, undefined, false, [], browserChecks)
  assert.equal(replies.length, 0)
  const state = useWorkspace.getState()
  assert.deepEqual(Object.keys(state.files).sort(), ['game.js', 'index.html'])
  assert.equal(state.chat.at(-1).text, 'Game files saved.\n\n**Checks passed** · Preview startup · index.html')
  assert.equal(continuationOptions(state.chat.at(-1), options), undefined)
  assert.equal(useCheckpoints.getState().tasks[0].status, 'completed')
})

test('two caps stop the task, persist its continuation, and resume with history and saved files', async () => {
  activateCheckpoints('output-stop')
  useWorkspace.setState({ files: { 'index.html': 'existing' }, chat: [prompt, reply], memory: '', summarized: 0 })
  const cap = { stopReason: 'max_tokens', blocks: [] }
  const replies = [cap, cap]
  await runAgent(options, routerFor(replies), prompt.text, new AbortController().signal, deny, reply.id, undefined, undefined, false, [], browserChecks)
  assert.equal(replies.length, 0)
  assert.equal(useCheckpoints.getState().tasks[0].status, 'stopped')
  assert.equal(await flushWorkspace(), true)
  const { workspace: saved } = await db.read()
  assert.deepEqual(continuationOptions(saved.chat.at(-1), { mode: 'Ask', detail: 'Quick' }), options)
  assert.equal(saved.files['index.html'], 'existing')

  const nextReply = { ...reply, id: 'next-answer' }
  const next = { ...prompt, id: 'continue', text: CONTINUE_PROMPT }
  useWorkspace.setState({ ...saved, chat: [...saved.chat, next, nextReply] })
  const resumed = routerFor([(role, payload) => {
    assert.equal(role, 'coder')
    assert.match(payload.system, /index.html/)
    assert.match(payload.system, /truncated response's tool calls were discarded/)
    assert.deepEqual(payload.messages.map(message => message.content), [prompt.text + '\n\n' + CONTINUE_PROMPT])
    return { stopReason: 'stop', blocks: [textBlock('Reviewed the existing file.')] }
  }], true)
  await runAgent(options, resumed, next.text, new AbortController().signal, deny, nextReply.id, undefined, undefined, true, [], browserChecks)
  assert.equal(useWorkspace.getState().chat[0].id, prompt.id)
  assert.deepEqual(useWorkspace.getState().threads, saved.threads)
})

test('older capped replies can continue and user messages never act as a stop marker', () => {
  const capped = { ...reply, text: 'Partial answer\n\nThe response reached its output limit. Ask the agent to continue.' }
  assert.deepEqual(continuationOptions(capped, options), options)
  assert.deepEqual(continuationOptions(capped, { mode: 'Autopilot', detail: 'Standard' }), options)
  assert.equal(continuationOptions({ ...capped, role: 'user' }, options), undefined)
  assert.equal(continuationOptions({ ...capped, text: 'A finished answer.' }, options), undefined)
})

const act = (...blocks) => ({ stopReason: 'tool_calls', blocks })
const say = text => ({ stopReason: 'stop', blocks: [textBlock(text)] })
const patch = (path, oldText, newText) => ({ type: 'tool_use', id: 'patch', name: 'editFile', input: { path, oldText, newText } })

async function verifyRun(files, replies, runners, retries = 3) {
  activateCheckpoints('verification')
  useWorkspace.setState({ files, folders: [], chat: [prompt, reply], memory: '', summarized: 0 })
  await runAgent(options, { ...routerFor(replies), retries }, prompt.text, new AbortController().signal, deny, reply.id,
    undefined, undefined, false, ['secret-for-test'], runners)
  assert.equal(replies.length, 0)
  return useWorkspace.getState().chat.at(-1).text
}

test('a premature success never reaches chat, repair uses a literal patch, then checks run on saved files', async () => {
  const path = 'src/fighter.js'
  const prefix = '/*' + 'a'.repeat(50000) + '*/\n'
  const code = 'function applyPose() { return "$&" }'
  const files = { 'index.html': '<script type="module" src="./main.js"></script>', 'main.js': 'import {applyPose} from "./src/fighter.js"', [path]: prefix + code }
  const seen = []
  const answer = await verifyRun(files, [
    act(write('style', 'style.css')), say('The game is perfect.'),
    (_, payload) => {
      assert.doesNotMatch(useWorkspace.getState().chat.at(-1).text, /perfect/)
      assert.match(payload.messages.at(-1).content, /applyPose/)
      assert.doesNotMatch(payload.messages.at(-1).content, /secret-for-test/)
      return act(patch(path, code, 'export ' + code))
    }, say('Added the export.'),
  ], { preview: async (entry, saved) => {
    seen.push(entry)
    if (!saved[path].includes('export function')) throw new Error("Missing export 'applyPose' secret-for-test")
  } })
  assert.equal(useWorkspace.getState().files[path], prefix + 'export ' + code)
  assert.deepEqual(seen, ['index.html', 'index.html'])
  assert.match(answer, /Added the export.*\n\n\*\*Checks passed/)
  assert.doesNotMatch(answer, /perfect/)
})

test('repeated failing tests stop success, no checks or a changed snapshot cannot pass', async () => {
  let runs = 0
  const answer = await verifyRun({ 'unit.test.js': 'throw Error()' },
    [act(write('one', 'main.js')), say('All good'), say('All good')], { sandbox: async (_, path, code, signal, opts) => {
      assert.equal(path, 'unit.test.js')
      assert.equal(opts.isolated, true)
      assert.equal(opts.test, 'agent')
      runs++
      return { ok: false, stderr: 'Expected 42', stdout: '' }
    } })
  assert.equal(runs, 2)
  assert.match(answer, /Verification failed.*\n\n.*Expected 42/)
  assert.doesNotMatch(answer, /All good/)
  assert.equal(useCheckpoints.getState().tasks[0].status, 'failed')
  const unknown = await verifyRun({}, [act(write('one', 'main.js')), say('All good')], {}, 0)
  assert.match(unknown, /unverified/)
  const stale = await verifyRun({}, [act(write('one', 'index.html')), say('All good')], {
    preview: async () => { useWorkspace.setState({ files: { 'index.html': 'other' } }) },
  })
  assert.match(stale, /changed during verification/)
})

test('an ambiguous or denied edit cannot be reported as a completed repair', async () => {
  const source = { 'main.js': 'let x = x' }
  const answer = await verifyRun(source, [act(patch('main.js', 'x', 'y')), say('I repaired it.')], {})
  assert.match(answer, /edit was not applied/)
  assert.doesNotMatch(answer, /I repaired it/)
  assert.deepEqual(useWorkspace.getState().files, source)
  const { openFile, editFile, useEditor } = await import('../src/store/editor.ts')
  openFile('main.js')
  editFile('main.js', 'my draft')
  const { createToolSession, toolsForMode } = await import('../src/agent/tools.ts')
  const edit = patch('main.js', 'let x', 'let y')
  for (const mode of ['Ask', 'Plan', 'Code']) {
    let count = 0
    const tools = createToolSession(toolsForMode(mode), new AbortController().signal, async () => { count++; return false }, 3)
    assert.ok((await tools.toolCall(edit)).is_error)
    assert.equal(count, mode === 'Code' ? 1 : 0)
  }
  assert.equal(useEditor.getState().tabs.find(tab => tab.path === 'main.js').text, 'my draft')
  assert.deepEqual(useWorkspace.getState().files, source)
})

test('Code keeps public tool-turn updates separate from verified answers and private data', async () => {
  const { trackActivity, useActivity } = await import('../src/agent/activity.ts')
  const feed = trackActivity('code-feed', ['secret-for-test'], () => {})
  activateCheckpoints('feed')
  useWorkspace.setState({ files: {}, folders: [], chat: [prompt, reply], memory: '', summarized: 0 })
  const router = routerFor([
    (_, payload) => {
      assert.equal(payload.tools.find(t => t.name === 'listFiles').input_schema.properties.progressUpdate.type, 'string')
      return act(textBlock('I’ll check the files.'), { type: 'tool_use', id: 'list', name: 'listFiles', input: {} })
    },
    act({ ...write('write', 'index.html'), input: { path: 'index.html', content: 'hidden tool content',
      progressUpdate: 'Now I’ll create the page. secret-for-test' } }),
    say('Premature success.'),
    act(patch('index.html', 'hidden tool content', 'fixed')),
    say('Verified answer.'),
  ])
  await runAgent(options, router, prompt.text, new AbortController().signal, deny, reply.id, undefined, undefined,
    false, ['secret-for-test'], { preview: async (_, files) => {
      if (files['index.html'] !== 'fixed') throw Error('Test failed')
    } }, feed.updates)
  feed.finish()
  const record = useActivity.getState()['code-feed']
  assert.deepEqual(record.updates.map(item => item.text || item.action), [
    'I’ll check the files.', 'Listed files', 'Now I’ll create the page. [redacted]', 'Wrote index.html', 'Edited index.html',
  ])
  assert.doesNotMatch(JSON.stringify(record), /hidden tool content|secret-for-test|Premature|Verified answer/)
  assert.match(useWorkspace.getState().chat.at(-1).text, /^Verified answer.*\n\n\*\*Checks passed/)
})

test('drafts stream safely, roll back on fallback, and wait for a tool when checks are pending', async t => {
  const { trackActivity, useActivity } = await import('../src/agent/activity.ts')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const feed = trackActivity('draft-feed', ['sensitive-value'], () => {})
  const draft = () => { t.mock.timers.tick(125); return useActivity.getState()['draft-feed'].draft }
  const first = feed.updates.start(false)
  first.text('Inspecting sensitive-')
  assert.equal(draft(), 'Inspecting ')
  first.text('value')
  assert.equal(draft(), 'Inspecting [redacted]')
  first.rollback()
  assert.equal(draft(), '')
  const next = feed.updates.start(true)
  next.text('Checking the saved page.')
  assert.equal(draft(), '')
  feed.stream()({ kind: 'tool', tool: 'readFile' })
  assert.equal(draft(), 'Checking the saved page.')
  feed.updates.settle([])
  feed.finish()
  assert.equal(draft(), '')
  assert.deepEqual(useActivity.getState()['draft-feed'].updates, [])
})

const { enforceLimits, emptyUsage, defaultLimits } = await import('../src/agent/budget.ts')
const { newProfile } = await import('../src/providers/directory.ts')
const { defaultConfig } = await import('../src/store/autopilot.ts')
const { taskHistory, progressGuard } = await import('../src/agent/progress.ts')

async function codeTask(replies, settings = defaultConfig, resume) {
  const profile = newProfile('openai')
  const model = 'fixture'
  const target = { ...profile, model, prefs: { ...profile.prefs, list: [{ id: model, price: { input: 1, output: 2 } }] } }
  let usage = resume?.usage ?? emptyUsage
  const budget = enforceLimits(settings.limits, () => usage, next => { usage = next }, settings)
  const router = routerFor(replies)
  const send = router.request
  router.request = async (role, payload, stream) => {
    const attempt = budget(target, payload)
    const answer = await send(role, attempt.payload, stream)
    attempt.settle(true, { input: 1000, output: 100 })
    return answer
  }
  await runAgent(options, router, prompt.text, new AbortController().signal, deny, reply.id,
    undefined, undefined, false, [], browserChecks, undefined,
    { usage: () => usage, interval: settings.limits.rounds, goalId: prompt.id, resume })
  return usage
}

test('Code continues through the default checkpoint with the original goal, recent tool pairs and cumulative usage', async () => {
  activateCheckpoints('continue-code')
  useWorkspace.setState({ files: {}, folders: [], chat: [prompt, reply], memory: '', summarized: 0 })
  const replies = Array.from({ length: 21 }, (_, i) => ({ blocks: [write('call' + i, i ? i + '.txt' : 'index.html')] }))
  replies.push((role, payload) => {
    assert.equal(role, 'coder')
    assert.match(payload.messages[0].content, /Build and check the game/)
    assert.match(payload.messages[0].content, /writeFile index.html/)
    assert.ok(payload.messages.length < 16)
    assert.equal(payload.messages.at(-2).content[0].id, 'call20')
    assert.equal(payload.messages.at(-1).content[0].tool_use_id, 'call20')
    return { blocks: [textBlock('Finished')] }
  })
  const usage = await codeTask(replies)
  assert.equal(usage.rounds, 22)
  assert.equal(usage.tokens, 24200)
  assert.ok(Math.abs(usage.cost - 0.0264) < 1e-9)
  assert.match(useWorkspace.getState().chat.at(-1).text, /Checks passed/)
  assert.equal(useCheckpoints.getState().tasks[0].changes.length, 21)
})

test('a paused Code task survives storage, respects its budget on Resume and preserves manual work on revert', async () => {
  activateCheckpoints('resume-code')
  useWorkspace.setState({ files: {}, folders: [], chat: [prompt, reply], memory: '', summarized: 0 })
  const hard = { limits: { ...defaultLimits, rounds: 1 }, autoContinue: false }
  await codeTask([{ blocks: [write('a', 'index.html'), write('b', 'user.txt')] }], hard)
  assert.equal(await flushWorkspace(), true)
  const { workspace } = await db.read()
  const paused = workspace.chat.at(-1)
  assert.match(paused.text, /Paused.*round limit/)
  assert.deepEqual(continuationOptions(paused, { mode: 'Ask' }), options)
  assert.equal(paused.pausedCode.usage.rounds, 1)
  useWorkspace.setState({ ...workspace, files: { ...workspace.files, 'user.txt': 'user edit' }, chat: [prompt, reply] })
  const locked = await codeTask([], { ...defaultConfig, spendLimit: 0.0012 }, paused.pausedCode)
  assert.equal(locked.rounds, 1)
  const second = useWorkspace.getState().chat.at(-1)
  assert.match(second.text, /spending limit/)
  useWorkspace.setState({ chat: [prompt, reply] })
  const usage = await codeTask([(_, payload) => {
    assert.match(payload.messages[0].content, /Saved progress.*index.html/)
    return { blocks: [write('c', 'next.txt')] }
  }, { blocks: [textBlock('Done')] }], defaultConfig, second.pausedCode)
  assert.equal(usage.rounds, 3)
  assert.match(useWorkspace.getState().chat.at(-1).text, /Checks passed/)
  const task = useCheckpoints.getState().tasks[0]
  assert.deepEqual(task.changes.map(file => file.path).sort(), ['index.html', 'next.txt'])
  assert.equal(useWorkspace.getState().files['user.txt'], 'user edit')
})

test('Code pauses when a read repeats despite a warning, with no request after the third repeat', async () => {
  activateCheckpoints('stuck-code')
  useWorkspace.setState({ files: { 'index.html': 'saved' }, chat: [prompt, reply], memory: '', summarized: 0 })
  const read = id => ({ blocks: [{ type: 'tool_use', id, name: 'readFile', input: { path: 'index.html' } }] })
  await codeTask([read('a'), read('b'), (_, request) => {
    assert.match(request.system, /different approach/)
    return read('c')
  }])
  assert.match(useWorkspace.getState().chat.at(-1).text, /Paused.*without progress/)
})

test('loop detection ignores changing progress labels, recognizes alternating cycles and resets after edits', () => {
  const observe = progressGuard()
  let id = 0
  const read = (path, changed) => observe([{ id: String(++id), name: 'readFile', input: { path, progressUpdate: String(id) } }],
    [{ content: 'unchanged' }], changed)
  for (let i = 0; i < 2; i++) {
    read('a'); read('b'); read('a')
    assert.match(read('b'), /different approach/)
    if (i === 0) read('a', true)
  }
  read('a')
  assert.throws(() => read('b'), /without progress/)
})

test('context pressure compacts early, redacts old labels, and keeps signed recent tool replay intact', () => {
  const messages = [{ role: 'user', content: 'Original task' }]
  const compact = taskHistory(messages, 18, text => text.replaceAll('secret', 'redacted'))
  messages.push({ role: 'assistant', content: [write('1', 'secret')] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: '1', content: 'private'.repeat(800) }] })
  const latest = { role: 'assistant', content: [write('2', 'latest')], replay: { signature: 'preserve' } }
  messages.push(latest, { role: 'user', content: [{ type: 'tool_result', tool_use_id: '2', content: 'saved' }] })
  assert.equal(compact(2048), true)
  assert.equal(messages[1], latest)
  assert.equal(messages.length, 3)
  assert.doesNotMatch(JSON.stringify(messages), /secret|private/)
  assert.match(messages[0].content, /Original task/)
  assert.match(messages[0].content, /redacted/)
  assert.equal(continuationOptions({ ...reply, text: 'Model round limit reached.' }, { mode: 'Ask' }).mode, 'Code')
})
