import { weenyIdentity } from '../server/terminal/identity.mjs'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateKeyPairSync } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import { makeSSH, provision, sshArgs } from '../server/terminal/ssh.mjs'
import { attachTerminal, terminalRoute } from '../server/terminal/service.mjs'

registerHooks({ resolve(name, context, next) {
  return next(name.startsWith('.') && !/\.\w+$/.test(name) ? name + '.ts' : name, context)
} })
const { useAccess, createAccessSession } = await import('../src/access/session.ts')
const { toolsForMode } = await import('../src/agent/tools.ts')
const { createVerifier } = await import('../src/agent/verification.ts')
const { useRuntime } = await import('../src/store/state.ts')
const ssh = { alias: 'demo', id: 'a'.repeat(64), host: 'example.test', user: 'deploy', port: 22 }
const tab = { origin: 'https://site.invalid', id: 'tab' }
const allow = async () => {}
const deny = async () => { throw Error('Denied') }
const signal = new AbortController().signal

test('only attached main-agent tools appear in editing modes', () => {
  const names = mode => toolsForMode(mode).map(tool => tool.name).filter(name => ['browserTab','runSSH'].includes(name))
  useAccess.setState({}, true)
  assert.deepEqual(names('Code'), [])
  useAccess.setState({ ssh, tab })
  for (const mode of ['Ask', 'Plan']) assert.deepEqual(names(mode), [])
  for (const mode of ['Code', 'Autopilot']) assert.deepEqual(names(mode), ['runSSH','browserTab'])
})

