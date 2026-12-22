import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { once } from 'node:events'
import { createServer, connect } from 'node:net'
import { registryServer } from '../server/terminal/registry.mjs'
import { buildTargets, jobArgs, jobQueue, needsRegistry } from '../server/terminal/jobs.mjs'

registerHooks({ resolve(name, ctx, next) { return next(name.startsWith('.') && !/\.\w+$/.test(name) ? name + '.ts' : name, ctx) } })
globalThis.document = { querySelector: () => ({ content: 'owner' }) }
await import('../src/store/storage.ts')
delete globalThis.document
const { buildCopy } = await import('../src/terminal/jobs.ts')
const { useWorkspace } = await import('../src/store/state.ts')
const { createVerifier } = await import('../src/agent/verification.ts')
const { createToolSession, toolsForMode } = await import('../src/agent/tools.ts')

test('registry proxy refuses unexpected destinations and revokes access before project commands', async t => {
  const local = createServer(socket => socket.pipe(socket))
  local.listen(0, '127.0.0.1')
  await once(local, 'listening')
  t.after(() => local.close())
  const hosts = []
  const proxy = registryServer('test', new AbortController().signal, async url => {
    hosts.push(url.hostname)
    return '203.0.113.7'
  }, options => {
    assert.deepEqual(options, { host: '203.0.113.7', port: 443 })
    return connect(local.address().port, '127.0.0.1')
  })
  t.after(() => proxy.stop())
  proxy.server.listen(0, '127.0.0.1')
  await once(proxy.server, 'listening')
  async function request(method) {
    const client = connect(proxy.server.address().port, '127.0.0.1')
    try {
      client.write(method + ' HTTP/1.1\r\nHost: localhost\r\nContent-Length: 0\r\n\r\n')
      const [response] = await once(client, 'data', { signal: AbortSignal.timeout(2000) })
      return Number(response.toString().split(' ')[1])
    } finally { client.destroy() }
  }
  for (const host of ['registry.npmjs.org.bad.com:443', 'pypi.org:443', '127.0.0.1:443', 'registry.npmjs.org:80'])
    assert.equal(await request('CONNECT ' + host), 403)
  assert.equal(await request('CONNECT registry.npmjs.org:443'), 200)
  assert.equal(await request('POST /finish'), 204)
  assert.equal(await request('CONNECT registry.npmjs.org:443'), 403)
  assert.deepEqual(hosts, ['registry.npmjs.org'])
})

test('install jobs use an isolated, fixed command and a single scoped socket', () => {
  const socket = '/tmp/rev9-registry-12Ab98/proxy.sock'
  for (const kind of ['apk', 'install']) {
    assert.equal(needsRegistry({ kind }), true)
    assert.throws(() => jobArgs('test', kind))
    assert.throws(() => jobArgs('test', kind, '/var/run/docker.sock'))
    const args = jobArgs('test', kind, socket)
    assert.equal(args[args.indexOf('--network') + 1], 'none')
    assert.equal(args[args.indexOf('--mount') + 1], 'type=bind,source=' + socket + ',target=/run/rev9-registry.sock,readonly')
    assert.deepEqual(args.slice(-3), [kind, '.', 'yes'])
  }
  assert.equal(jobArgs('test', 'node').includes('--mount'), false)
  assert.deepEqual(buildTargets('node', [{path:'test.js'}, {path:'demo.js'}, {path:'test;id.js'}]), ['test.js'])
  assert.deepEqual(buildTargets('test', [{path:'test.js'}]), [])
  assert.deepEqual(jobArgs('test', 'python', socket, ['test_a.py']).slice(-3), ['unittest', '-v', './test_a.py'])
})

test('artifact bytes are private, separate from logs, and cleared on removal or expiry', async t => {
  let now = 1
  const jobs = jobQueue(async () => ({ ok: true, output: 'ok', bytes: Buffer.from('{}'), filename: 'package-lock.json' }), () => now)
  t.after(() => jobs.close())
  for (const expire of [false, true]) {
    const { id } = jobs.start('owner', { kind: 'install' })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(jobs.list('owner')[0].size, 2)
    assert.equal('bytes' in jobs.list('owner')[0], false)
    assert.equal(jobs.artifact('guest', id), undefined)
    assert.equal(jobs.artifact('owner', id).bytes.toString(), '{}')
    if (expire) now += 3600000
    else assert.equal(jobs.cancel('owner', id), true)
    assert.equal(jobs.artifact('owner', id), undefined)
  }
})

test('nested jobs require saved manifests and reject unrelated files and secrets', () => {
  const files = { 'repo/app/package.json': '{}', 'repo/app/src/index.js': '1' }
  assert.deepEqual(buildCopy('build', files, [], 'repo/app/', true).map(file => file.path), ['package.json', 'src/index.js'])
  assert.throws(() => buildCopy('pytest', files, [], 'repo/app', true), /requirements.txt/)
  assert.throws(() => buildCopy('install', { 'main.js': '1' }, [], '', true), /package.json/)
  assert.throws(() => buildCopy('test', { ...files, 'secret': '' }, [], 'repo/app', true), /inside/)
  assert.throws(() => buildCopy('test', { ...files, 'repo/app/.env': 'KEY=value' }, [], 'repo/app', true))
})

test('agent needs approval and credits only explicitly tested files on the same saved revision', async t => {
  const signal = new AbortController().signal
  const files = { 'app/package.json': '{}', 'app/test.js': '1', 'app/test_b.py': 'pass' }
  useWorkspace.setState({ files })
  const rerun = []
  const verifier = createVerifier(signal, [], { sandbox: async (_, path) => {
    rerun.push(path)
    return { ok: true }
  } })
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(JSON.parse(options.body))
    if (url.endsWith('/jobs')) return Response.json({ jobs: [{ id: 'job', status: 'passed', output: 'ok', tested: ['test.js','test_b.py'] }] })
    return Response.json({ id: 'job' })
  })
  const approvals = []
  const job = { name: 'runBuild', id: '1', input: { kind: 'node', directory: 'app', install: true, paths: ['app/package.json', 'app/test.js'] } }
  const run = allow => createToolSession(toolsForMode('Code'), signal,
    async request => { approvals.push(request.title); return allow }, 2, undefined, undefined, undefined, [], verifier.recordBuildTests).toolCall(job)
  assert.ok((await run(false)).is_error)
  assert.equal(calls.length, 0)
  const result = await run(true)
  assert.ok(!result.is_error, result.content)
  assert.deepEqual(approvals, ['Allow package downloads for this job?', 'Allow package downloads for this job?', 'Share build output?'])
  assert.equal(calls[1].install, true)
  assert.deepEqual(calls[1].files.map(file => file.path), ['package.json','test.js'])
  assert.equal((await verifier.verify()).status, 'passed')
  assert.deepEqual(rerun, ['app/test_b.py'])
  useWorkspace.setState({ files: { ...files, 'app/src.js': 'changed' } })
  await verifier.verify()
  assert.ok(rerun.includes('app/test.js'))
})
