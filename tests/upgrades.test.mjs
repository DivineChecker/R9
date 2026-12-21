import assert from 'node:assert/strict'
import test from 'node:test'
import { registerHooks } from 'node:module'
import { jobArgs, jobQueue, backgroundAgent, buildResult } from '../server/terminal/jobs.mjs'
import { priceResponse, priceTable } from '../server/prices.mjs'
registerHooks({ resolve(name, ctx, next) { return next(name.startsWith('.') && !/\.\w+$/.test(name) ? name + '.ts' : name, ctx) } })
const { indexRates, priceFor, refreshRates, estimateCost } = await import('../src/usage/pricing.ts')
const { createRouter } = await import('../src/providers/router.ts')
const { newProfile } = await import('../src/providers/directory.ts')
const { dedupeReads } = await import('../src/providers/recovery.ts')
const { ProviderError } = await import('../src/providers/errors.ts')
const { useWorkspace, switchThread, deleteThread } = await import('../src/store/state.ts')
const { taskSystemPrompt } = await import('../src/agent/prompts.ts')
const { searchCode } = await import('../src/agent/retrieval.ts')
const { createToolSession, toolsForMode } = await import('../src/agent/tools.ts')
const { verifyPush } = await import('../src/github/verify.ts')
const { createVerifier } = await import('../src/agent/verification.ts')

test('CostPerToken uses a fixed upstream, caches sanitized rates and rejects unclear currency and variant conflicts', async t => {
  const data = { version: 1, units: 'USD per 1M tokens', models: [{ key: 'example', offers: [
    { provider: 'openai', providerModelId: 'a', input: 2, output: 8 },
    { provider: 'other', providerModelId: 'a', input: 3, output: 8 },
    { provider: 'other', providerModelId: 'b', input: null, output: 4 },
  ] }] }
  assert.throws(() => priceTable({ ...data, units: 'per token' }))
  const key = 'private-fixture'
  let count = 0
  const send = async (url, init) => {
    assert.equal(url.origin + url.pathname, 'https://costpertoken.vercel.app/api/v1/prices')
    assert.equal(url.search, '')
    assert.equal(init.headers.Authorization, 'Bearer ' + key)
    count++
    return Response.json(data)
  }
  const rates = await (await priceResponse(key, send)).json()
  await priceResponse(key, send)
  assert.equal(count, 1)
  assert.equal(rates.length, 2)
  assert.ok(!JSON.stringify(rates).includes(key))
  assert.equal(indexRates(rates).get('*\0a'), null)
  t.mock.method(globalThis, 'fetch', async () => Response.json(rates))
  assert.ok(await refreshRates(true))
  const profile = { prefs: { list: [] }, model: 'a', provider: 'openai' }
  const quote = priceFor(profile)
  assert.equal(quote.from, 'CostPerToken')
  assert.equal(estimateCost(quote.price, 100000, 25000), 0.4)
  assert.equal(priceFor({ ...profile, provider: 'custom' }), undefined)
  profile.prefs.prices = { a: { input: 0, output: 0 } }
  assert.equal(priceFor(profile).from, 'Manual')
})

test('the public price file works without a key and after an API failure, with no credential forwarding', async () => {
  for (const key of ['', 'fixture']) {
    const { priceResponse } = await import('../server/prices.mjs?case=' + (key ? 'fallback' : 'public'))
    const urls = []
    const result = await priceResponse(key, async (url, init) => {
      urls.push(url.pathname)
      assert.equal(url.origin, 'https://costpertoken.vercel.app')
      assert.equal(init.redirect, 'error')
      if (url.pathname === '/api/v1/prices') return new Response('rejected', { status: 401 })
      assert.equal(init.headers, undefined)
      assert.equal(url.search, '')
      return Response.json({ version: 1, units: 'USD per 1M tokens', models: [{ key: 'demo', offers: [
        { provider: 'demo', input: 0, output: 4 },
      ] }] })
    })
    assert.equal(result.status, 200)
    assert.equal(result.headers.get('x-rev9-price-source'), key ? 'fallback' : 'public')
    assert.deepEqual(urls, key ? ['/api/v1/prices', '/api/v1/prices.json'] : ['/api/v1/prices.json'])
    assert.deepEqual(await result.json(), [['demo', 'demo', '', 0, 4, 'demo']])
  }
})

