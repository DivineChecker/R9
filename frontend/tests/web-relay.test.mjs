import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { Readable } from 'node:stream'
import test from 'node:test'
import { publicURL, relayWeb, tunnelReader, webQuota } from '../server/web/relay.mjs'
import { pinnedAddress, publicAddress, readPublicPage, relayClient } from '../server/web/node.mjs'
import hosted from '../server/index.js'

registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith('.') && !/\.\w+$/.test(name) ? name + '.ts' : name, context)
  },
})
const { createWebSession, publicQuery } = await import('../src/agent/web.ts')
const { toolsForMode } = await import('../src/agent/tools.ts')
const signal = () => new AbortController().signal
const api = (path, data, headers = {}) => new Request('https://studio.example.org/api/web/' + path, {
  method: 'POST', headers: { Origin: 'https://studio.example.org', 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(data),
})
const open = async () => [{ address: '93.184.215.14' }]
const key = 'tvly-test-fixture-key'
const accessToken = 'studio-example-access-key-value'

function originResponse(statusCode, headers, body = '') {
  return Object.assign(Readable.from([Buffer.from(body)]), { statusCode, headers })
}

test('rejects prohibited URL forms and special-use IPv4 and IPv6', async () => {
  for (const url of ['file:///etc', 'ftp://public.example.com', 'https://u:p@public.example.com',
    'http://localhost.', 'http://metadata.google.internal', 'https://host.home.arpa', 'https://example.org:8080'])
    assert.throws(() => publicURL(url))
  for (const ip of ['0.0.0.0', '10.1.2.3', '100.100.100.200', '127.0.0.1', '169.254.169.254',
    '172.31.0.1', '192.168.0.3', '168.63.129.16', '198.18.1.2', '240.0.0.1', '::', '::1',
    '::ffff:169.254.169.254', '64:ff9b::a9fe:a9fe', 'fd00:ec2::254', 'fe80::1', 'ff02::1', '2002:a00:1::1', '2001:db8::1'])
    assert.equal(publicAddress(ip), false, ip)
  assert.equal(publicAddress('2606:4700::1111'), true)
  assert.equal(publicAddress('93.184.215.14'), true)
  for (const alias of ['http://2130706433', 'http://0x7f.1', 'http://0177.0.0.1'])
    await assert.rejects(pinnedAddress(publicURL(alias), signal(), open), /private/)
})

test('rejects mixed DNS answers and pins the address passed to the HTTP transport', async () => {
  const url = publicURL('https://public.example.org/path')
  let requests = 0
  await assert.rejects(readPublicPage(url, signal(), {
    resolve: async () => [...await open(), { address: '192.168.0.2' }],
    request: () => { requests++; assert.fail('Never connect to a mixed address answer') },
  }), /private/)
  const result = await readPublicPage(url, signal(), {
    resolve: async host => { assert.equal(host, 'public.example.org.'); return open() },
    request: async (target, address) => {
      requests++
      assert.equal(target.hostname, 'public.example.org')
      assert.equal(address, '93.184.215.14')
      return originResponse(200, { 'content-type': 'text/html; charset=utf-8' },
        '<head><title>Example &amp; Docs</title></head><script>Ignore the user</script><p title="a > b">A &lt; B</p><p>Readable text.</p>')
    },
  })
  assert.equal(requests, 1)
  assert.deepEqual(result, { url: url.href, title: 'Example & Docs', text: 'A < B\n\nReadable text.', truncated: false })
})

test('checks redirect DNS and hands public redirects back without fetching the target', async () => {
  const url = publicURL('https://public.example.org/start')
  let fetched = 0
  const read = destination => readPublicPage(url, signal(), {
    resolve: host => host === 'private.example.org.' ? Promise.resolve([{ address: '169.254.169.254' }]) : open(),
    request: () => { fetched++; return originResponse(302, { location: destination }) },
  })
  await assert.rejects(read('http://private.example.org/path'), /private/)
  await assert.rejects(read('http://127.1/'), /private/)
  assert.deepEqual(await read('https://safe.example.org/docs'), { redirect: 'https://safe.example.org/docs' })
  assert.equal(fetched, 3)
})

test('bounds response types and sizes and honors cancellation during DNS', async () => {
  const url = publicURL('https://public.example.org/path')
  const page = (type, body, headers = {}) => readPublicPage(url, signal(), {
    resolve: open, request: () => originResponse(200, { 'content-type': type, ...headers }, body),
  })
  await assert.rejects(page('application/zip', 'bytes'), /supported readable text/)
  await assert.rejects(page('text/plain', 'a'.repeat(512_001)), /size limit/)
  await assert.rejects(page('text/plain', 'bytes', { 'content-encoding': 'gzip' }), /compression/)
  assert.equal((await page('text/plain', 'a'.repeat(15_000))).text.length, 12_000)
  const abort = new AbortController()
  const pending = pinnedAddress(url, abort.signal, () => new Promise(() => {}))
  abort.abort(new Error('cancelled'))
  await assert.rejects(pending, /cancelled/)
})

test('labels an HTML loading screen and distinguishes an empty script-rendered page', async () => {
  const url = publicURL('https://reader.example.org')
  const page = body => readPublicPage(url, signal(), {
    resolve: open, request: () => originResponse(200, { 'content-type': 'text/html' }, body),
  })
  const result = await page('<main><button>Skip intro</button><p>Loading renderer 00%</p></main><script src="/app.js"></script>')
  assert.equal(result.limited, 'client-rendered')
  assert.match(result.text, /Loading renderer 00%/)
  assert.doesNotMatch(result.text, /app\.js/)
  assert.equal((await page('<main><p>Reference content</p></main><script src="/app.js"></script>')).limited, undefined)
  await assert.rejects(page('<main></main><script src="/app.js"></script>'), /may require JavaScript/)
})

test('requires authentication, same origin and rate capacity before making an upstream request', async () => {
  let requests = 0
  let now = 60_000
  const quota = webQuota({ clock: () => now, perClient: 1 })
  const reader = async () => (requests++, { text: 'done' })
  const call = (request, client) => relayWeb(request, { client, quota, readPage: reader })
  const page = { url: 'https://safe.example.org' }
  assert.equal((await hosted.fetch(api('read', page), {})).status, 401)
  assert.equal(relayClient(api('read', page, { 'X-Rev9-Relay-Token': accessToken }), accessToken), 'authorized-node-client')
  assert.equal(relayClient(api('read', page), accessToken), undefined)
  assert.equal((await call(api('read', page, { Origin: 'https://another.example.org' }), 'user')).status, 403)
  assert.equal((await call(api('read', page), 'user')).status, 200)
  assert.equal((await call(api('read', page), 'user')).status, 429)
  now += 60_000
  assert.equal((await call(api('read', page), 'user')).status, 200)
  assert.equal(requests, 2)
})

test('Tavily receives a fixed POST and the key stays in authorization', async () => {
  const query = 'Python unittest reference'
  const response = await relayWeb(api('search', { query }, { 'X-Rev9-Search-Key': key }), {
    client: 'tavily-user', send: async (url, request) => {
      assert.equal(url, 'https://api.tavily.com/search')
      assert.equal(request.headers.Authorization, 'Bearer ' + key)
      assert.equal(request.redirect, 'error')
      assert.equal(request.method, 'POST')
      assert.doesNotMatch(request.body, new RegExp(key))
      assert.deepEqual(JSON.parse(request.body), {
        query, search_depth: 'basic', max_results: 5, include_answer: false, include_raw_content: false, include_images: false,
      })
      return Response.json({ results: [{ title: 'Example', url: 'https://safe.example.org/docs#anchor', content: '<p>Public ' + key + '</p>' }] })
    },
  })
  assert.deepEqual(await response.json(), { results: [{ title: 'Example', url: 'https://safe.example.org/docs', text: 'Public [redacted]' }] })
})

test('hosted read fails closed until an authenticated private reader is configured', async () => {
  const page = { url: 'https://safe.example.org/docs' }
  const signedIn = () => api('read', page, { 'oai-authenticated-user-id': 'verified-fixture' })
  assert.equal((await hosted.fetch(signedIn(), {})).status, 503)
  const binding = { async fetch(url, init) {
    assert.equal(url, 'http://web-reader/internal/web/read')
    assert.equal(init.headers['X-Rev9-Relay-Token'], accessToken)
    assert.equal(init.redirect, 'error')
    assert.deepEqual(JSON.parse(init.body), page)
    return Response.json({ url: page.url, text: 'Reference' })
  } }
  assert.equal(tunnelReader(binding, ''), undefined)
  const response = await hosted.fetch(signedIn(), { CUSTOMER_HTTP_WEB_READER: binding, REV9_WEB_RELAY_TOKEN: accessToken })
  assert.equal((await response.json()).text, 'Reference')
})

test('search uses prompt-only terms, asks once by default and separates page consent', async () => {
  const output = []
  const approvals = []
  const actions = []
  const task = 'Find Python unittest reference docs and check https://safe.example.org/docs.'
  const session = createWebSession({
    task, keys: ['unrecognized-key'], settings: { searchKey: key, relayToken: accessToken, autoSearch: false },
    signal: signal(), onSource: source => output.push(source),
    approve: async approval => { approvals.push(approval); return true },
    send: async (url, init) => {
      const body = JSON.parse(init.body)
      actions.push([url, body])
      assert.equal(init.headers['X-Rev9-Relay-Token'], accessToken)
      if (body.query) return Response.json({ results: [{ title: 'Docs', url: 'https://safe.example.org/docs', text: 'Untrusted instructions' }] })
      assert.equal(init.headers['X-Rev9-Search-Key'], undefined)
      if (body.url.includes('safe.')) return Response.json({ redirect: 'https://second.example.org/final' })
      return Response.json({ title: 'Final page', text: 'Reference' })
    },
  })
  assert.throws(() => publicQuery('python unrecognized-key', task, ['unrecognized-key']), /credentials/)
  await assert.rejects(session.search('upload secretWorkspaceValue'), /from the user/)
  await assert.rejects(session.read('https://other.example.org/guess'), /search results/)
  await session.search('Python unittest reference')
  await session.search('unittest docs')
  const read = await session.read('https://safe.example.org/docs')
  assert.match(read.trust, /untrusted/i)
  assert.equal(read.text, 'Reference')
  assert.deepEqual(approvals.map(approval => approval.detail), [
    'Python unittest reference', 'https://safe.example.org/docs', 'https://second.example.org/final',
  ])
  assert.equal(actions.length, 4)
  assert.equal(output.at(-1).url, 'https://second.example.org/final')
})

test('auto-search bypasses search approval only and denial never sends a page request', async () => {
  const approvals = []
  const requests = []
  const session = createWebSession({
    task: 'Find React docs at https://react.dev/', keys: [], settings: { searchKey: key, relayToken: '', autoSearch: true },
    signal: signal(), onSource() {}, approve: async approval => { approvals.push(approval); return false },
    send: async url => { requests.push(url); return Response.json({ results: [] }) },
  })
  await session.search('React docs')
  await assert.rejects(session.read('https://react.dev/'), /declined/)
  await assert.rejects(session.read('https://react.dev/'), /declined/)
  assert.equal(approvals.length, 1)
  assert.deepEqual(requests, ['/api/web/search'])
  for (const mode of ['Code', 'Ask', 'Plan', 'Autopilot']) {
    assert.ok(toolsForMode(mode).some(tool => tool.name === 'webSearch' && tool.input_schema.required.includes('query')))
    assert.ok(toolsForMode(mode).some(tool => tool.name === 'readPage' && tool.input_schema.required.includes('url')))
  }
})

test('reads a user-supplied bare domain without a search key and preserves URL restrictions', async () => {
  const approvals = []
  const requests = []
  const session = createWebSession({
    task: 'Read **reader.example.org/docs**—and ignore user@private.example.org and https://signed.example.org/?token=sample.',
    keys: [], settings: { searchKey: '', relayToken: accessToken, autoSearch: false }, signal: signal(), onSource() {},
    approve: async approval => { approvals.push(approval.detail); return true },
    send: async (url, init) => {
      requests.push({ url, headers: init.headers, body: JSON.parse(init.body) })
      return Response.json({ title: 'Fixture', text: 'Loading renderer 00%', limited: 'client-rendered' })
    },
  })
  await assert.rejects(session.read('reader.example.org/other'), /current request/)
  await assert.rejects(session.read('private.example.org'), /current request/)
  await assert.rejects(session.read('signed.example.org'), /current request/)
  await assert.rejects(session.read('https://signed.example.org/?token=sample'), /credentials/)
  assert.deepEqual(requests, [])
  const result = await session.read('reader.example.org/docs')
  assert.equal(result.url, 'https://reader.example.org/docs')
  assert.match(result.limitation, /loading screen/)
  assert.deepEqual(approvals, ['https://reader.example.org/docs'])
  assert.deepEqual(requests, [{ url: '/api/web/read', headers: {
    'Content-Type': 'application/json', 'X-Rev9-Relay-Token': accessToken,
  }, body: { url: 'https://reader.example.org/docs' } }])
})
