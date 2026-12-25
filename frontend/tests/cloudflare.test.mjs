import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { relayRev9 } from '../server/rev9.mjs'

const exec = (args, input = '') => spawnSync('bash', ['server/vps/cloudflare.sh', ...args], { input, encoding: 'utf8' })

test('Quick Tunnel URL discovery accepts only the assigned HTTPS hostname', () => {
  const result = exec(['parse'], [
    'Requesting new quick Tunnel on trycloudflare.com...',
    'https://demo.trycloudflare.com.example.org',
    'https://demo.trycloudflare.com:9000',
    'https://demo.trycloudflare.com/path',
    'http://demo.trycloudflare.com',
    '2026-01-01 INF |  https://rev9-test-host.trycloudflare.com  |',
    'https://other.trycloudflare.com',
    '',
  ].join('\n'))
  assert.equal(result.status, 0)
  assert.equal(result.stdout.trim(), 'https://rev9-test-host.trycloudflare.com')
  assert.notEqual(exec(['parse'], 'https://demo.trycloudflare.com.evil.org\n').status, 0)
})

test('Cloudflare named tunnels require a hostname and refuse paths, credentials, IPs and mixed deployment modes', () => {
  assert.equal(exec(['hostname', 'studio.example.com']).stdout.trim(), 'https://studio.example.com')
  assert.equal(exec(['hostname', 'https://studio.example.com']).stdout.trim(), 'https://studio.example.com')
  for (const value of ['bad.example.com/path', 'localhost', 'http://demo.example.com', 'owner@studio.example.com',
    'a.trycloudflare.com', 'demo..org', '127.0.0.1', 'test.example.com\nREV9_OWNER_KEY_HASH=x']) {
    assert.notEqual(exec(['hostname', value]).status, 0)
  }
  const conflict = spawnSync('bash', ['server/vps/deploy.sh', '--cf', '--ip'], { encoding: 'utf8' })
  assert.match(conflict.stderr, /Select one deployment mode/)
})

test('only a Quick Tunnel changes relayed streams to complete JSON responses', async () => {
  for (const [host, streaming] of [['studio.example.com',true], ['studio.trycloudflare.com',false], ['studio.trycloudflare.com.example.org',true]]) {
    const input = { model: 'sample', stream: true, stream_options: { include_usage: true }, tools: [{type:'function'}] }
    const req = new Request('https://' + host + '/api/openai/chat/completions', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': 'fixture', origin: 'https://' + host },
      body: JSON.stringify(input),
    })
    let sent
    const response = await relayRev9(req, async (_, init) => {
      sent = JSON.parse(new TextDecoder().decode(init.body))
      return Response.json({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] })
    })
    assert.equal(response.status, 200)
    assert.equal(sent.stream, streaming)
    assert.equal('stream_options' in sent, streaming)
    assert.deepEqual(sent.tools, input.tools)
    assert.equal((await response.json()).choices[0].message.content, 'OK')
  }
})

test('hosted Quick Tunnel explicitly disables SSE behind the loopback relay', async () => {
  const request = new Request('http://127.0.0.1:3001/api/openai/chat/completions', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': 'fixture', origin: 'http://127.0.0.1:3001' },
    body: JSON.stringify({ model: 'sample', stream: true, stream_options: { include_usage: true } }),
  })
  const response = await relayRev9(request, async (_, init) => {
    assert.deepEqual(JSON.parse(new TextDecoder().decode(init.body)), { model: 'sample', stream: false })
    return Response.json({ choices: [{ message: { content: 'OK' } }] })
  }, { quickTunnel: true })
  assert.equal(response.status, 200)
})
