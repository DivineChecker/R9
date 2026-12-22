import { jobQueue, needsRegistry, presets } from './jobs.mjs'
import { LoginError, makeTemporarySSH } from './temporary-ssh.mjs'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { WebSocket, WebSocketServer } from 'ws'

export const terminalRoute = '/api/remote-terminal'
const cookie = '__Host-rev9-shell'
const sessionMs = 60 * 60_000
const recheckMs = 90_000
const idleMs = 15 * 60_000
const bufferLimit = 512_000
const suspiciousPath = /(^|\/)(?:\.env(?:\..*)?|\.git|node_modules|\.npmrc|\.netrc|\.pypirc|id_(?:rsa|ed25519|ecdsa)|credentials\.json|[^/]+\.(?:key|pem|p12|pfx))(\/|$)/i

export function validCopy(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 300) return false
  const paths = new Set()
  let bytes = 0
  for (const entry of value) {
    const { path, data } = entry ?? {}
    if (typeof path !== 'string' || !path || path.length > 240 || /[\\:\x00-\x1f]/.test(path) ||
        path.split('/').some(part => ['', '.', '..', '__proto__', 'constructor', 'prototype'].includes(part)) ||
        suspiciousPath.test(path) || paths.has(path)) return false
    if (typeof data !== 'string' || data.length > 1_000_000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data) || data.length % 4 !== 0) return false
    const decoded = Buffer.from(data, 'base64')
    if (decoded.toString('base64') !== data) return false
    bytes += decoded.length
    if (bytes > 2_000_000) return false
    paths.add(path)
  }
  return [...paths].every(path => {
    const parts = path.split('/')
    return parts.every((_, i) => i === 0 || !paths.has(parts.slice(0, i).join('/')))
  })
}

export function parseControl(raw) {
  let value
  try { value = JSON.parse(raw) } catch { return null }
  if (value?.type === 'input' && typeof value.data === 'string' && Buffer.byteLength(value.data) <= 8192)
    return { type: 'input', data: value.data }
  if (value?.type === 'resize' && Number.isSafeInteger(value.cols) && Number.isSafeInteger(value.rows) &&
    value.cols >= 20 && value.cols <= 400 && value.rows >= 4 && value.rows <= 200)
    return { type: 'resize', cols: value.cols, rows: value.rows }
  return null
}

const sha = value => createHash('sha256').update(value).digest()
function sessionToken(req) {
  const item = req.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(cookie + '='))
  const value = item?.slice(cookie.length + 1)
  return /^[0-9a-f]{64}$/.test(value ?? '') ? sha(value).toString('hex') : ''
}
const cookieHeader = (token, maxAge) => cookie + '=' + token + '; Path=/' +
  '; Max-Age=' + maxAge + '; Secure; HttpOnly; SameSite=Strict'

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
  res.end(JSON.stringify(value))
}

function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0
    const content = []
    req.on('data', chunk => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('Payload too large.'))
        return
      }
      content.push(chunk)
    })
    req.once('end', () => {
      try { resolve(JSON.parse(Buffer.concat(content).toString('utf8'))) }
      catch { reject(new Error('Invalid JSON.')) }
    })
    req.once('error', reject)
    req.once('aborted', () => reject(new Error('Upload canceled.')))
  })
}

