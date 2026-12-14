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
const password = 'placeholder-test-owner-passphrase'
const jsonHeaders = { 'Content-Type': 'application/json', Origin: origin }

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
  const args = containerOptions('test')
  for (const expected of ['1000:1000', 'none', 'no-new-privileges', '--read-only', '--cap-drop', '--pids-limit']) assert.ok(args.includes(expected))
  for (const forbidden of ['--privileged', '--publish', '/var/run/docker.sock', '--env-file']) assert.ok(!args.includes(forbidden))
})

test('origin and passphrase guard the shell and workspace copy until sign-in', { timeout: 8000 }, async t => {
  let started = 0
  let stopped = 0
  const writes = []
  const copied = []
  const server = createServer((req, res) => void adapter.route(req, res, req.url))
  const adapter = attachTerminal(server, { origin, password, runtime: {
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
  } })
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
    const ws = new WebSocket('ws://' + host + terminalRoute + '/socket', { headers })
    sockets.push(ws)
    return ws
  }

  assert.deepEqual(await (await get('/status')).json(), { enabled: true, authenticated: false })
  assert.equal((await post('/login', { password }, { ...jsonHeaders, Origin: 'null' })).status, 403)
  assert.equal((await post('/login', { password: 'bad' })).status, 401)
  assert.equal((await post('/workspace', { files: [] })).status, 401)
  await assert.rejects(once(shell({ Origin: origin }), 'open'), /403/)
  assert.equal(started, 0)

  const login = await post('/login', { password })
  assert.equal(login.status, 200)
  const setCookie = login.headers.get('set-cookie')
  assert.match(setCookie, /; Secure; HttpOnly; SameSite=Strict/)
  assert.match(setCookie, /^__Host-rev9-shell=.+; Path=\//)
  const headers = { ...jsonHeaders, Cookie: setCookie.split(';')[0] }
  await assert.rejects(once(shell({ ...headers, Origin: 'https://other.invalid' }), 'open'), /403/)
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
