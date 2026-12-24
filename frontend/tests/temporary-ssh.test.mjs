import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { once } from 'node:events'
import test from 'node:test'
import ssh2 from 'ssh2'
import { makeTemporarySSH } from '../server/terminal/temporary-ssh.mjs'

const target = { host: 'example.org', port: 22, user: 'deploy' }
const signal = new AbortController().signal
const key = () => generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' })
function fixture(hostKey = key()) {
  const attempts = []
  const server = new ssh2.Server({ hostKeys: [hostKey] }, client => {
    client.on('error', () => {})
    client.on('authentication', ctx => {
      attempts.push(ctx.method)
      if (ctx.method === 'password' && ctx.username === 'deploy' && ctx.password === 'fixture') ctx.accept()
      else ctx.reject(['password'])
    })
    client.on('ready', () => client.on('session', accept => {
      accept().on('exec', (accept, reject, { command }) => {
        const stream = accept()
        stream.on('error', () => {})
        if (command === 'wait') return
        stream.write('hello')
        stream.exit(command === 'check' ? 0 : 1)
        stream.end()
      })
    }))
  })
  return { server, attempts }
}
async function listen(server, port = 0) {
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  return { ...target, port: server.address().port }
}

test('password is sent only after the pinned handshake, once for multiple commands', async t => {
  const { server, attempts } = fixture()
  const dest = await listen(server)
  let lookups = 0
  const session = makeTemporarySSH(async () => { lookups++; return '127.0.0.1' })
  t.after(() => { session.close(); server.close() })
  const probe = await session.probe(dest, signal)
  assert.match(probe.fingerprint, /^SHA256:/)
  assert.deepEqual(attempts, [])
  const data = { challenge: probe.challenge, password: 'fixture' }
  const result = await session.connect(data, signal)
  assert.equal(data.password, undefined)
  assert.equal(lookups, 1)
  assert.equal(JSON.stringify(result).includes('fixture'), false)
  await assert.rejects(session.connect({ challenge: probe.challenge, password: 'fixture' }, signal), /expired/)
  await assert.rejects(session.run('another', 'check', signal), /ended/)
  assert.deepEqual(await session.run(result.id, 'check', signal), { code: 0, output: 'hello' })
  assert.equal((await session.run(result.id, 'fail', signal)).code, 1)
  assert.deepEqual(attempts, ['password'])
  const controller = new AbortController()
  const running = session.run(result.id, 'wait', controller.signal)
  controller.abort()
  await assert.rejects(running)
  await assert.rejects(session.run(result.id, 'check', signal), /ended/)
})

test('key rotation between probe and sign-in prevents authentication', async t => {
  const first = fixture(), second = fixture()
  const session = makeTemporarySSH(async () => '127.0.0.1')
  t.after(() => { session.close(); first.server.close(); second.server.close() })
  const dest = await listen(first.server)
  const { challenge } = await session.probe(dest, signal)
  await new Promise(resolve => first.server.close(resolve))
  await listen(second.server, dest.port)
  await assert.rejects(session.connect({ challenge, password: 'fixture' }, signal), /key changed/)
  assert.deepEqual(second.attempts, [])
})

test('rejects internal addresses, invalid ports and root, even on owner requests', async () => {
  const session = makeTemporarySSH()
  for (const patch of [{ host: '127.0.0.1' }, { host: '::1' }, { host: '169.254.169.254' }, { host: '10.0.0.1' },
    { host: 'user@host' }, { port: 65536 }, { user: 'root' }])
    await assert.rejects(session.probe({ ...target, ...patch }, signal), /public/)
})

test('expired and cross-session challenges fail without authenticating, wrong password is consumed', async t => {
  const { server, attempts } = fixture()
  const dest = await listen(server)
  let time = 0
  const session = makeTemporarySSH(async () => '127.0.0.1', () => time)
  t.after(() => { session.close(); server.close() })
  const { challenge } = await session.probe(dest, signal)
  await assert.rejects(makeTemporarySSH().connect({ challenge, password: 'fixture' }, signal), /expired/)
  time += 120000
  await assert.rejects(session.connect({ challenge, password: 'fixture' }, signal), /expired/)
  assert.deepEqual(attempts, [])
  const fresh = await session.probe(dest, signal)
  await assert.rejects(session.connect({ challenge: fresh.challenge, password: 'incorrect' }, signal), /sign-in failed/)
  await assert.rejects(session.connect({ challenge: fresh.challenge, password: 'fixture' }, signal), /expired/)
  assert.deepEqual(attempts, ['password'])
})
