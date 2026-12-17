import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { attachTerminal, terminalRoute } from '../server/terminal/service.mjs'

registerHooks({ resolve(name, context, next) {
  return next(name.startsWith('.') && !/\.\w+$/.test(name) ? name + '.ts' : name, context)
} })
globalThis.document = { querySelector: () => ({ content: 'owner' }) }
await import('../src/store/storage.ts')
delete globalThis.document
const { createAccessSession, useAccess, needsSSH } = await import('../src/access/session.ts')
const { toolsForMode } = await import('../src/agent/tools.ts')
const signal = new AbortController().signal

test('only editing modes can open the dialog and only for action prompts', () => {
  assert.ok(needsSSH('Install opencode on my VPS'))
  assert.ok(needsSSH('Can you set up my other VPS?'))
  assert.equal(needsSSH('How do I install opencode on a VPS?'), false)
  assert.equal(needsSSH('Install opencode in the workspace'), false)
  for (const mode of ['Ask', 'Plan', 'Code', 'Autopilot']) {
    const offered = toolsForMode(mode).find(tool => tool.name === 'requestSSH')
    assert.equal(!!offered, ['Code', 'Autopilot'].includes(mode))
    if (offered) assert.deepEqual(offered.input_schema.properties, {})
  }
})

test('dialog sign-in, command and result sharing are separate approval steps', async () => {
  const prompts = []
  const attached = { id: 'test', alias: 'Temporary VPS', host: 'host.example.org', user: 'deploy', port: 22 }
  const session = createAccessSession(signal, [], { sshRequest: async (path, body) => {
    assert.equal(path, 'run')
    assert.deepEqual(body, { id: 'test', command: 'uname' })
    return { code: 0, output: 'Linux' }
  } })
  async function confirm(req) {
    prompts.push(req.title)
    if (req.kind === 'ssh') useAccess.setState({ ssh: attached })
  }
  const reply = await session.run({ name: 'requestSSH', input: { host: 'ignored' } }, confirm)
  assert.doesNotMatch(reply.text, /deploy|host.example.org|ignored/)
  const result = await session.run({ name: 'runSSH', input: { command: 'uname' } }, confirm)
  assert.match(result.text, /Linux/)
  assert.deepEqual(prompts, ['Connect SSH server', 'Run remote command?', 'Share this result with the model?'])
  useAccess.setState({}, true)
})

test('denial cannot loop or allow a direct runSSH command', async () => {
  const session = createAccessSession(signal, [])
  let count = 0
  const deny = async () => { count++; throw Error('Denied') }
  await assert.rejects(session.run({ name: 'runSSH', input: { command: 'uname' } }, deny), /Denied/)
  await assert.rejects(session.run({ name: 'requestSSH', input: {} }, deny), /disconnected/)
  assert.equal(count, 1)
})

test('relay rejects guests, invalid origins, missing sessions and excessive probes', async t => {
  const origin = 'https://studio.example'
  const server = createServer((req, res) => api.route(req, res, req.url))
  const api = attachTerminal(server, { origin, runtimeFor: () => ({}), ssh: {},
    identify: req => ({ id: req.headers.user, isOwner: req.headers.user === 'owner' }) })
  server.listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  for (const user of ['guest', 'owner']) {
    const headers = { user, Origin: origin, 'X-Rev9-Account': user, 'Content-Type': 'application/json' }
    const post = (path, more = {}) => fetch('http://127.0.0.1:' + server.address().port + terminalRoute + path, {
      method: 'POST', headers: { ...headers, ...more }, body: '{}',
    })
    assert.equal((await post('/ssh/probe')).status, 401)
    headers.Cookie = (await post('/session')).headers.get('set-cookie').split(';')[0]
    for (const path of ['/ssh/probe', '/ssh/connect', '/ssh/disconnect']) {
      assert.equal((await post(path, { Origin: 'null' })).status, 403)
      if (user === 'guest') assert.equal((await post(path)).status, 403)
    }
    if (user === 'owner') {
      for (let i = 0; i < 5; i++) assert.equal((await post('/ssh/probe')).status, 400)
      assert.equal((await post('/ssh/probe')).status, 429)
    }
  }
})
