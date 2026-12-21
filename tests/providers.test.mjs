import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'

registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith('.') && !/\.\w+$/.test(name) ? name + '.ts' : name, context)
  },
})
const { adapterFor, readResponse } = await import('../src/providers/messages.ts')
const { newProfile, persistDirectory, loadDirectory, checkedProfile, targetKey, removeTargets, routeTarget } = await import('../src/providers/directory.ts')
const { connectionDraft, updateDraft, keyTransfer } = await import('../src/providers/draft.ts')
const { createRouter, ConsentDenied } = await import('../src/providers/router.ts')
const { providerFailure, ProviderError } = await import('../src/providers/errors.ts')
const { relayRev9 } = await import('../server/rev9.mjs')
const { CONNECTION_STORE, SESSION_KEY, modelStorageKey } = await import('../src/store/storage.ts')
const { useWorkspace } = await import('../src/store/state.ts')
const { compactContext } = await import('../src/agent/context.ts')

function profile(provider, model = 'test-model') {
  const p = newProfile(provider)
  return { ...p, key: 'placeholder-' + p.id, model, prefs: { ...p.prefs, model, list: [{ id: model }, { id: 'other' }] } }
}
function directory(...profiles) {
  return { profiles, active: profiles[0].id, roles: {}, fallbacks: [] }
}
const target = p => JSON.parse(targetKey(p))
const payload = { system: 'system', stream: true, max_tokens: 100, messages: [{ role: 'user', content: 'test' }],
  tools: [{ name: 'readFile', description: 'Read a file', input_schema: { type: 'object' } }] }
