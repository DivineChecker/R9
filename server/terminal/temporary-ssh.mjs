import { createHash, randomBytes } from 'node:crypto'
import { isIP } from 'node:net'
import ssh2 from 'ssh2'
import { pinnedAddress } from '../web/node.mjs'

const token = () => randomBytes(32).toString('hex')
const fingerprint = key => 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '')
export class LoginError extends Error {}

function targetOf({ host, user, port }) {
  if (typeof host !== 'string' || !host || host.length > 253 || host.includes('%') ||
      (!isIP(host) && host.split('.').some(part => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part))) ||
      !Number.isInteger(port) || port < 1 || port > 65535 ||
      typeof user !== 'string' || !/^[a-z_][a-z0-9_.-]{0,62}$/i.test(user) || /^root$/i.test(user))
    throw new LoginError('Enter a public hostname or IP, port and non-root username.')
  return { host, user, port }
}

// The probe always rejects the key before authentication. Only the second
// handshake, pinned to both that IP and that key, can send a password.
function handshake(target, auth, signal) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const client = new ssh2.Client()
    let seen, sent = false, finished = false
    function finish(result, error) {
      if (finished) return
      finished = true
      signal.removeEventListener('abort', fail)
      auth?.password.fill(0)
      if (result !== client) client.destroy()
      if (result) resolve(result)
      else reject(new LoginError(error))
    }
    function fail() {
      finish(null, seen && auth && seen !== target.fingerprint ? 'Server key changed. Stop and verify it independently.' :
        sent ? 'SSH sign-in failed. Check the account and password authentication settings.' : 'Could not verify the SSH server. Check the host and port.')
    }
    signal.addEventListener('abort', fail, { once: true })
    client.on('error', fail).once('close', fail)
    client.once('ready', () => sent ? finish(client) : fail())
    try {
      client.connect({
        host: target.address, port: target.port, username: target.user, readyTimeout: 12000,
        hostVerifier(key) {
          seen = fingerprint(key)
          if (auth) return seen === target.fingerprint
          const algorithm = ssh2.utils.parseKey(key).type
          if (algorithm) finish({ fingerprint: seen, algorithm })
          return false
        },
        authHandler() {
          if (!auth || sent || finished || seen !== target.fingerprint) return false
          sent = true
          return auth
        },
      })
    } catch { fail() }
  })
}

export function makeTemporarySSH(resolve = pinnedAddress, clock = Date.now) {
  let pending, current, idle
  function close(id) {
    if (id !== undefined && (!current || current.id !== id)) return
    if (id === undefined) pending = undefined
    clearTimeout(idle)
    const old = current
    current = undefined
    old?.client.destroy()
  }
  function arm(id) {
    clearTimeout(idle)
    idle = setTimeout(() => close(id), 600000)
    idle.unref()
  }
  return {
    close,
    async probe(body, signal) {
      pending = undefined
      const target = targetOf(body)
      try { target.address = await resolve({ hostname: target.host }, signal) }
      catch { throw new LoginError('Use a reachable, public SSH address.') }
      const key = await handshake(target, null, signal)
      signal.throwIfAborted()
      const challenge = token()
      pending = { ...target, ...key, challenge, expires: clock() + 120000 }
      return { ...key, challenge }
    },
    async connect(body, signal) {
      const target = pending
      const password = body.password
      delete body.password
      if (!target || target.challenge !== body.challenge || target.expires <= clock())
        throw new LoginError('Check the server fingerprint again. The previous check has expired.')
      pending = undefined
      if (typeof password !== 'string' || !password || Buffer.byteLength(password) > 1024 || /[\0\r\n]/.test(password))
        throw new LoginError('Enter a valid password.')
      const auth = { type: 'password', username: target.user, password: Buffer.from(password) }
      const client = await handshake(target, auth, signal)
      if (signal.aborted) { client.destroy(); signal.throwIfAborted() }
      close()
      const id = 'temp-' + token()
      current = { id, client }
      client.once('close', () => close(id))
      client.once('error', () => close(id))
      arm(id)
      return { id, temporary: true, alias: 'Temporary VPS', host: target.host, user: target.user, port: target.port, publicKey: '' }
    },
    async run(id, command, signal) {
      signal.throwIfAborted()
      if (!current || current.id !== id) throw new LoginError('SSH session ended. Reconnect and check the server state.')
      if (typeof command !== 'string' || !command.trim() || Buffer.byteLength(command) > 16384 ||
          /[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(command)) throw Error('Invalid command.')
      const { client } = current
      clearTimeout(idle)
      function fail() { close(id) }
      signal.addEventListener('abort', fail, { once: true })
      let interrupted
      try {
        return await new Promise((resolve, reject) => {
          let bytes = 0
          const chunks = []
          function collect(data) {
            if (bytes < 65536) chunks.push(data.subarray(0, 65536 - bytes))
            bytes += data.length
          }
          interrupted = () => reject(Error('SSH interrupted.'))
          client.once('close', interrupted)
          client.exec(command, (error, channel) => {
            if (error) return fail()
            channel.on('error', fail).on('data', collect)
            channel.stderr.on('data', collect)
            channel.once('close', code => {
              if (!Number.isInteger(code)) return fail()
              resolve({ code, output: Buffer.concat(chunks).toString('utf8') + (bytes > 65536 ? '\n[Output truncated]' : '') })
            })
            channel.end()
          })
        })
      } finally {
        signal.removeEventListener('abort', fail)
        client.off('close', interrupted)
        if (current?.id === id) arm(id)
      }
    },
  }
}
