import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer, request } from 'node:http'
import { vpsAuth } from '../server/vps/auth.mjs'
import { attachTerminal, terminalRoute } from '../server/terminal/service.mjs'

const key = randomBytes(32).toString('hex')
const hash = createHash('sha256').update(key).digest('hex')

test('standalone installer exports package.json at the archive root when invoked inside frontend', t => {
  const dir = mkdtempSync(join(tmpdir(), 'rev9-release-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const archive = resolve('server/vps/archive-frontend.sh')
  const result = spawnSync('bash', ['-o', 'pipefail', '-c', 'bash "$1" HEAD | tar -xf - -C "$2"', 'archive-test', archive, dir], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name, 'rev9-studio')
  assert.ok(existsSync(join(dir, 'src/main.tsx')))
  assert.ok(existsSync(join(dir, 'server/terminal/server.mjs')))
  assert.equal(existsSync(join(dir, 'frontend/package.json')), false)
})

test('VPS requires a configured key and accepts HTTP only for the dedicated localhost tunnel', () => {
  assert.throws(() => vpsAuth('https://studio.example.org', ''))
  for (const origin of ['http://studio.example.org','http://localhost:3018','https://studio.example.org/path'])
    assert.throws(() => vpsAuth(origin, hash))
})

test('direct HTTPS accepts only public IPv4 values before building proxy configuration', () => {
  const check = value => spawnSync('bash', ['server/vps/ip-https.sh', 'address', value], { encoding: 'utf8' })
  assert.equal(check('8.8.8.8').stdout.trim(), '8.8.8.8')
  for (const value of ['0.0.0.0', '127.0.0.1', '10.0.0.42', '169.254.169.254', '224.0.0.1', '8.8.8.8:443', '8.8.8.8/foo', '8.8.8.8\nlisten 80']) {
    const result = check(value)
    assert.notEqual(result.status, 0)
    assert.equal(result.stdout, '')
  }
})

for (const origin of ['https://studio.example.org', 'http://localhost:3019', 'https://192.0.2.15', 'https://rev9-test.trycloudflare.com']) {
  test('VPS owner login gates Studio and terminal at ' + origin, async t => {
    let now = 1
    const auth = vpsAuth(origin, hash, () => now)
    const server = createServer(async (req, res) => {
      if (!await auth.authorize(req, res, req.url, terminal.signOut)) return
      if (!await terminal.route(req, res, req.url)) res.end(auth.identify(req).id)
    })
    const terminal = attachTerminal(server, { origin, localTunnel: true, identify: auth.identify, runtimeFor: () => ({}) })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => server.close())
    const host = new URL(origin).host
    function send(path, body, headers = {}) {
      return new Promise((resolve, reject) => {
        const req = request({ hostname: '127.0.0.1', port: server.address().port, path, method: body === undefined ? 'GET' : 'POST',
          headers: { host, origin, 'content-type': 'application/x-www-form-urlencoded', ...headers } }, res => {
          let data = ''
          res.on('data', chunk => { data += chunk })
          res.on('end', () => resolve({ status: res.statusCode, data, cookie: res.headers['set-cookie']?.[0] }))
        })
        req.on('error', reject)
        req.end(body)
      })
    }
    const login = () => send('/auth/login', 'key=' + key)
    assert.match((await send('/')).data, /Sign in/)
    assert.equal((await send(terminalRoute + '/status', undefined, { 'x-weeny-user': 'owner@example.com' })).status, 401)
    assert.equal((await send('/auth/login', 'key=bad')).status, 401)
    assert.equal((await send('/auth/login', 'key=' + key, { origin: 'https://other.example.org' })).status, 403)
    const result = await login()
    assert.equal(result.status, 303)
    assert.match(result.cookie, /HttpOnly; Secure; SameSite=Strict/)
    assert.ok(!result.cookie.includes(key))
    const cookie = result.cookie.split(';')[0]
    assert.equal((await send('/', undefined, { cookie })).data, 'owner')
    assert.equal((await send('/', undefined, { cookie, host: 'other.example.org' })).status, 403)
    const headers = { cookie, 'x-rev9-account': 'owner', 'content-type': 'application/json' }
    const session = await send(terminalRoute + '/session', '{}', headers)
    assert.equal(session.status, 200)
    assert.equal(JSON.parse(session.data).authenticated, true)
    headers.cookie += '; ' + session.cookie.split(';')[0]
    assert.equal((await send(terminalRoute + '/jobs', '{}', headers)).status, 200)
    assert.equal((await send('/auth/logout', '', { cookie: headers.cookie })).status, 303)
    assert.equal((await send(terminalRoute + '/jobs', '{}', headers)).status, 401)
    const again = await login()
    const freshCookie = again.cookie.split(';')[0] + '; ' + session.cookie.split(';')[0]
    assert.equal((await send(terminalRoute + '/jobs', '{}', { ...headers, cookie: freshCookie })).status, 401)
    now += 12 * 3600 * 1000
    assert.equal((await send('/internal/web/read', '{}', { cookie: again.cookie.split(';')[0] })).status, 401)
  })
}
