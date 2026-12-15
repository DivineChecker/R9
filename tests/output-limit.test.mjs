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
  await runAgent(options, routerFor(replies), prompt.text, new AbortController().signal, deny, reply.id)
  assert.equal(replies.length, 0)
  const state = useWorkspace.getState()
  assert.deepEqual(Object.keys(state.files).sort(), ['game.js', 'index.html'])
  assert.equal(state.chat.at(-1).text, 'I started the game.\n\nGame files saved.')
  assert.equal(continuationOptions(state.chat.at(-1), options), undefined)
  assert.equal(useCheckpoints.getState().tasks[0].status, 'completed')
})

test('two caps stop the task, persist its continuation, and resume with history and saved files', async () => {
  activateCheckpoints('output-stop')
  useWorkspace.setState({ files: { 'index.html': 'existing' }, chat: [prompt, reply], memory: '', summarized: 0 })
  const cap = { stopReason: 'max_tokens', blocks: [] }
  const replies = [cap, cap]
  await runAgent(options, routerFor(replies), prompt.text, new AbortController().signal, deny, reply.id)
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
  await runAgent(options, resumed, next.text, new AbortController().signal, deny, nextReply.id, undefined, undefined, true)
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