const stream = events => events.map(event => 'data: ' + JSON.stringify(event)).join('\n\n')
const delta = (data, stop = null) => ({ choices: [{ delta: data, finish_reason: stop }] })
async function parse(p, input) {
  let text = '', i = 0, o = 0
  const response = typeof input === 'string' ? new Response(new ReadableStream({
    start(controller) {
      const bytes = new TextEncoder().encode(input.replaceAll('\n', '\r\n'))
      for (let j = 0; j < bytes.length; j += 7) controller.enqueue(bytes.slice(j, j + 7))
      controller.close()
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } }) : Response.json(input)
  const reply = await readResponse(p, response, part => text += part, (a, b) => { i += a; o += b })
  return { ...reply, text, usage: [i, o] }
}
const fixture = provider => readFile(new URL('./fixtures/' + provider + '.sse', import.meta.url), 'utf8')
function continuation(result, p) {
  return adapterFor(p).body(p, { ...payload, messages: [
    ...payload.messages, { role: 'assistant', content: result.blocks, replay: result.replay },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call0', content: 'output' }] },
  ] }).messages
}

for (const [provider, expected, usage] of [
  ['openai', 'Hello', [0, 0]], ['anthropic', 'Hello!', [25, 15]], ['deepseek', '?', [7, 11]],
  ['openrouter', 'Done', [10, 6]], ['gemini', '', [0, 0]],
]) test(provider + ' documented response over fragmented SSE', async () => {
  const config = profile(provider)
  const reply = await parse(config, await fixture(provider))
  assert.equal(reply.text, expected)
  assert.deepEqual(reply.usage, usage)
  if (provider === 'gemini') {
    assert.deepEqual(reply.blocks.map(b => b.input.location), ['Paris', 'London'])
    const calls = continuation(reply, config).at(-2).tool_calls
    assert.equal(calls[0].extra_content.google.thought_signature, '<SIGNATURE_A>')
    assert.equal(calls[1].extra_content, undefined)
    assert.doesNotMatch(JSON.stringify(continuation(reply, profile('gemini'))), /SIGNATURE_A|call0/)
  }
  if (provider === 'openrouter') {
    assert.equal(reply.replay.message.reasoning_details[0].type, 'reasoning.text')
    assert.doesNotMatch(JSON.stringify(reply.blocks), /sample/)
  }
})

test('adapters translate schemas and use provider-specific token and streaming options', () => {
  function body(name) { const p = profile(name); return adapterFor(p).body(p, payload) }
  assert.equal(body('anthropic').tools[0].input_schema.type, 'object')
  assert.equal(body('anthropic').system, 'system')
  assert.equal(body('openai').tools[0].function.parameters.type, 'object')
  assert.equal(body('openai').max_completion_tokens, 100)
  assert.equal(body('openrouter').stream_options, undefined)
  assert.equal(body('deepseek').max_tokens, 100)
  assert.equal(body('gemini').stream_options.include_usage, true)
  assert.equal(adapterFor(profile('rev9','claude-sonnet-4-6')).path, 'messages')
  assert.equal(adapterFor(profile('rev9','gpt-5')).path, 'chat/completions')
})

test('DeepSeek tool reasoning is replayed on the same model only, even when arguments arrive in fragments', async () => {
  const p = profile('deepseek')
  const result = await parse(p, stream([
    delta({ reasoning_content: 'private', tool_calls: [{ index: 0, id: 'call0', function: { name: 'readFile', arguments: '{"path":' } }] }),
    delta({ reasoning_content: ' metadata', tool_calls: [{ index: 0, function: { arguments: '"a.ts"}' } }] }, 'tool_calls'),
    { choices: [], usage: { prompt_tokens: 8, completion_tokens: 20, completion_tokens_details: { reasoning_tokens: 12 } } },
  ]))
  assert.deepEqual(result.usage, [8, 20])
  assert.deepEqual(result.blocks[0].input, { path: 'a.ts' })
  assert.equal(continuation(result, p).at(-2).reasoning_content, 'private metadata')
  assert.equal(continuation(result, p).at(-1).tool_call_id, 'call0')
  for (const dest of [profile('anthropic'), profile('deepseek'), { ...p, model: 'other' }]) {
    const body = JSON.stringify(continuation(result, dest))
    assert.doesNotMatch(body, /private|reasoning_content|call0/)
    assert.match(body, /output/)
  }
})

test('Anthropic signed thinking and JSON tool deltas stay intact, cumulative and cache totals counted once', async () => {
  const p = profile('anthropic')
  const result = await parse(p, stream([
    { type: 'message_start', message: { usage: { input_tokens: 1, cache_read_input_tokens: 2, cache_creation_input_tokens: 3, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'internal' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'signed' } },
    { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', name: 'readFile', id: 'call0', input: {} } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '"a.py"}' } },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 9 } },
    { type: 'message_stop' },
  ]))
  assert.deepEqual(result.usage, [6, 9])
  assert.equal(result.text, '')
  assert.equal(result.blocks.length, 1)
  assert.equal(result.blocks[0].input.path, 'a.py')
  assert.equal(continuation(result, p).at(-2).content[0].signature, 'signed')
  assert.doesNotMatch(JSON.stringify(continuation(result, profile('openai'))), /signed|internal/)
})

test('JSON completions, partial calls, stream errors and truncated responses', async () => {
  const p = profile('openai')
  assert.equal((await parse(p, { choices: [{ message: { content: 'a' }, finish_reason: 'stop' }] })).text, 'a')
  assert.equal((await parse(profile('anthropic'), { content: [{ type: 'text', text: 'b' }], stop_reason: 'end_turn' })).text, 'b')
  const calls = { tool_calls: [{ function: { name: 'readFile', arguments: '{' } }] }
  assert.deepEqual((await parse(p, stream([delta(calls, 'length')]))).blocks, [])
  await assert.rejects(parse(p, stream([delta(calls, 'tool_calls')])), /invalid tool arguments/)
  await assert.rejects(parse(p, stream([delta({ content: 'unfinished' })])), /ended before/)
  await assert.rejects(parse(profile('openrouter'), stream([delta({ content: 'part' }), { error: { code: 503 } }])), e => e.retryable)
  await assert.rejects(parse(profile('anthropic'), stream([{ type: 'error', error: { type: 'overloaded_error' } }])), e => e.retryable)
})

test('one consent per connection across role changes and tasks, including automatic context summaries', async () => {
  const a = profile('openai'), b = profile('anthropic')
  const d = directory(a, b)
  d.roles = { planner: target(a), coder: { ...target(a), model: 'other' }, summarizer: target(b) }
  const events = [], consent = new Set()
  const router = () => createRouter(d, consent, async info => {
    assert.equal(info.kind, 'provider')
    assert.equal(info.confirm, 'Allow & send')
    events.push('ask ' + info.title)
    return true
  },
    new AbortController().signal, () => {}, async config => {
      events.push('send ' + config.provider + ' ' + config.model)
      return { blocks: [{ type: 'text', text: 'summary' }] }
    })
  await router().request('planner', payload)
  await router().request('coder', payload)
  useWorkspace.setState({ chat: Array.from({ length: 26 }, (_, i) => ({ role: 'user', text: String(i) })) })
  await compactContext(router())
  assert.equal(events.length, 3, 'short chats retain full history')
  useWorkspace.setState({ chat: Array.from({ length: 26 }, (_, i) => ({ role: 'user', text: String(i).repeat(110000) })) })
  await compactContext(router())
  await router().request('chat', payload)
  assert.deepEqual(events, ['ask Connect to OpenAI', 'send openai test-model', 'send openai other',
    'ask Connect to Anthropic', 'send anthropic test-model', 'send openai test-model'])
  assert.equal(useWorkspace.getState().memory, 'summary')
})

test('ordered fallback, abortable backoff, rollback, deduplication and sticky tool continuation', async () => {
  const a = profile('openai'), b = profile('deepseek'), c = profile('gemini')
  const d = directory(a, b, c)
  d.fallbacks = [target(a), target(b), target(c)]
  const events = []
  const router = createRouter(d, new Set(), async info => { events.push(info.detail.split(' · ')[0]); return true },
    new AbortController().signal, () => {}, async p => {
      events.push(p.provider)
      if (p.id === a.id) throw new ProviderError('limited', 429, false, 800)
      if (p.id === b.id) throw new ProviderError('unavailable', 503)
      return 'ok'
    }, async ms => { events.push(ms) })
  assert.equal(await router.request('coder', payload, undefined, () => events.push('rollback')), 'ok')
  await router.request('coder', payload)
  assert.deepEqual(events, ['coder', 'openai', 'rollback', 800, 'Fallback', 'deepseek', 'rollback', 1000, 'Fallback', 'gemini', 'gemini'])
})

test('declined fallback and cancellation during backoff send no data to the next provider', async () => {
  const a = profile('openai'), b = profile('anthropic')
  const d = directory(a, b)
  d.fallbacks = [target(b)]
  for (const cancel of [true, false]) {
    const controller = new AbortController()
    const sent = []
    const route = createRouter(d, new Set([a.id]), async () => false, controller.signal, () => {},
      async p => { sent.push(p.id); throw new ProviderError('busy', 503) }, async () => { if (cancel) controller.abort() })
    await assert.rejects(route.request('chat', payload), e => cancel ? e.name === 'AbortError' : e instanceof ConsentDenied)
    assert.deepEqual(sent, [a.id])
  }
})

test('auth errors including disguised 5xx never trigger fallback, nor do other client errors', async () => {
  const a = profile('openai'), b = profile('gemini')
  const d = directory(a, b)
  d.fallbacks = [target(b)]
  for (const [status, error] of [[401, {}], [403, {}], [400, {}], [402, {}], [404, {}], [502, { code: 'invalid_api_key' }],
    [503, { message: 'API key not valid' }], [429, { metadata: { raw: { status: 401 } } }], [0, { type: 'authentication_error' }]]) {
    const failure = providerFailure(a, { error }, status)
    const sent = []
    const router = createRouter(d, new Set([a.id]), async () => true, new AbortController().signal,
      () => {}, async p => { sent.push(p.id); throw failure }, async () => {})
    await assert.rejects(router.request('coder', payload), failure)
    assert.deepEqual(sent, [a.id])
  }
  assert.equal(providerFailure(a, 'busy', 429, '5').retryAfter, 5000)
  assert.ok(!providerFailure(a, 'message ' + a.key, 500).message.includes(a.key))
})

test('legacy profile migration, same-provider isolation, scoped session credentials, route cleanup and disabled models', () => {
  function storage() {
    const data = new Map()
    return { getItem: key => data.get(key), setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) }
  }
  Object.defineProperty(globalThis, 'localStorage', { value: storage(), configurable: true })
  Object.defineProperty(globalThis, 'sessionStorage', { value: storage(), configurable: true })
  const a = profile('openai'), b = profile('openai', 'second')
  localStorage.setItem(CONNECTION_STORE, JSON.stringify({ provider: a.provider, model: a.model, format: 'openai' }))
  localStorage.setItem(modelStorageKey(a.endpoint), JSON.stringify({ ...a.prefs, pinned: [a.model] }))
  sessionStorage.setItem(SESSION_KEY, JSON.stringify({ base: a.endpoint, key: a.key }))
  const d = loadDirectory()
  const first = d.profiles[0]
  assert.equal(first.key, a.key)
  assert.equal(first.remember, true)
  assert.deepEqual(first.prefs.pinned, [a.model])
  assert.throws(() => checkedProfile(b, d.profiles), /different connection name/)
  assert.throws(() => checkedProfile({ ...b, label: a.key }, d.profiles), /API keys/)
  d.profiles.push(checkedProfile({ ...b, label: 'Second' }, d.profiles))
  d.roles = { coder: target(b) }
  d.fallbacks = [target(b), target(first)]
  persistDirectory(d)
  for (const key of [a.key, b.key]) assert.ok(!localStorage.getItem(CONNECTION_STORE).includes(key))
  assert.ok(!sessionStorage.getItem(SESSION_KEY).includes(b.key))
  const restored = loadDirectory()
  assert.equal(restored.profiles[0].key, a.key)
  assert.equal(restored.profiles[1].key, '')
  assert.deepEqual(restored.roles, d.roles)
  assert.deepEqual(removeTargets(restored, b.id), { roles: {}, fallbacks: [target(first)] })
  first.prefs.hidden = [first.model]
  assert.throws(() => routeTarget(d, first), /disabled/)
  const saved = JSON.parse(localStorage.getItem(CONNECTION_STORE))
  saved.profiles[0].endpoint = 'https://example.org/v1'
  localStorage.setItem(CONNECTION_STORE, JSON.stringify(saved))
  assert.equal(loadDirectory().profiles[0].key, '')
  first.remember = false
  persistDirectory(d)
  assert.ok(!sessionStorage.getItem(SESSION_KEY))
})

test('relay preserves Retry-After and uses the correct authorization scheme', async () => {
  for (const provider of ['anthropic', 'openai']) {
    const path = provider === 'anthropic' ? 'messages' : 'chat/completions'
    const request = new Request('https://example.org/api/' + provider + '/' + path, {
      method: 'POST', headers: { 'x-api-key': 'sample', 'content-type': 'application/json' }, body: '{}',
    })
    const response = await relayRev9(request, async (_, init) => {
      assert.equal(provider === 'anthropic' ? init.headers['x-api-key'] : init.headers.Authorization, provider === 'anthropic' ? 'sample' : 'Bearer sample')
      return new Response('', { status: 429, headers: { 'Retry-After': '4' } })
    })
    assert.equal(response.headers.get('Retry-After'), '4')
  }
})

test('credentials echoed across arbitrary chunk boundaries cannot be shown or used as tool input', async () => {
  const p = profile('openai')
  const reply = await parse(p, stream([delta({content: 'text ' + p.key.slice(0, 5)}), delta({content: p.key.slice(5) + ' end'}, 'stop')]))
  assert.equal(reply.text, 'text [redacted] end')
  assert.equal(reply.blocks[0].text, reply.text)
  await assert.rejects(parse(p, stream([delta({tool_calls: [{id:'x', function:{name:'writeFile', arguments:JSON.stringify({content:p.key})}}]}, 'tool_calls')])), /credential/)
})

test('editing URL, key and provider in any order preserves other connection fields', () => {
  const start = newProfile('custom')
  const values = { label: 'My gateway', key: 'fixture', remember: true, retries: 1, format: 'anthropic' }
  let draft = updateDraft(connectionDraft(start), values)
  for (const endpoint of ['h', 'https://', 'https://gateway.example/v1', '', 'https://other.example/v1']) {
    draft = updateDraft(draft, { endpoint })
    assert.deepEqual(draft.profile, { ...start, ...values, endpoint })
  }
  const edited = updateDraft(draft, { key: 'replacement' })
  assert.equal(edited.profile.endpoint, draft.profile.endpoint)
  for (const provider of ['anthropic', 'openai', 'custom']) {
    draft = updateDraft(draft, { provider })
    assert.deepEqual(draft.profile, { ...start, ...values, endpoint: 'https://other.example/v1', provider })
  }
  assert.equal(start.key, '')
  assert.equal(start.endpoint, '')
})

test('untouched defaults follow presets, explicit choices and saved overrides survive switches', () => {
  const first = connectionDraft(newProfile('openrouter'))
  const second = updateDraft(first, { provider: 'anthropic' })
  assert.equal(second.profile.endpoint, 'https://api.anthropic.com/v1')
  assert.equal(second.profile.label, 'Anthropic')
  assert.equal(second.profile.format, 'anthropic')
  const manual = updateDraft(second, { format: 'openai', useRelay: false })
  const next = updateDraft(updateDraft(manual, { provider: 'openai' }), { provider: 'anthropic' })
  assert.equal(next.profile.format, 'openai')
  assert.equal(next.profile.useRelay, false)
  const saved = connectionDraft({ ...second.profile, label: 'Gateway', endpoint: 'https://test.example/v1', format: 'auto' })
  const custom = updateDraft(saved, { provider: 'custom' }).profile
  assert.equal(custom.label, 'Gateway')
  assert.equal(custom.endpoint, 'https://test.example/v1')
  assert.equal(custom.format, 'auto')
})

test('carried credentials need confirmation at a new normalized base, including provider switches', () => {
  const original = profile('openai')
  const draft = connectionDraft(original)
  const edit = edits => keyTransfer(updateDraft(draft, edits), [original])
  assert.equal(edit({ endpoint: original.endpoint + '/models' }), '')
  assert.equal(edit({ format: 'auto' }), '')
  assert.equal(edit({ endpoint: 'https://' }), '')
  assert.equal(edit({ endpoint: 'https://second.example/v1/messages' }), 'https://second.example/v1')
  assert.equal(edit({ provider: 'anthropic' }), 'https://api.anthropic.com/v1')
  const changed = updateDraft(draft, { endpoint: 'https://second.example/v1' })
  assert.equal(keyTransfer(updateDraft(changed, { key: 'replacement' }), [original]), '')
  assert.equal(keyTransfer(updateDraft(changed, { key: original.key }), [original]), changed.profile.endpoint)
  const fresh = updateDraft(connectionDraft(newProfile('openai')), { key: 'fresh' })
  assert.equal(keyTransfer(updateDraft(fresh, { provider: 'anthropic' }), []), 'https://api.anthropic.com/v1')
})

test('custom URL and format survive reload, invalid URLs are rejected, direct requests never use the relay', async () => {
  const { transportURL } = await import('../src/providers/connection.ts')
  const p = checkedProfile({ ...profile('custom'), endpoint: 'https://example.org/private/v1/messages', format: 'anthropic', useRelay: true }, [])
  assert.equal(transportURL(p, 'messages'), 'https://example.org/private/v1/messages')
  for (const endpoint of ['http://example.org', 'https://user:secret@example.org', 'https://example.org/v1?token=example'])
    assert.throws(() => checkedProfile({ ...p, endpoint }, []))
  persistDirectory(directory(p))
  const stored = loadDirectory().profiles[0]
  assert.equal(stored.key, '')
  assert.equal(stored.endpoint, p.endpoint)
  assert.equal(adapterFor(stored).path, 'messages')
})

test('full HTTP flow uses distinct keys, a streaming rate limit rolls back, and new consent precedes retry', async t => {
  const a = profile('openrouter'), b = profile('anthropic')
  const d = directory(a, b)
  d.fallbacks = [target(b)]
  const accepted = new Set()
  const events = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const config = url.startsWith(a.endpoint) ? a : b
    assert.ok(accepted.has(config.id))
    assert.equal(config === a ? init.headers.Authorization : init.headers['x-api-key'], config === a ? 'Bearer ' + a.key : b.key)
    assert.ok(!init.body.includes(a.key) && !init.body.includes(b.key))
    events.push(config.provider)
    return new Response(config === a ? stream([delta({ content: 'partial' }), { error: {code:429} }]) : await fixture('anthropic'), {
      headers: { 'Content-Type': 'text/event-stream' },
    })
  })
  const router = createRouter(d, accepted, async () => true, new AbortController().signal, () => {}, undefined, async ms => events.push(ms))
  let shown = ''
  await router.request('coder', payload, s => shown += s, () => { assert.equal(shown, 'partial'); shown = '' })
  assert.equal(shown, 'Hello!')
  assert.deepEqual(events, ['openrouter', 500, 'anthropic'])
})

