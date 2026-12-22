import { weenyIdentity } from '../server/terminal/identity.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { registerHooks } from 'node:module'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { WebSocket } from 'ws'
import { attachTerminal, parseControl, terminalRoute, validCopy } from '../server/terminal/service.mjs'
import { containerOptions } from '../server/terminal/runtime.mjs'

registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith('.') && !/\.\w+$/.test(name) ? name + '.ts' : name, context)
  },
})
const { prepareWorkspaceCopy, weenyOrigin } = await import('../src/terminal/workspace.ts')

const origin = 'https://rev9-test.onweeny.com'
const identify = weenyIdentity('owner@example.org')
const jsonHeaders = { 'X-Weeny-User': 'owner@example.org', 'X-Rev9-Account': 'owner', 'Content-Type': 'application/json', Origin: origin }

test('workspace copies validate paths and omit known credentials', () => {
  const { files, filtered } = prepareWorkspaceCopy({
    'src/main.py': 'p = "secret-for-test-only"',
    '.env': 'PRIVATE',
    'node_modules/fixture': 'DEPS',
    'invalid/../escape': 'INVALID',
  }, ['secret-for-test-only'])
  assert.equal(filtered, 4)
  assert.deepEqual(files.map(file => file.path), ['src/main.py'])
  assert.equal(validCopy(files), true)
  assert.doesNotMatch(Buffer.from(files[0].data, 'base64').toString(), /secret-for-test-only/)
  assert.equal(validCopy([{ path: 'src/x', data: 'bad base64' }]), false)
  for (const path of ['.env.local', '/absolute', '../escape', 'tree/constructor', 'one\\two', 'dir/.git/config']) {
    assert.equal(validCopy([{ path, data: '' }]), false)
  }
  assert.equal(validCopy([{ path: 'one', data: '' }, { path: 'one/nested', data: '' }]), false)
})

test('the launcher only accepts the root of a HTTPS Weeny deployment', () => {
  assert.equal(weenyOrigin(origin + '/'), origin)
  for (const url of ['http://rev9-test.onweeny.com', origin + '/other', origin + ':321', origin + '?a=1', 'https://onweeny.com.example.org', 'https://anyone@rev9-test.onweeny.com']) {
    assert.throws(() => weenyOrigin(url))
  }
})

test('container and control constraints reject unsafe input and use a non-root shell', () => {
  assert.equal(parseControl(JSON.stringify({ type: 'input', data: 'a'.repeat(8193) })), null)
  assert.equal(parseControl(JSON.stringify({ type: 'resize', cols: -1, rows: 15 })), null)
  assert.deepEqual(parseControl('{"type":"input","data":"test"}'), { type: 'input', data: 'test' })
  assert.deepEqual(parseControl('{"type":"resize","cols":99,"rows":33}'), { type: 'resize', cols: 99, rows: 33 })
  const args = containerOptions('test', 'owner')
  for (const expected of ['1000:1000', 'none', 'no-new-privileges', '--read-only', '--cap-drop', '--pids-limit']) assert.ok(args.includes(expected))
  for (const forbidden of ['--privileged', '--publish', '/var/run/docker.sock', '--env-file']) assert.ok(!args.includes(forbidden))
})

