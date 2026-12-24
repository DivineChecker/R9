import { weenyIdentity } from '../server/terminal/identity.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { makeFreestyle } from '../server/terminal/freestyle.mjs'
import { attachTerminal, terminalRoute } from '../server/terminal/service.mjs'

const key = 'sample-private-key'
const signal = new AbortController().signal
const start = Date.parse('2026-01-01T00:00:00Z')
function setup(t, execute = () => ({ statusCode: 0, stdout: 'ok' })) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: start })
  const traffic = []
  let count = 0
  const cloud = makeFreestyle({ key, request: async (url, opts) => {
    const { method, body } = opts
    assert.equal(opts.headers.Authorization, 'Bearer ' + key)
    assert.equal(opts.redirect, 'error')
    assert(!body?.includes(key))
    const path = url.slice('https://api.freestyle.sh/v5/vms'.length)
    const data = body && JSON.parse(body)
    traffic.push({ path, method, data })
    if (!path) return Response.json({ id: 'vm-' + ++count, createdAt: new Date().toISOString() })
    if (path.endsWith('/exec-await')) return Response.json(await execute(data, opts.signal))
    return Response.json({})
  } })
  return { cloud, traffic, tick: ms => t.mock.timers.tick(ms), run: (id = 'a', s = signal) => cloud.run(id, 'true', [], s) }
}

test('VM creation is lazy and offline, repeat use resets the 60s timer, and idle VMs are destroyed', async t => {
  const { run, traffic, tick } = setup(t)
  assert.equal(traffic.length, 0)
  await run()
  assert.equal(traffic[0].data.ttlSeconds, 60)
  assert.deepEqual(traffic[0].data.firewall.rules, [])
  tick(59000)
  await run()
  assert.equal(traffic.at(-1).data.ttlSeconds, 119)
  tick(59999)
  assert(!traffic.some(r => r.method === 'DELETE'))
  tick(1)
  assert.deepEqual(traffic.at(-1), { path: '/vm-1', method: 'DELETE', data: undefined })
  await run()
  assert.equal(traffic.at(-1).path, '/vm-2')
  await run('new chat')
  assert.equal(traffic.at(-1).path, '/vm-3')
  assert(traffic.some(r => r.method === 'DELETE' && r.path === '/vm-2'))
})

test('silent commands keep a lease beyond one minute and logout or abort stops the VM', async t => {
  const ready = Promise.withResolvers()
  const { run, traffic, tick } = setup(t, async (_, active) => {
    ready.resolve()
    await once(active, 'abort')
    throw Error('stopped')
  })
  const controller = new AbortController()
  const running = run('a', controller.signal)
  await ready.promise
  await assert.rejects(run('b'), /already running/)
  for (let i = 1; i <= 4; i++) {
    tick(20000)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(traffic.at(-1).data.ttlSeconds, 60 + i * 20)
  }
  controller.abort()
  await assert.rejects(running, /interrupted/)
  assert.equal(traffic.at(-1).method, 'DELETE')
  const requests = traffic.length
  tick(120000)
  assert.equal(traffic.length, requests)
})

test('workspace input handles quoting, reports exit status and filters the provider key', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'rev9-cloud-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const { cloud } = setup(t, data => {
    const response = spawnSync('sh', ['-c', data.command], {
      env: { PATH: '/usr/bin:/bin', TMPDIR: dir }, input: Buffer.from(data.stdin, 'base64'), encoding: 'utf8',
    })
    return { statusCode: response.status, stdout: response.stdout, stderr: key }
  })
  const files = [{ path: "a b/it's a file.txt", data: Buffer.from('verified').toString('base64') }]
  const result = await cloud.run('one', 'cat "a b/it\'s a file.txt"; exit 3', files, signal)
  assert.equal(result.code, 3)
  assert.equal(result.output, 'verified\n[redacted]')
  await cloud.close()
})

test('relay enforces login, origin and upload limits, and only exposes the feature when configured', async t => {
  assert.equal(makeFreestyle({}), undefined)
  const origin = 'https://studio.example'
  const identify = weenyIdentity('owner@example.org')
  const server = createServer((req, res) => adapter.route(req, res, req.url))
  let calls = 0
  const adapter = attachTerminal(server, { origin, identify, runtimeFor: () => ({}), cloudFor: () => ({
    close: async () => {}, run: async () => { calls++; return { code: 0, output: 'ok' } },
  }) })
  server.listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  const headers = { Origin: origin, 'X-Weeny-User': 'owner@example.org', 'X-Rev9-Account': 'owner', 'Content-Type': 'application/json' }
  const post = (path, body, h = headers) => fetch('http://127.0.0.1:' + server.address().port + terminalRoute + path, {
    method: 'POST', headers: h, body: JSON.stringify(body),
  })
  const path = '/freestyle/run'
  const body = { command: 'true', attachment: crypto.randomUUID(), files: [] }
  assert.equal((await post(path, body)).status, 401)
  const login = await post('/session', {})
  assert.equal((await login.json()).freestyle, true)
  headers.Cookie = login.headers.get('set-cookie').split(';')[0]
  assert.equal((await post(path, body, { ...headers, Origin: 'null' })).status, 403)
  for (const p of ['../bad', '.env', '.git/config', 'keys.pem'])
    assert.equal((await post(path, { ...body, files: [{ path: p, data: '' }] })).status, 400)
  assert.equal((await post(path, body)).status, 200)
  assert.equal(calls, 1)
})

test('long commands poll a fixed origin without replaying or following response URLs', async () => {
  const calls = []
  const cloud = makeFreestyle({ key, request: async (url, opts) => {
    calls.push([url, opts.method])
    if (url.endsWith('/exec-await')) return Response.json({ requestId: 'job-1', resultUrl: 'https://other.invalid' }, { status: 202 })
    if (url.endsWith('/job-1')) return Response.json({ stdout: 'passed', statusCode: 0 })
    return Response.json({ id: 'vm', createdAt: new Date().toISOString() })
  } })
  assert.equal((await cloud.run('scope', 'true', [], signal)).output, 'passed')
  assert.deepEqual(calls.filter(([, method]) => method === 'GET'), [['https://api.freestyle.sh/v5/background-requests/job-1', 'GET']])
  assert.equal(calls.filter(([url]) => url.endsWith('/exec-await')).length, 1)
  await cloud.close()
})