test('thinking levels map to each provider and Auto preserves existing API defaults', () => {
  function body(provider, model, effort) {
    const config = profile(provider, model)
    return adapterFor(config).body(config, { ...payload, effort })
  }
  const openrouter = body('openrouter', 'gemini-4-neon', 'xhigh')
  assert.deepEqual(openrouter.reasoning, { effort: 'xhigh' })
  assert.equal(openrouter.reasoning_effort, undefined)
  assert.equal(openrouter.max_tokens, payload.max_tokens)
  assert.equal(body('openai', 'gpt-5.2', 'xhigh').reasoning_effort, 'xhigh')
  assert.equal(body('openai', 'gpt-5', 'xhigh').reasoning_effort, 'high')
  assert.equal(body('gemini', 'gemini-3-flash', 'medium').reasoning_effort, 'medium')
  assert.equal(body('deepseek', 'deepseek-v4-pro', 'xhigh').reasoning_effort, 'max')
  const claude = body('anthropic', 'claude-sonnet-4-6', 'high')
  assert.deepEqual(claude.thinking, { type: 'adaptive', display: 'summarized' })
  assert.deepEqual(claude.output_config, { effort: 'high' })
  assert.equal(claude.effort, undefined)
  assert.equal(body('anthropic', 'claude-sonnet-4-6', 'auto').thinking, undefined)
  assert.equal(body('openrouter', 'a', 'auto').reasoning, undefined)
  assert.deepEqual(body('openai', 'gpt-5.2', 'auto'), body('openai', 'gpt-5.2'))
  const basic = body('openai', 'gpt-4o', 'low')
  assert.equal(basic.reasoning_effort, undefined)
  assert.match(basic.messages[0].content, /direct approach/)
})