test('CostPerToken matches gateway aliases and Google AI Studio without merging different prices', async t => {
  const rows = [
    ['google-ai-studio', 'gemini-example', '', 2, 4, 'gemini-example'],
    ['demo', 'Example/Chat', 'org/chat', 1, 2, 'chat'],
    ['demo', 'a', 'org/other', 1, 2, 'other'],
    ['second', 'b', 'org/other', 2, 3, 'other'],
  ]
  t.mock.method(globalThis, 'fetch', async () => Response.json(rows))
  assert.ok(await refreshRates(true))
  const lookup = (model, provider = 'custom') => priceFor({ provider, model, prefs: { list: [] } })?.price
  assert.equal(lookup('models/gemini-example', 'gemini').input, 2)
  for (const id of ['org/chat', 'chat', 'hf:example/chat']) assert.deepEqual(lookup(id), { input: 1, output: 2 })
  for (const id of ['org/other', 'other', 'chat-extra']) assert.equal(lookup(id), undefined)
})

test('a rejected context retries once with the goal and last exchange, never after streaming', async () => {
  const p = newProfile('openai')
  p.key = 'fixture'
  p.model = 'test'
  p.prefs.manual = ['test']
  const dir = { active: p.id, roles: {}, profiles: [p], fallbacks: [] }
  const router = send => createRouter(dir, new Set([p.id]), async () => true, new AbortController().signal, () => {}, send)
  const messages = [{ role: 'user', content: 'old' }, { role: 'assistant', content: 'done' }, { role: 'user', content: 'goal' },
    { role: 'assistant', content: [{ type: 'tool_use', id: '1', name: 'readFile' }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: '1', content: 'z'.repeat(30000) }] }]
  const payload = { messages, max_tokens: 18000, system: 'system', stream: true }
  let n = 0
  const reject = () => { throw new ProviderError('context_length_exceeded', 400) }
  await assert.rejects(router(async (_, request) => {
    if (++n === 2) {
      assert.equal(request.messages[0].content, 'goal')
      assert.equal(request.messages.length, 3)
      assert.equal(request.messages[2].content[0].tool_use_id, '1')
      assert.ok(request.messages[2].content[0].content.length < 2000)
      assert.equal(request.max_tokens, 4096)
    }
    reject()
  }).request('coder', payload), /context_length/)
  assert.equal(n, 2)
  assert.equal(messages.at(-1).content[0].content.length, 30000)
  await assert.rejects(router(async (_, __, ___, text) => { n++; text('partial'); reject() }).request('coder', payload))
  assert.equal(n, 3)
  const repeated = dedupeReads([...messages, ...messages.slice(-2)])
  assert.match(repeated[4].content[0].content, /Identical/)
  assert.equal(repeated.at(-1).content[0].content.length, 30000)
})

test('project memory requires approval, persists across chat switches, and search prioritizes definitions', async () => {
  useWorkspace.setState({ chat: [{ id: 'a', role: 'user', text: 'question' }], projectNotes: '' })
  const call = async (allow, notes) => createToolSession(toolsForMode('Code'), new AbortController().signal,
    async () => allow, 2).toolCall({ id: '1', name: 'saveProjectMemory', input: { notes } })
  assert.ok((await call(false, 'denied')).is_error)
  assert.ok((await call(true, 'cpt_' + 'x'.repeat(36))).is_error)
  assert.equal(useWorkspace.getState().projectNotes, '')
  await call(true, 'Use the v2 schema')
  switchThread()
  assert.match(taskSystemPrompt({ mode: 'Ask', detail: 'Quick' }, useWorkspace.getState()), /Use the v2 schema/)
  const result = searchCode({ 'a.py': 'foo()', 'b.py': 'one\ndef foo():\n    return 1', '.env': 'foo=secret' }, 'foo', undefined, 1)
  assert.equal(result.matches.length, 2)
  assert.equal(result.matches[0].line, 2)
  assert.equal(result.matches[0].path, 'b.py')
  assert.match(result.matches[0].excerpt, /3     return 1/)
})