function httpsOrigin(origin) {
  try { return /^https:\/\/[^/?#]+$/.test(origin) && new URL(origin).origin === origin }
  catch { return false }
}

export function attachTerminal(server, { origin, localTunnel = false, identify, runtimeFor, ssh, cloudFor, clock = Date.now }) {
  const configured = (httpsOrigin(origin) || (localTunnel && origin === 'http://localhost:3019')) && typeof identify === 'function'
  const jobs = jobQueue()
  const sessions = new Map()
  const limits = new Map()
  const wss = new WebSocketServer({ noServer: true, maxPayload: 65_536, perMessageDeflate: false })

  function consume(id, name, maximum) {
    const key = id + ':' + name
    const now = clock()
    let row = limits.get(key)
    if (!row || row.until <= now) {
      row = { until: now + 60_000, count: 0 }
      limits.set(key, row)
    }
    return ++row.count <= maximum
  }

  function end(session) {
    if (!session || sessions.get(session.id) !== session) return
    sessions.delete(session.id)
    session.command?.abort()
    session.temporary?.close()
    session.copy?.abort()
    session.closeShell?.(4001, 'Terminal session ended.')
    void session.cloud?.close()
  }
  function live(session) {
    return sessions.get(session.id) === session && session.expiry > clock()
  }
  function authorized(req, user) {
    const session = user && sessions.get(user.id)
    if (!session) return null
    if (!live(session)) { end(session); return null }
    const hash = sessionToken(req)
    return hash && timingSafeEqual(Buffer.from(hash, 'hex'), session.hash) ? session : null
  }
  const sweep = setInterval(() => {
    for (const session of sessions.values()) if (!live(session)) end(session)
    for (const [key, row] of limits) if (row.until <= clock()) limits.delete(key)
  }, 10000)
  sweep.unref()

  async function route(req, res, pathname) {
    if (!pathname.startsWith(terminalRoute + '/')) return false
    const user = configured && identify(req)
    const session = authorized(req, user)
    const reply = (code, data) => { json(res, code, data); return true }
    const fail = (code, error) => reply(code, { error })
    const info = current => ({
      enabled: configured, authenticated: !!current,
      ...(current && { freestyle: !!current.cloud, ssh: !!current.ssh }),
    })
    if (req.method === 'GET' && pathname === terminalRoute + '/status') return reply(200, info(session))
    if (!configured) return fail(503, 'Terminal access is disabled.')
    if (!user) return fail(401, 'Sign in through the private Studio address.')
    if (req.method !== 'POST' || req.headers.origin !== origin ||
        req.headers['x-rev9-account'] !== user.id ||
        req.headers['content-type']?.split(';')[0].trim() !== 'application/json')
      return fail(403, 'Account or origin mismatch. Reload Studio from the private Studio address.')
    const path = pathname.slice(terminalRoute.length)
    if (!consume(user.id, 'requests', 90)) return fail(429, 'Too many terminal requests. Wait a minute.')
    try {
      if (path === '/session') {
        await readJson(req, 256)
        const existing = authorized(req, user)
        if (existing) return reply(200, info(existing))
        if (!consume(user.id, 'sessions', 6)) return fail(429, 'Too many sessions. Wait a minute.')
        end(sessions.get(user.id))
        if (sessions.size >= 32) return fail(503, 'All terminal sessions are in use.')
        const token = randomBytes(32).toString('hex')
        const next = {
          id: user.id, lastVerified: clock(), hash: sha(token), expiry: clock() + sessionMs,
          runtime: runtimeFor(user.id), ssh: user.isOwner ? ssh : undefined,
          temporary: user.isOwner && ssh ? makeTemporarySSH() : undefined,
          cloud: user.cloud ? cloudFor?.() : undefined,
        }
        sessions.set(user.id, next)
        res.setHeader('Set-Cookie', cookieHeader(token, sessionMs / 1000))
        return reply(200, info(next))
      }
      if (!session) return fail(401, 'Reopen the terminal to start a session.')
      if (path === '/jobs/download') {
        const { id } = await readJson(req, 256)
        if (!live(session)) return fail(401, 'Session expired.')
        const file = jobs.artifact(user.id, id)
        if (!file) return fail(404, 'Download expired or unavailable.')
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': file.bytes.length,
          'Content-Disposition': 'attachment; filename="' + file.filename + '"', 'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff' })
        res.end(file.bytes)
        return true
      }
      if (path === '/jobs' || path === '/jobs/start' || path === '/jobs/cancel') {
        const body = await readJson(req, path === '/jobs/start' ? 2_850_000 : 256)
        if (!live(session)) return fail(401, 'Session expired.')
        if (path === '/jobs') return reply(200, { jobs: jobs.list(user.id) })
        if (path === '/jobs/cancel') return reply(200, { canceled: jobs.cancel(user.id, body.id) })
        if (!consume(user.id, 'jobs', 6)) return fail(429, 'Too many jobs. Wait a minute.')
        if (typeof body?.kind !== 'string' || (body.install !== undefined && typeof body.install !== 'boolean') ||
            !validCopy(body.files) || (body.kind !== 'agent' && !Object.hasOwn(presets, body.kind)))
          return fail(400, 'Choose a supported job and valid saved files.')
        if (needsRegistry(body) && !user.isOwner)
          return fail(403, 'Package downloads and Android builds require the private deployment owner.')
        if (body.kind === 'agent' && (typeof body.model !== 'string' || body.model.length > 240 ||
            typeof body.provider !== 'string' || body.provider.length > 50 ||
            body.files.reduce((size, file) => size + file.data.length, 0) > 200000))
          return fail(400, 'Choose a model and up to 150 KB of text for a background task.')
        try { return reply(202, jobs.start(user.id, body)) }
        catch { return fail(409, 'A job is running or the queue is full. Finish or clear old jobs first.') }
      }
      if (path === '/verify') {
        session.lastVerified = clock()
        return reply(200, info(session))
      }
      if (path === '/logout') {
        end(session)
        res.setHeader('Set-Cookie', cookieHeader('', 0))
        return reply(200, { authenticated: false })
      }
      if (['/ssh/probe', '/ssh/connect', '/ssh/disconnect'].includes(path)) {
        if (!user.isOwner || !session.temporary) return fail(403, 'Only the owner can connect SSH systems.')
        const body = await readJson(req, 4096)
        if (!live(session)) return fail(401, 'Session expired.')
        if (path === '/ssh/disconnect') {
          if (typeof body.id !== 'string') return fail(400, 'Missing SSH session.')
          session.temporary.close(body.id)
          return reply(200, { disconnected: true })
        }
        if (session.command) return fail(409, 'Finish the current command first.')
        if (!consume(user.id, path, 5)) return fail(429, 'Too many SSH attempts. Wait a minute.')
        const controller = new AbortController()
        session.command = controller
        const timeout = setTimeout(() => controller.abort(), Math.min(15000, session.expiry - clock()))
        res.once('close', () => controller.abort())
        try {
          const result = path === '/ssh/probe'
            ? await session.temporary.probe(body, controller.signal)
            : await session.temporary.connect(body, controller.signal)
          if (!live(session) || controller.signal.aborted) {
            session.temporary.close()
            return fail(401, 'Session expired.')
          }
          return reply(200, result)
        } catch (error) {
          if (!res.destroyed) return fail(400, error instanceof LoginError ? error.message : 'SSH connection failed.')
        } finally { clearTimeout(timeout); session.command = undefined }
        return true
      }
      if (path === '/ssh/list') {
        try { return reply(200, { targets: session.ssh?.list() ?? [] }) }
        catch { return fail(503, 'Check the SSH target files and permissions on the relay.') }
      }
      const cloud = path === '/freestyle/run'
      if (cloud || path === '/ssh/run') {
        if (!(cloud ? session.cloud : session.ssh)) return fail(403, 'This account does not have access to that target.')
        const body = await readJson(req, cloud ? 2_900_000 : 32768)
        if (!live(session)) return fail(401, 'Session expired.')
        if (cloud && (typeof body?.attachment !== 'string' || !/^[a-f0-9-]{36}$/.test(body.attachment) ||
            !Array.isArray(body.files) || (body.files.length > 0 && !validCopy(body.files))))
          return fail(400, 'Invalid sandbox attachment or files.')
        if (session.command) return fail(409, 'Another command is running.')
        if (!consume(user.id, 'commands', 20)) return fail(429, 'Too many commands. Wait a minute.')
        const controller = new AbortController()
        session.command = controller
        const timeout = setTimeout(() => controller.abort(), Math.min(cloud ? 340000 : 300000, session.expiry - clock()))
        res.once('close', () => controller.abort())
        try {
          const result = cloud
            ? await session.cloud.run(body.attachment, body.command, body.files, controller.signal)
            : typeof body.id === 'string' && body.id.startsWith('temp-')
              ? await session.temporary.run(body.id, body.command, controller.signal)
              : await session.ssh.run(body.id, body.command, controller.signal)
          controller.signal.throwIfAborted()
          return reply(200, result)
        } catch (error) {
          if (!res.destroyed && error instanceof LoginError) return fail(410, error.message)
          if (!res.destroyed) return fail(502, controller.signal.aborted ? 'Command canceled.' :
            cloud ? error.message : 'SSH unavailable or interrupted. Check the host state before retrying.')
        } finally { clearTimeout(timeout); session.command = undefined }
        return true
      }
      if (path === '/workspace') {
        if (session.copy) return fail(409, 'A workspace copy is running.')
        if (!consume(user.id, 'copies', 6)) return fail(429, 'Too many copies. Wait a minute.')
        const controller = new AbortController()
        session.copy = controller
        res.once('close', () => controller.abort())
        try {
          const files = (await readJson(req, 2_800_000))?.files
          if (!live(session)) return fail(401, 'Session expired.')
          if (!validCopy(files)) return fail(400, 'Invalid workspace paths or size.')
          const directory = await session.runtime.copy(files, controller.signal)
          if (!res.destroyed && live(session)) return reply(201, { directory })
          if (!res.destroyed) return fail(401, 'Session expired.')
        } catch {
          if (!res.destroyed) return fail(503, 'Workspace copy failed. Check the Docker runtime setup.')
        } finally { session.copy = undefined }
        return true
      }
      return fail(404, 'Terminal route not found.')
    } catch { return fail(400, 'The request was invalid or too large.') }
  }

  function reject(socket, status, reason) {
    socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  }

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    const session = authorized(req, configured && identify(req))
    const id = session?.ssh && /^\/api\/remote-terminal\/ssh\/([a-f0-9]{64})$/.exec(req.url)?.[1]
    if (!configured || (!id && req.url !== terminalRoute + '/socket') || req.headers.origin !== origin || !session ||
        req.headers['sec-websocket-protocol'] !== 'rev9-' + session.id)
      return reject(socket, 403, 'Forbidden')
    if (!consume(session.id, 'starts', 8)) return reject(socket, 429, 'Too Many Requests')
    if (wss.clients.size >= 4) return reject(socket, 503, 'All Shells Busy')
    if (session.closeShell) return reject(socket, 409, 'Terminal Already Open')
    wss.handleUpgrade(req, socket, head, ws => start(ws, session, id))
  })

  function start(ws, session, id) {
    let shell
    try { shell = id ? session.ssh.start(id) : session.runtime.start() } catch { ws.close(1011, 'Shell could not start.'); return }
    const child = shell.process
    const report = (type, message) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type, message })) }
    let lastInput = clock()
    let alive = true
    let cleaned = false
    session.lastVerified = clock()
    session.closeShell = close
    const watchdog = setInterval(() => {
      if (!live(session) || clock() - session.lastVerified >= recheckMs) return close(4001, 'Terminal session expired.')
      if (clock() - lastInput >= idleMs) return close(4000, 'Terminal idle for 15 minutes.')
      if (!alive) { cleanup(); ws.terminate(); return }
      alive = false
      if (ws.readyState === WebSocket.OPEN) ws.ping()
    }, 20_000)
    watchdog.unref?.()
    function cleanup() {
      if (cleaned) return
      cleaned = true
      clearInterval(watchdog)
      if (session.closeShell === close) session.closeShell = undefined
      shell.stop()
    }
    function close(code, reason) {
      cleanup()
      if (ws.readyState === WebSocket.OPEN) ws.close(code, reason)
    }
    ws.on('pong', () => { alive = true })
    ws.on('message', (bytes, isBinary) => {
      if (cleaned) return
      const message = !isBinary && parseControl(bytes.toString('utf8'))
      if (!message) return close(1008, 'Invalid terminal input.')
      if (!live(session) || clock() - session.lastVerified >= recheckMs) return close(4001, 'Terminal session expired.')
      if (message.type === 'input') lastInput = clock()
      if (child.stdin.writableLength > bufferLimit) return close(1008, 'Terminal input was too fast.')
      if (child.stdin.writable) child.stdin.write(JSON.stringify(message) + '\n')
    })
    ws.once('close', cleanup)
    ws.once('error', cleanup)
    child.once('error', () => { report('status', 'The Linux shell runtime could not start.'); close(1011, 'Shell could not start.') })
    child.once('close', code => {
      report('exit', 'Shell exited with code ' + (code ?? 'unknown') + '.')
      close(1000, 'Shell closed.')
    })
    child.stdin.on('error', () => close(1011, 'Shell input closed.'))
    child.stderr.resume()
    child.stdout.on('data', data => {
      if (cleaned || ws.readyState !== WebSocket.OPEN) return
      if (ws.bufferedAmount > bufferLimit) return close(1008, 'Terminal output was too fast.')
      ws.send(data, { binary: true })
    })
  }

  server.once('close', () => {
    jobs.close()
    clearInterval(sweep)
    for (const session of sessions.values()) end(session)
    for (const client of wss.clients) client.terminate()
    wss.close()
  })
  return { route, signOut(req) { end(authorized(req, identify(req))) } }
}