test('an explicit reasoning rejection retries without native settings, authentication errors stop', async t => {
  const { apiRequest } = await import('../src/providers/request.ts')
  const config = profile('openrouter')
  const body = adapterFor(config).body(config, { ...payload, effort: 'high' })
  const sent = []
  let status = 400
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    const data = JSON.parse(options.body)
    sent.push(data)
    return data.reasoning ? Response.json({ error: { message: 'Unsupported reasoning parameter' } }, { status }) : Response.json({})
  })
  await apiRequest(config, 'chat/completions', new AbortController().signal, body)
  assert.equal(sent.length, 2)
  assert.equal(sent[1].reasoning, undefined)
  assert.deepEqual(sent[1].messages, sent[0].messages)
  status = 401
  await assert.rejects(apiRequest(config, 'chat/completions', new AbortController().signal, body), error => error.authentication)
  assert.equal(sent.length, 3)
})

test('large contexts retain complete turns and outputs respect catalog and task limits', async () => {
  const { catalogLimits } = await import('../src/providers/limits.ts')
  const { enforceLimits, emptyUsage, defaultLimits } = await import('../src/agent/budget.ts')
  const { protocolHistory } = await import('../src/agent/context.ts')
  const a = profile('openrouter')
  const run = (messages, metadata = {}, limits = defaultLimits) => {
    Object.assign(a.prefs.list[0], catalogLimits(metadata))
    return enforceLimits(limits, () => emptyUsage, () => {})(a, { ...payload, messages, max_tokens: 128_000 }).payload
  }
  const history = protocolHistory(Array.from({ length: 39 }, (_, index) => ({
    role: index % 2 ? 'assistant' : 'user', text: 'x'.repeat(55000)
  })))
  assert.equal(history[0].content.length, 55000)
  const full = run(history)
  assert.equal(full.messages.length, 39)
  assert.equal(full.max_tokens, 128000)
  const capped = run(history, { context_length: 1000000, top_provider: { context_length: 70000, max_completion_tokens: 16384 } })
  assert.equal(capped.max_tokens, 16384)
  assert.equal(capped.messages.at(-1), history.at(-1))
  assert.ok(capped.messages.length < history.length)
  const goal = { role: 'user', content: 'original goal' }
  const reply = { role: 'assistant', content: [{ type: 'text', text: 'attempt' }] }
  const repair = { role: 'user', content: 'check failed' }
  const steps = [goal, { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(240000) }] },
    { role: 'user', content: 'previous feedback' }, reply, repair]
  assert.deepEqual(run(steps).messages, [goal, reply, repair])
  assert.throws(() => run([goal, reply, { role: 'user', content: 'x'.repeat(240000) }]), /context window/)
  assert.throws(() => run([history[0], reply, repair], {}, { ...defaultLimits, tokens: 2000 }), /remaining budget/)
  assert.deepEqual(catalogLimits({ inputTokenLimit: 9000, outputTokenLimit: 2000 }), { inputLimit: 9000, outputLimit: 2000 })
  assert.deepEqual(catalogLimits({ max_input_tokens: 8000, max_tokens: 1024 }), { inputLimit: 8000, outputLimit: 1024 })
  assert.ok(run([], {}, { ...defaultLimits, tokens: 2000 }).max_tokens < 2000)
})