test('verified snapshot survives failed checks and follows only its original chat', async () => {
  const files = { 'test_main.py': 'import unittest' }
  useWorkspace.setState({ files, folders: [], chat: [{ id: 'test1', role: 'user', text: 'test' }], lastPassing: undefined })
  const verify = ok => createVerifier(new AbortController().signal, [], {
    sandbox: async () => ({ ok, stdout: 'assertion', stderr: 'error' }) }).verify()
  assert.equal((await verify(true)).status, 'passed')
  useWorkspace.setState({ files: { 'test_main.py': 'broken' } })
  assert.equal((await verify(false)).status, 'failed')
  assert.deepEqual(useWorkspace.getState().lastPassing.files, files)
  switchThread()
  assert.equal(useWorkspace.getState().lastPassing, undefined)
  switchThread('test1')
  assert.deepEqual(useWorkspace.getState().lastPassing.files, files)
  deleteThread('test1')
  assert.equal(useWorkspace.getState().lastPassing, undefined)
})

test('GitHub preflight runs reviewed changes without excluded edits and rejects failing tests', async () => {
  const review = { source: { baseline: { 'test_main.py': 'old', 'a.py': 'original' } },
    changes: [{ path: 'test_main.py', after: 'updated' }], files: { 'a.py': 'excluded' } }
  const check = ok => verifyPush(review, new AbortController().signal, async (_, path, code, signal, opts) => {
    assert.deepEqual(opts.tree.files, { 'test_main.py': 'updated', 'a.py': 'original' })
    assert.ok(opts.isolated)
    return { ok, stdout: '', stderr: 'failed' }
  })
  assert.equal(await check(true), 1)
  await assert.rejects(check(false), /failed/)
})

test('empty test suites do not count as passing checks', () => {
  assert.equal(buildResult('python', 0, 'Ran 0 tests in 0.000s\nOK').ok, false)
  assert.equal(buildResult('node', 0, 'ℹ tests 0\nℹ suites 0').ok, false)
  assert.equal(buildResult('test', 0, '# tests 0\n# suites 0').ok, false)
  assert.equal(buildResult('node', 0, '# tests 1').ok, true)
  assert.equal(buildResult('build', 1, 'failed').ok, false)
})

test('isolated build presets forbid host mounts and networking and cannot inject commands', () => {
  assert.throws(() => jobArgs('test', 'unknown'))
  for (const kind of ['build', 'test', 'node', 'python', 'typescript']) {
    const args = jobArgs('test', kind)
    assert.equal(args[args.indexOf('--network') + 1], 'none')
    assert.equal(args[args.indexOf('--user') + 1], '1000:1000')
    assert.ok(args.includes('--read-only') && !args.includes('--mount'))
  }
})

test('detached jobs isolate users, enforce concurrency, finish after disconnect, cancel and expire', async () => {
  let time = 100
  const wait = () => new Promise(resolve => setImmediate(resolve))
  let finish
  const q = jobQueue((body, signal) => new Promise((resolve, reject) => {
    finish = resolve
    signal.addEventListener('abort', reject)
  }), () => time)
  try {
    const row = q.start('a', { kind: 'build', key: 'secret', files: [1] })
    await wait()
    assert.equal(q.cancel('b', row.id), false)
    assert.deepEqual(q.list('b'), [])
    assert.throws(() => q.start('a', { kind: 'build' }))
    finish({ ok: true, output: 'results' })
    await wait()
    assert.equal(q.list('a')[0].status, 'passed')
    assert.doesNotMatch(JSON.stringify(q.list('a')), /secret|files/)
    const second = q.start('a', { kind: 'python' })
    await wait()
    q.cancel('a', second.id)
    await wait()
    assert.equal(q.list('a')[0].status, 'canceled')
    time += 3600001
    assert.deepEqual(q.list('a'), [])
  } finally { q.close() }
})

test('background model requests use fixed hosts and omit credentials from results', async () => {
  const body = { provider: 'openai', model: 'test', goal: 'review', key: 'hidden-key', files: [{ path: 'a', data: 'YQ==' }] }
  const signal = new AbortController().signal
  await assert.rejects(backgroundAgent({ ...body, provider: 'custom' }, signal), /Invalid/)
  const result = await backgroundAgent(body, signal, async (url, init) => {
    assert.equal(url, 'https://api.openai.com/v1/chat/completions')
    assert.ok(!init.body.includes('hidden-key'))
    return Response.json({ choices: [{ message: { content: 'hidden-key answer' } }], usage: { prompt_tokens: 50, completion_tokens: 10 } })
  })
  assert.equal(result.output, '[redacted] answer')
  assert.equal(result.input, 50)
})
