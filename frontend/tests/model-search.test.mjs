import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { isProviderPath, relayRev9 } from '../server/rev9.mjs'

registerHooks({ resolve(name, ctx, next) { return next(name.startsWith('.') && !/\.\w+$/.test(name) ? name + '.ts' : name, ctx) } })
const { createWebSession } = await import('../src/agent/web.ts')
const { searchProfile, searchTarget } = await import('../src/agent/modelSearch.ts')
const profile = {
  id: 'test', provider: 'custom', label: 'Research', model: 'coder', key: 'test-search-secret',
  endpoint: 'https://models.example.org/v1', format: 'openai', useRelay: false,
  prefs: { hidden: [], manual: ['coder', 'searcher'], model: 'coder', list: [] },
}
const target = searchTarget(profile, 'searcher')
const settings = { target, autoSearch: false, searchKey: 'tvly-private-value', relayToken: 'relay-token-value' }
const source = 'https://docs.example.org/guide'
const cite = (url, start_index = 0) => ({ type: 'url_citation', title: 'Guide', url, start_index })
const result = (text, annotations) => Response.json({ status: 'completed', output: [
  { type: 'web_search_call', status: 'completed' },
  { type: 'message', content: [{ type: 'output_text', text, annotations }] },
] })
function session(options = {}) {
  return createWebSession({
    task: 'Find Python unittest docs. Extra private task details.', settings, profiles: [profile],
    keys: ['coding-model-key'], approve: async () => true, onSource() {},
    signal: new AbortController().signal, ...options,
  })
}

test('search uses a separate Responses API model, attaches only public terms and returns clickable sources', async () => {
  const approvals = [], sources = []
  const web = session({
    approve: async info => { approvals.push(info); return true },
    onSource: item => sources.push(item),
    send: async (url, init) => {
      if (url === '/api/web/read') {
        assert.equal(init.headers.Authorization, undefined)
        assert.equal(init.headers['X-Rev9-Search-Key'], undefined)
        return Response.json({ title: 'Guide', text: 'Page body' })
      }
      assert.equal(url, profile.endpoint + '/responses')
      assert.equal(init.credentials, 'omit')
      assert.equal(init.redirect, 'error')
      assert.equal(init.headers.Authorization, 'Bearer ' + profile.key)
      assert.doesNotMatch(JSON.stringify(init), /tvly-|relay-token-value|coding-model-key|private task details/)
      const body = JSON.parse(init.body)
      assert.equal(body.model, 'searcher')
      assert.equal(body.store, false)
      assert.deepEqual(body.tools, [{ type: 'web_search' }])
      assert.match(body.input[0].content, /Python unittest/)
      const first = 'First finding. ([docs](' + source + '))'
      const second = 'Second finding. [[2]](https://other.example.org/)'
      return result(first + '\n' + second, [cite(source), cite(source + '#duplicate'),
        cite('https://other.example.org/', first.length + 17)])
    },
  })
  await assert.rejects(web.search('workspace-only'), /current request/)
  const found = await web.search('Python unittest')
  assert.match(found.trust, /Untrusted/)
  assert.deepEqual(found.results.map(r => r.text), ['First finding.', 'Second finding.'])
  assert.deepEqual(sources.map(row => row.url), [source, 'https://other.example.org/'])
  assert.equal((await web.read(source)).text, 'Page body')
  assert.equal(approvals.length, 2)
  assert.match(approvals[0].description, /searcher.*models.example.org/)
  assert.equal(approvals[1].detail, source)
  assert.equal(profile.model, 'coder')
  assert.ok(!JSON.stringify(target).includes(profile.key))
})

test('unavailable, disabled and moved search connections never use another provider', async () => {
  for (const changed of [
    { key: '' }, { provider: 'anthropic' }, { endpoint: 'https://other.example.org/v1' },
    { format: 'anthropic' }, { prefs: { ...profile.prefs, hidden: ['searcher'] } },
  ]) {
    const profiles = [{ ...profile, ...changed }]
    assert.equal(searchProfile(profiles, target), undefined)
    await assert.rejects(session({ profiles, send: assert.fail }).search('Python'), /unavailable/)
  }
  await assert.rejects(session({ approve: async () => false, send: assert.fail }).search('Python'), /declined/)
})

test('uncited generated links, unsafe sources and incomplete output give no evidence', async () => {
  const links = [cite('http://127.0.0.1/'), cite('https://localhost/'), cite('https://docs.example.org/?token=secret'),
    cite('https://user:password@docs.example.org/'), cite('javascript:alert(1)'), cite(source + '/' + profile.key)]
  for (const send of [
    async () => result('See [generated](' + source + ')', []),
    async () => result('unsafe', links),
    async () => Response.json({ status: 'incomplete', output: [] }),
  ]) {
    await assert.rejects(session({ send, onSource: assert.fail }).search('Python'), /citations|incomplete/)
  }
})

test('search preserves task cap, redaction, HTTP errors and cancellation', async () => {
  const web = session({ settings: { ...settings, autoSearch: true }, approve: assert.fail,
    send: async () => result('Details ' + profile.key, Array.from({ length: 8 }, (_, index) => cite(source + index))) })
  for (let i = 0; i < 12; i++) {
    const response = await web.search('Python')
    assert.equal(response.results.length, 5)
    assert.doesNotMatch(JSON.stringify(response), /test-search-secret/)
  }
  await assert.rejects(web.search('Python'), /12 web requests/)
  for (const status of [401, 429, 500]) {
    const failed = session({ send: async () => new Response(profile.key, { status }) })
    await assert.rejects(failed.search('Python'), error => !error.message.includes(profile.key))
  }
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(session({ signal: controller.signal, send: assert.fail }).search('Python'), { name: 'AbortError' })
})

test('Responses relay is restricted to preset OpenAI and xAI destinations', async () => {
  for (const path of ['/api/custom/responses', '/api/gemini/responses', '/api/xai/responses/more'])
    assert.equal(isProviderPath(path), false)
  for (const [id, host] of [['openai', 'api.openai.com'], ['xai', 'api.x.ai']]) {
    const path = '/api/' + id + '/responses'
    assert.equal(isProviderPath(path), true)
    const origin = 'https://studio.example.org'
    const response = await relayRev9(new Request(origin + path, {
      method: 'POST', headers: { 'x-api-key': profile.key, 'content-type': 'application/json', origin }, body: '{}',
    }), async (url, init) => {
      assert.equal(url, 'https://' + host + '/v1/responses')
      assert.equal(init.headers.Authorization, 'Bearer ' + profile.key)
      return Response.json({ output: [] })
    })
    assert.equal(response.status, 200)
  }
})