test('retry an explicit smaller provider output cap once for a model missing catalog metadata', async t => {
  const { apiRequest } = await import('../src/providers/request.ts')
  const seen = []
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    seen.push(JSON.parse(init.body).max_tokens)
    return seen.length === 1 ? Response.json({ error: { message: 'Invalid max_tokens, must be at most 16,384' } }, { status: 400 }) : Response.json({})
  })
  await apiRequest({ ...profile('openrouter'), useRelay: false }, 'chat/completions', new AbortController().signal, { max_tokens: 128000 })
  assert.deepEqual(seen, [128000, 16384])
})

const toolEffortError = "error: Function tools with reasoning_effort are not supported for gpt-6.3-astra in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'."

test('Hostinger Astra uses explicit none only for Chat Completions with functions, including Auto', () => {
  const config = { ...profile('custom', 'gpt-6.3-astra'), endpoint: 'https://router.hostinger.com/v1' }
  const body = (p, effort, tools = payload.tools) => adapterFor(p).body(p, { ...payload, effort, tools })
  for (const effort of [undefined, 'auto', 'low', 'medium', 'high', 'xhigh']) {
    const request = body(config, effort)
    assert.equal(request.reasoning_effort, 'none')
    assert.equal(request.tools[0].function.name, 'readFile')
    assert.equal(request.stream, true)
  }
  assert.match(body(config, 'high').messages[0].content, /Verify the result/)
  assert.equal(body(config, 'high', []).reasoning_effort, 'high')
  assert.equal(body(config, 'auto', []).reasoning_effort, undefined)
  assert.equal(body({ ...config, model: 'gpt-5.2' }, 'high').reasoning_effort, 'high')
  assert.equal(body({ ...config, endpoint: 'https://router.hostinger.com.example.org/v1' }, 'high').reasoning_effort, 'high')
})