test('server profiles pin keys, isolate identities and reject arbitrary hosts or untrusted arguments', t => {
  const dir = mkdtempSync(join(tmpdir(), 'rev9-ssh-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const bytes = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)
  const hostKey = 'ssh-ed25519 ' + Buffer.concat([Buffer.from('0000000b7373682d6564323535313900000020','hex'), bytes]).toString('base64')
  const config = { ...ssh, hostKey }
  for (const diff of [{ host: '-oX=yes' }, { alias: '../escape' }, { port: 0 }, { user: 'root' }, { hostKey: hostKey + '\nx' }])
    assert.throws(() => provision(dir, { ...config, ...diff }))
  const key = provision(dir, config)
  const relay = makeSSH(dir)
  const [dest] = relay.list()
  assert.equal(dest.publicKey, key)
  assert.doesNotMatch(JSON.stringify(dest), /PRIVATE KEY|known_hosts|identity/)
  assert.throws(() => relay.run('other', 'date', signal))
  assert.throws(() => relay.run(dest.id, 'date\u0000', signal))
  const args = sshArgs(dir, dest, 'echo hi && echo done')
  assert.ok(args.includes('-oStrictHostKeyChecking=yes'))
  assert.ok(args.includes('-oIdentityAgent=none'))
  assert.deepEqual(args.slice(-3), ['--', ssh.host, 'echo hi && echo done'])
  writeFileSync(join(dir, 'demo', 'known_hosts'), '')
  assert.throws(() => relay.list(), /mismatch/)
})

test('SSH command and output both require approval and credentials stay out of shared results', async () => {
  useAccess.setState({ ssh }, true)
  const ran = []
  const session = createAccessSession(signal, ['fixture-secret-123'], { sshRequest: async (_, body) => {
    ran.push(body)
    return { code: 0, output: 'fixture-secret-123 healthy' }
  } })
  const call = { name: 'runSSH', input: { command: 'check health', check: true } }
  await assert.rejects(session.run(call, deny), /Denied/)
  await assert.rejects(session.run({ ...call, input: { command: 'echo fixture-secret-123' } }, allow), /credentials/)
  assert.equal(ran.length, 0)
  await assert.rejects(session.run(call, async p => p.confirm === 'Share result' ? deny() : allow()), /Denied/)
  assert.doesNotMatch(JSON.stringify(useRuntime.getState().terminal), /healthy|fixture-secret/)
  const reply = await session.run(call, allow)
  assert.match(reply.text, /redacted.*healthy/)
  assert.doesNotMatch(reply.text, /fixture-secret/)
  await assert.rejects(session.run(call, async () => useAccess.setState({ ssh: undefined })), /disconnected/)
  assert.equal(ran.length, 2)
})

test('shared tab actions require a reviewed result, valid ref and one fresh approval', async () => {
  useAccess.setState({ tab }, true)
  const sent = []
  const session = createAccessSession(signal, [], { tabRequest: async request => {
    sent.push(request)
    return { title: 'Website', text: 'Ready', snapshot: 'one', controls: [{ ref: 1, kind: 'click', label: 'Next' }] }
  } })
  const call = (input, approve = allow) => session.run({ name: 'browserTab', input }, approve)
  const click = { action: 'click', ref: 1 }
  await assert.rejects(call({ action: 'inspect' }, deny), /Denied/)
  await assert.rejects(call(click), /Inspect/)
  assert.equal((await call({ action: 'inspect', expect: 'Missing' })).error, true)
  assert.equal((await call({ action: 'inspect', expect: 'Ready' })).error, false)
  await assert.rejects(call({ ...click, ref: 2 }), /control/)
  await assert.rejects(call({ action: 'navigate', value: '//other.invalid/' }), /attached website/)
  await assert.rejects(call(click, deny), /Denied/)
  await call(click)
  await assert.rejects(call(click), /Inspect/)
  assert.equal(sent.filter(r => r.action === 'click').length, 1)
  assert.equal(sent.at(-1).snapshot, 'one')
})

test('remote changes invalidate verification independently of local passing checks', async () => {
  const verifier = createVerifier(signal, [])
  verifier.recordExternal('Remote SSH check', true)
  assert.equal((await verifier.verify()).status, 'passed')
  verifier.recordExternal('Shared tab check', false)
  assert.equal((await verifier.verify()).status, 'failed')
  verifier.recordExternal('Shared tab check', true)
  verifier.recordExternal('Remote SSH check', false)
  assert.equal((await verifier.verify()).status, 'failed')
})

test('relay enforces login, exact HTTPS origin and cancellation on logout', async t => {
  const origin = 'https://studio.example'
  const identify = weenyIdentity('owner@example.org')
  const server = createServer((req, res) => adapter.route(req, res, req.url))
  const { promise, resolve } = Promise.withResolvers()
  const adapter = attachTerminal(server, { origin, identify, runtimeFor: () => ({}), ssh: {
    list: () => [ssh],
    run: async (_, __, signal) => { resolve(); await once(signal, 'abort'); throw Error('cancel') },
  } })
  server.listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  const headers = { Origin: origin, 'X-Weeny-User': 'owner@example.org', 'X-Rev9-Account': 'owner', 'Content-Type': 'application/json' }
  const post = (path, body = {}, hdrs = headers) => fetch('http://127.0.0.1:' + server.address().port + terminalRoute + path, {
    method: 'POST', headers: hdrs, body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
  })
  assert.equal((await post('/ssh/list')).status, 401)
  const login = await post('/session', {})
  headers.Cookie = login.headers.get('set-cookie').split(';')[0]
  assert.equal((await post('/ssh/run', {}, { ...headers, Origin: 'null' })).status, 403)
  assert.deepEqual(await (await post('/ssh/list')).json(), { targets: [ssh] })
  const request = post('/ssh/run', { id: ssh.id, command: 'sample' })
  await promise
  assert.equal((await post('/ssh/run')).status, 409)
  await post('/logout')
  assert.equal((await request).status, 502)
  assert.equal((await post('/ssh/list')).status, 401)
})

test('the browser worker checks the Studio origin, top frame, target id and expiry', async () => {
  let handler, calls = 0
  const storage = { target: { ...tab, tab: 3, expires: Date.now() + 10000 } }
  const origin = 'https://studio.example'
  const chrome = {
    action: { onClicked: { addListener() {} }, async setBadgeText() {} }, tabs: { onRemoved: { addListener() {} } },
    storage: { session: { get: () => storage, remove: () => { delete storage.target } } },
    scripting: { executeScript: () => { calls++; return [{ result: { done: true } }] } },
    runtime: { id: 'rev9', onMessage: { addListener(fn) { handler = fn } } },
  }
  runInNewContext(readFileSync('src/access/worker.js', 'utf8'), { chrome, studio: origin })
  const sender = { id: 'rev9', origin, frameId: 0 }
  const req = { action: 'inspect', id: tab.id }
  for (const diff of [{ id: 'another' }, { origin: tab.origin }, { frameId: 1 }])
    assert.equal(handler(req, { ...sender, ...diff }, () => {}), false)
  const send = body => new Promise(resolve => handler(body, sender, resolve))
  assert.ok((await send({ ...req, id: 'other' })).error)
  assert.ok((await send({ ...req, action: 'eval' })).error)
  assert.equal(calls, 0)
  assert.ok((await send(req)).done)
  storage.target.expires = 1
  assert.ok((await send(req)).error)
  assert.equal(calls, 1)
})

test('Freestyle requires an attachment, selected safe files, command approval and output review', async () => {
  const { useWorkspace } = await import('../src/store/state.ts')
  useWorkspace.setState({ files: { 'test.txt': 'sample', '.env': 'secret', 'private.txt': 'fixture-secret-123' } })
  useAccess.setState({}, true)
  const offered = mode => toolsForMode(mode).some(t => t.name === 'runFreestyle')
  assert(!offered('Code'))
  useAccess.setState({ freestyle: crypto.randomUUID() })
  assert(offered('Code') && offered('Autopilot') && !offered('Plan') && !offered('Ask'))
  const calls = []
  const agent = createAccessSession(signal, ['fixture-secret-123'], { remoteRequest: async (path, body) => {
    calls.push({ path, body })
    return { code: 0, output: 'good fixture-secret-123' }
  } })
  const command = 'cat test.txt'
  const run = (paths, confirm = allow) => agent.run({ name: 'runFreestyle', input: { paths, command } }, confirm)
  await assert.rejects(run(['.env']))
  await assert.rejects(run(['private.txt']))
  await assert.rejects(run(['test.txt'], deny))
  assert.equal(calls.length, 0)
  const approvals = []
  const result = await run(['test.txt'], async approval => approvals.push(approval))
  assert.deepEqual(approvals.map(a => a.confirm), ['Run in cloud', 'Share result'])
  assert.match(approvals[0].detail, /cat test.txt.*Saved files.*test.txt/s)
  assert.equal(calls[0].path, '/freestyle/run')
  assert.equal(calls[0].body.files.length, 1)
  assert.doesNotMatch(JSON.stringify([calls, approvals, result]), /fixture-secret/)
  await assert.rejects(run([], async () => useAccess.setState({}, true)), /detached/)
  assert.equal(calls.length, 1)
})