test('origin and Weeny identity guard the shell and workspace copy until sign-in', { timeout: 8000 }, async t => {
  let started = 0
  let stopped = 0
  const writes = []
  const copied = []
  const server = createServer((req, res) => void adapter.route(req, res, req.url))
  const adapter = attachTerminal(server, { origin, identify, runtimeFor: () => ({
    start() {
      started++
      const child = new PassThrough()
      Object.assign(child, { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() })
      child.stdin.on('data', chunk => {
        writes.push(JSON.parse(chunk.toString()))
        child.stdout.write('fixture output')
      })
      return { process: child, stop: () => { stopped++ } }
    },
    async copy(files) { copied.push(files); return '/workspace/rev9-import-test' },
  }) })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const host = '127.0.0.1:' + server.address().port
  const sockets = []
  t.after(() => { for (const socket of sockets) socket.terminate(); server.close() })
  const get = path => fetch('http://' + host + terminalRoute + path)
  const post = (path, body, headers = jsonHeaders) => fetch('http://' + host + terminalRoute + path, {
    method: 'POST', headers, body: JSON.stringify(body),
  })
  const shell = headers => {
    const ws = new WebSocket('ws://' + host + terminalRoute + '/socket', 'rev9-owner', { headers })
    sockets.push(ws)
    return ws
  }

  assert.deepEqual(await (await get('/status')).json(), { enabled: true, authenticated: false })
  assert.equal((await post('/session', {}, { ...jsonHeaders, Origin: 'null' })).status, 403)
  assert.equal((await post('/session', {}, { ...jsonHeaders, 'X-Weeny-User': '' })).status, 401)
  assert.equal((await post('/session', {}, { ...jsonHeaders, 'X-Rev9-Account': 'wrong' })).status, 403)
  assert.equal((await post('/workspace', { files: [] })).status, 401)
  await assert.rejects(once(shell({ Origin: origin }), 'open'), /403/)
  assert.equal(started, 0)

  const login = await post('/session', {})
  assert.equal(login.status, 200)
  const setCookie = login.headers.get('set-cookie')
  assert.match(setCookie, /; Secure; HttpOnly; SameSite=Strict/)
  assert.match(setCookie, /^__Host-rev9-shell=.+; Path=\//)
  const headers = { ...jsonHeaders, Cookie: setCookie.split(';')[0] }
  await assert.rejects(once(shell({ ...headers, Origin: 'https://other.invalid' }), 'open'), /403/)
  assert.equal((await post('/jobs', {})).status, 401)
  assert.deepEqual(await (await post('/jobs', {}, headers)).json(), { jobs: [] })
  assert.equal((await post('/jobs/start', { kind: 'node', files: [{ path: '../escape', data: 'YQ==' }] }, headers)).status, 400)
  assert.equal((await post('/jobs/start', { kind: 'shell', files: [{ path: 'a', data: 'YQ==' }] }, headers)).status, 400)
  const ws = shell(headers)
  await once(ws, 'open')
  assert.equal(started, 1)
  const data = once(ws, 'message')
  ws.send('{"type":"input","data":"echo fixture"}')
  assert.equal((await data)[0].toString(), 'fixture output')
  assert.deepEqual(writes, [{ type: 'input', data: 'echo fixture' }])
  await assert.rejects(once(shell(headers), 'open'), /409/)

  const response = await post('/workspace', { files: [{ path: 'fixture.txt', data: 'YQ==' }] }, headers)
  assert.equal(response.status, 201)
  assert.deepEqual(copied[0], [{ path: 'fixture.txt', data: 'YQ==' }])
  const closed = once(ws, 'close')
  assert.equal((await post('/logout', {}, headers)).status, 200)
  await closed
  assert.equal(stopped, 1)
  await assert.rejects(once(shell(headers), 'open'), /403/)
})

test('Linux PTY runs Bash, applies resize, and returns command output', { timeout: 8000 }, async t => {
  if (process.platform !== 'linux') return t.skip('Requires Linux PTY support')
  const helper = fileURLToPath(new URL('../server/terminal/pty.py', import.meta.url))
  const proc = spawn('python3', ['-I', helper, '/bin/bash', '--noprofile', '--norc', '-i'], {
    env: { PATH: process.env.PATH, TERM: 'xterm-256color', HOME: '/tmp', PS1: 'test-prompt> ' },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  t.after(() => proc.kill())
  let output = ''
  const closed = once(proc, 'close')
  await once(proc.stdout, 'data').then(([first]) => { output += first.toString() })
  proc.stdout.on('data', data => { output += data.toString() })
  proc.stdin.write('{"type":"resize","cols":123,"rows":46}\n')
  proc.stdin.write(JSON.stringify({ type: 'input', data: "stty size\nprintf 'PTY-%s\\n' works\nexit\n" }) + '\n')
  assert.equal((await closed)[0], 0)
  assert.match(output, /46 123\r?\n/)
  assert.match(output, /PTY-works\r?\n/)
})

test('Weeny identities require a trusted local peer, a configured owner and exactly one address', () => {
  const request = (address, ip = '127.0.0.1', values = [address]) => ({
    socket: { remoteAddress: ip }, headers: { 'x-weeny-user': address }, headersDistinct: { 'x-weeny-user': values },
  })
  assert.equal(weenyIdentity('')(request('owner@example.org')), null)
  assert.equal(identify(request('owner@example.org', '198.51.100.1')), null)
  assert.equal(identify(request('owner@example.org', undefined, ['a@example.org', 'owner@example.org'])), null)
  for (const name of ['', 'owner', '../a', 'one@example.org,two@example.org', 'owner@example.org\nextra'])
    assert.equal(identify(request(name)), null)
  assert.deepEqual(identify(request('OWNER@example.org')), { id: 'owner', isOwner: true, cloud: true })
  const member = identify(request('member@example.org'))
  assert.equal(member.isOwner, false)
  assert.equal(member.cloud, false)
  assert.equal(weenyIdentity('owner@example.org', 'member@example.org')(request('member@example.org')).cloud, true)
  const args = containerOptions('member', member.id)
  assert(args.includes('--log-driver=none'))
  assert(args.includes('none'))
  assert(args.includes('type=volume,source=rev9-studio-member-' + member.id + ',target=/workspace'))
  assert(!args.includes('type=volume,source=rev9-studio-workspace,target=/workspace'))
  assert.throws(() => containerOptions('member', member.id, 'bridge'))
  assert.throws(() => containerOptions('member', 'unsafe,source=other'))
})

test('simultaneous users have isolated sockets, uploads, sessions, SSH and cloud rights', { timeout: 9000 }, async t => {
  const server = createServer((req, res) => void adapter.route(req, res, req.url))
  let now = 0
  const copied = [], closed = []
  const adapter = attachTerminal(server, {
    origin, identify, clock: () => now,
    runtimeFor: id => ({
      start() {
        const child = Object.assign(new PassThrough(), {
          stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
        })
        child.stdin.on('data', raw => child.stdout.write(id + ':' + JSON.parse(raw).data))
        return { process: child, stop: () => closed.push(id) }
      },
      async copy(files) { copied.push([id, files[0].path]); return '/workspace/fixture' },
    }),
    ssh: { list: () => [{ alias: 'private-host' }] },
    cloudFor: () => ({ close() {} }),
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const host = '127.0.0.1:' + server.address().port + terminalRoute
  const sockets = []
  t.after(() => { for (const socket of sockets) socket.terminate(); server.close() })
  const post = (headers, path, body = {}) => fetch('http://' + host + path, {
    method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(4000),
  })
  async function session(address) {
    const id = identify({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-weeny-user': address },
      headersDistinct: { 'x-weeny-user': [address] } }).id
    const headers = { ...jsonHeaders, 'X-Weeny-User': address, 'X-Rev9-Account': id }
    const response = await post(headers, '/session')
    assert.equal(response.status, 200)
    return { ...headers, Cookie: response.headers.get('set-cookie').split(';')[0] }
  }
  function socket(headers, path = '/socket', account = headers['X-Rev9-Account']) {
    const ws = new WebSocket('ws://' + host + path, 'rev9-' + account, { headers })
    sockets.push(ws)
    return ws
  }
  const owner = await session('owner@example.org')
  const a = socket(owner)
  await once(a, 'open')
  const guest = await session('friend@example.org')
  for (const job of [{ kind: 'install' }, { kind: 'apk' }, { kind: 'build', install: true }]) {
    assert.equal((await post(guest, '/jobs/start', { ...job, files: [{ path: 'package.json', data: 'e30=' }] })).status, 403)
  }
  assert.equal((await post(guest, '/jobs/download', { id: 'missing' })).status, 404)
  const id = guest['X-Rev9-Account']
  assert.notEqual(guest.Cookie, owner.Cookie)
  assert.deepEqual(await (await post(guest, '/ssh/list')).json(), { targets: [] })
  assert.equal((await post(guest, '/ssh/run')).status, 403)
  assert.equal((await post(guest, '/freestyle/run')).status, 403)
  assert.equal((await post({ ...guest, Cookie: owner.Cookie }, '/workspace')).status, 401)
  await assert.rejects(once(socket({ ...guest, Cookie: owner.Cookie }), 'open'), /403/)
  await assert.rejects(once(socket(guest, '/socket', 'owner'), 'open'), /403/)
  await assert.rejects(once(socket(guest, '/ssh/' + 'a'.repeat(64)), 'open'), /403/)
  const b = socket(guest)
  await once(b, 'open')
  async function send(ws, value) {
    const data = once(ws, 'message')
    ws.send(JSON.stringify({ type: 'input', data: value }))
    return (await data)[0].toString()
  }
  assert.deepEqual(await Promise.all([send(a, 'one'), send(b, 'two')]), ['owner:one', id + ':two'])
  const upload = (headers, path) => post(headers, '/workspace', { files: [{ path, data: 'YQ==' }] })
  await Promise.all([upload(owner, 'owner.txt'), upload(guest, 'friend.txt')])
  assert.deepEqual(copied.sort(), [['owner', 'owner.txt'], [id, 'friend.txt']].sort())
  now = 60000
  assert.equal((await post(owner, '/verify')).status, 200)
  assert.equal((await post({ ...owner, 'X-Weeny-User': 'friend@example.org' }, '/verify')).status, 403)
  assert.equal((await post(guest, '/logout')).status, 200)
  assert.deepEqual(closed, [id])
  now = 100000
  assert.equal(await send(a, 'still here'), 'owner:still here')
  assert.equal((await post(guest, '/session')).status, 200)
  assert.equal((await post(guest, '/workspace')).status, 401)
  now = 151000
  const ended = once(a, 'close')
  a.send(JSON.stringify({ type: 'input', data: 'expired' }))
  assert.equal((await ended)[0], 4001)
  assert.equal((await post(owner, '/logout')).status, 200)
})