test('explicit tool conflict retries with none and parses the streamed tool call on the same endpoint', async t => {
  const { sendMessage } = await import('../src/providers/messages.ts')
  const config = { ...profile('custom', 'gpt-6.3-astra'), endpoint: 'https://gateway.invalid/v1' }
  const seen = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://gateway.invalid/v1/chat/completions')
    seen.push(JSON.parse(init.body))
    if (seen.length === 1) return new Response(toolEffortError, { status: 400 })
    return new Response(stream([
      delta({ tool_calls: [{ index: 0, id: 'call0', function: { name: 'readFile', arguments: '{"path":"index.html"}' } }] }, 'tool_calls'),
      { usage: { prompt_tokens: 80, completion_tokens: 14 } },
    ]) + '\n\ndata: [DONE]\n\n')
  })
  let usage
  const result = await sendMessage(config, { ...payload, effort: 'high' }, new AbortController().signal, () => {}, value => { usage = value })
  assert.equal(seen.length, 2)
  assert.equal(seen[0].reasoning_effort, 'high')
  assert.deepEqual(seen[1], { ...seen[0], reasoning_effort: 'none' })
  assert.deepEqual(result.blocks, [{ type: 'tool_use', id: 'call0', name: 'readFile', input: { path: 'index.html' } }])
  assert.deepEqual(usage, { input: 80, output: 14 })
})

test('an omitted effort gets one compatibility retry, repeated errors and authentication failures stop', async t => {
  const { apiRequest } = await import('../src/providers/request.ts')
  const config = { ...profile('custom'), endpoint: 'https://gateway.invalid/v1' }
  const request = adapterFor(config).body(config, payload)
  const seen = []
  let status = 400
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    seen.push(JSON.parse(init.body).reasoning_effort)
    return Response.json({ error: { message: toolEffortError } }, { status })
  })
  const run = () => apiRequest(config, 'chat/completions', new AbortController().signal, request)
  await assert.rejects(run(), error => error.status === 400)
  assert.deepEqual(seen, [undefined, 'none'])
  status = 401
  await assert.rejects(run(), error => error.authentication)
  assert.equal(seen.length, 3)
})

test('activity marks thinking, tools, text and growing usage but never shows raw private reasoning', async () => {
  const progress = []
  const run = async (p, events) => readResponse(p, new Response(stream(events) + '\n\ndata: [DONE]\n\n'),
    () => {}, () => {}, undefined, event => progress.push(event))
  await run(profile('openrouter'), [
    delta({ reasoning_content: 'private value' }),
    delta({ reasoning_details: [{ type: 'reasoning.summary', summary: 'Looking at file names.' }] }),
    delta({ reasoning_details: [{ type: 'reasoning.encrypted', data: 'ciphertext' }] }),
    delta({ tool_calls: [{ index: 0, id: 'call0', function: { name: 'readFile', arguments: '{"path":' } }] }),
    delta({ tool_calls: [{ index: 0, function: { arguments: '"workspace-secret"}' } }] }, 'tool_calls'),
    { usage: { completion_tokens: 30 } }, { usage: { completion_tokens: 30 } },
  ])
  assert.deepEqual(progress.map(e => e.kind), ['thinking', 'thinking', 'thinking', 'tool', 'tool', 'usage'])
  assert.equal(progress[1].summary, 'Looking at file names.')
  assert.doesNotMatch(JSON.stringify(progress), /private value|ciphertext|workspace-secret/)
  progress.length = 0
  await run(profile('anthropic'), [
    { type: 'ping' },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Reviewing files.' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'private signature' } },
    { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Complete' } },
    { type: 'message_stop' },
  ])
  assert.deepEqual(progress.map(e => e.kind), ['thinking', 'thinking', 'thinking', 'text'])
  assert.equal(progress[1].summary, 'Reviewing files.')
  assert.doesNotMatch(JSON.stringify(progress), /private signature/)
})

test('idle timer survives active streams across the old deadline and stops on silence', async t => {
  const { inactivityTimer } = await import('../src/agent/inactivity.ts')
  const { modelProgress } = await import('../src/providers/progress.ts')
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  let expired = 0
  const timer = inactivityTimer(5000, () => expired++)
  for (const event of [delta({ reasoning: 'a' }), delta({ content: 'b' }), delta({ tool_calls: [{ function: { arguments: 'c' } }] })]) {
    t.mock.timers.tick(4000)
    modelProgress(event, false, timer.touch)
    assert.equal(expired, 0)
  }
  t.mock.timers.tick(4999)
  assert.equal(expired, 0)
  modelProgress({ type: 'ping' }, true, timer.touch)
  modelProgress(delta({ content: '' }), false, timer.touch)
  t.mock.timers.tick(1)
  assert.equal(expired, 1)
  const stopped = inactivityTimer(5000, () => expired++)
  stopped.stop()
  t.mock.timers.tick(6000)
  assert.equal(expired, 1)
})

test('activity is transient, bounded and redacts credentials across partial summary deltas', async t => {
  const { useActivity, trackActivity } = await import('../src/agent/activity.ts')
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const activity = trackActivity('local-test', ['secret-provider-value'], () => {})
  const emit = activity.stream()
  emit({ kind: 'thinking', summary: 'Checking secret-pro' })
  t.mock.timers.tick(130)
  assert.doesNotMatch(JSON.stringify(useActivity.getState()), /secret-pro/)
  emit({ kind: 'thinking', summary: 'vider-value and other data' })
  emit({ kind: 'tool', tool: 'readFile' })
  activity.finish()
  const record = useActivity.getState()['local-test']
  assert.match(JSON.stringify(record), /Checking \[redacted\] and other data/)
  assert.doesNotMatch(JSON.stringify(record), /secret-pro/)
  assert.equal(record.steps.at(-1).label, 'Reading a file')
  assert.doesNotMatch(JSON.stringify(useWorkspace.getState()), /Checking \[redacted\] and other data/)
})

test('manual compaction merges previous notes once without changing the transcript or files', async () => {
  const chat = [
    { role: 'user', text: 'Already covered' }, { role: 'assistant', text: 'Already answered' },
    { role: 'user', text: 'Keep the endpoint' }, { role: 'assistant', text: 'Edited src/api.ts' },
  ]
  useWorkspace.setState({ chat, summarized: 2, memory: 'Initial decision' })
  const files = useWorkspace.getState().files
  let calls = 0
  const router = { request: async (role, request) => {
    calls++
    assert.equal(role, 'summarizer')
    assert.equal(request.tools, undefined)
    assert.deepEqual(JSON.parse(request.messages[0].content), { previous: 'Initial decision', older: chat.slice(2) })
    return { blocks: [{ type: 'text', text: 'Keep endpoint in src/api.ts' }] }
  } }
  assert.equal(await compactContext(router, 'coder', true), 2)
  assert.equal(await compactContext(router, 'coder', true), 0)
  assert.equal(calls, 1)
  const current = useWorkspace.getState()
  assert.equal(current.memory, 'Keep endpoint in src/api.ts')
  assert.equal(current.summarized, 4)
  assert.equal(current.chat, chat)
  assert.equal(current.files, files)
})

test('automatic compaction preserves the live goal and fits multibyte excerpts into a small summarizer', async () => {
  const chat = [
    { role: 'user', text: 'start ' + 'ह'.repeat(18000) + ' end' },
    { role: 'assistant', text: 'done' },
    { role: 'user', text: 'latest goal' },
    { role: 'assistant', text: '' },
  ]
  useWorkspace.setState({ chat, summarized: 0, memory: '' })
  await compactContext({ contextLimit: role => role === 'summarizer' ? 4096 : 8192,
    request: async (role, request) => {
      const content = request.messages[0].content
      assert.ok(Buffer.byteLength(content) / 3 + request.max_tokens + 512 <= 4096)
      assert.match(content, /start .*end/s)
      assert.doesNotMatch(content, /latest goal/)
      return { blocks: [{ type: 'text', text: 'notes' }] }
    } })
  assert.equal(useWorkspace.getState().summarized, 2)
  assert.deepEqual(useWorkspace.getState().chat.slice(2), chat.slice(2))
})

test('failed, incomplete or stale compaction cannot replace session notes', async () => {
  const chat = [{ role: 'user', text: 'old thread' }]
  useWorkspace.setState({ chat, summarized: 0, memory: 'original' })
  const run = request => compactContext({ request }, 'coder', true)
  await assert.rejects(run(async () => { throw Error('provider unavailable') }), /unavailable/)
  await assert.rejects(run(async () => ({ blocks: [] })), /complete notes/)
  await assert.rejects(run(async () => ({ blocks: [{ type: 'text', text: 'partial' }], stopReason: 'max_tokens' })), /complete notes/)
  assert.equal(useWorkspace.getState().memory, 'original')
  await assert.rejects(run(async () => {
    useWorkspace.setState({ chat: [], memory: 'another thread' })
    return { blocks: [{ type: 'text', text: 'old summary' }] }
  }), /discarded/)
  assert.equal(useWorkspace.getState().memory, 'another thread')
  assert.equal(useWorkspace.getState().summarized, 0)
})

test('model budget shortens older outputs before dropping complete tool exchanges', async () => {
  const { enforceLimits, emptyUsage, defaultLimits } = await import('../src/agent/budget.ts')
  const p = profile('openai')
  p.prefs.list[0].contextLimit = 8000
  const messages = [{ role: 'user', content: 'goal' }]
  for (const id of ['first', 'second']) messages.push(
    { role: 'assistant', content: [{ type: 'tool_use', name: 'readFile', input: {}, id }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: id === 'first' ? 'x'.repeat(36000) + 'tail' : 'recent', is_error: true }] })
  const before = structuredClone(messages)
  const result = enforceLimits(defaultLimits, () => emptyUsage, () => {})(p, { ...payload, messages, max_tokens: 4000 })
  const compact = result.payload.messages
  assert.equal(compact.length, messages.length)
  assert.match(compact[2].content[0].content, /omitted.*tail$/s)
  assert.equal(compact[2].content[0].is_error, true)
  assert.equal(compact[2].content[0].tool_use_id, 'first')
  assert.deepEqual(compact.slice(3), before.slice(3))
  assert.deepEqual(messages, before)
})
