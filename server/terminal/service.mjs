import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { WebSocket, WebSocketServer } from 'ws'

export const terminalRoute = '/api/remote-terminal'
const cookie = '__Host-rev9-shell'
const sessionMs = 60 * 60_000
const idleMs = 15 * 60_000
const bufferLimit = 512_000
const loginWindow = 60_000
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

// Accept only browsers signed into this app, at the exact configured origin.
// The Weeny app should also be private. No proxy-supplied identity header alone
// can grant terminal access.
function httpsOrigin(origin) {
  try { return /^https:\/\/[^/?#]+$/.test(origin) && new URL(origin).origin === origin }
  catch { return false }
}

export function attachTerminal(server, { origin, password, runtime, ssh, freestyle, clock = Date.now }) {
  const configured = httpsOrigin(origin) && typeof password === 'string' && password.length >= 24
  const expected = configured ? sha(password) : null
  const sessions = new Map()
  let attempts = []
  let copyInProgress = false
  let command
  let closeActiveShell
  const wss = new WebSocketServer({ noServer: true, maxPayload: 65_536, perMessageDeflate: false })

  function authorized(req) {
    const token = sessionToken(req)
    const expiry = sessions.get(token)
    if (expiry && expiry > clock()) return { token, expiry }
    if (token) sessions.delete(token)
    return null
  }

  async function route(req, res, pathname) {
    if (!pathname.startsWith(terminalRoute + '/')) return false
    if (req.method === 'GET' && pathname === terminalRoute + '/status') {
      const authenticated = configured && !!authorized(req)
      json(res, 200, { enabled: configured, authenticated, ...(authenticated && freestyle && { freestyle: true }) })
      return true
    }
    if (!configured) { json(res, 503, { error: 'Terminal is disabled on this deployment.' }); return true }
    if (req.method !== 'POST' || req.headers.origin !== origin ||
        req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
      json(res, 403, { error: 'This request must come from the terminal’s own HTTPS page.' })
      return true
    }
    try {
      if (pathname === terminalRoute + '/login') {
        attempts = attempts.filter(time => clock() - time < loginWindow)
        if (attempts.length >= 8) { json(res, 429, { error: 'Too many attempts. Wait one minute.' }); return true }
        attempts.push(clock())
        const body = await readJson(req, 4096)
        if (typeof body?.password !== 'string' || !timingSafeEqual(sha(body.password), expected)) {
          json(res, 401, { error: 'The terminal passphrase is incorrect.' })
          return true
        }
        attempts = []
        sessions.clear()
        command?.abort()
        void freestyle?.close()
        closeActiveShell?.(4001, 'Terminal session replaced.')
        const token = randomBytes(32).toString('hex')
        sessions.set(sha(token).toString('hex'), clock() + sessionMs)
        res.setHeader('Set-Cookie', cookieHeader(token, sessionMs / 1000))
        json(res, 200, { authenticated: true, ...(freestyle && { freestyle: true }) })
        return true
      }
      const session = authorized(req)
      if (!session) { json(res, 401, { error: 'Unlock the terminal first.' }); return true }
      if (pathname === terminalRoute + '/logout') {
        sessions.delete(session.token)
        command?.abort()
        void freestyle?.close()
        closeActiveShell?.(4001, 'Terminal locked.')
        res.setHeader('Set-Cookie', cookieHeader('', 0))
        json(res, 200, { authenticated: false })
      } else if (ssh && pathname === terminalRoute + '/ssh/list') {
        try { json(res, 200, { targets: ssh.list() }) }
        catch { json(res, 503, { error: 'Check the SSH target files and permissions on the relay.' }) }
      } else if (freestyle && pathname === terminalRoute + '/freestyle/run') {
        const body = await readJson(req, 2_900_000)
        if (authorized(req)?.token !== session.token) { json(res, 401, { error: 'Session expired.' }); return true }
        if (typeof body?.attachment !== 'string' || !/^[a-f0-9-]{36}$/.test(body.attachment) ||
            !Array.isArray(body.files) || (body.files.length > 0 && !validCopy(body.files))) {
          json(res, 400, { error: 'Invalid sandbox attachment or files.' }); return true
        }
        if (command) { json(res, 409, { error: 'Another command is running.' }); return true }
        const controller = new AbortController()
        command = controller
        const timeout = setTimeout(() => controller.abort(), Math.min(340000, session.expiry - clock()))
        res.once('close', () => controller.abort())
        try {
          const result = await freestyle.run(session.token + ':' + body.attachment, body.command, body.files, controller.signal)
          controller.signal.throwIfAborted()
          json(res, 200, result)
        } catch (error) {
          if (!res.destroyed) json(res, 502, { error: controller.signal.aborted ? 'Sandbox command canceled.' : error.message })
        } finally { clearTimeout(timeout); command = undefined }
      } else if (ssh && pathname === terminalRoute + '/ssh/run') {
        const body = await readJson(req, 32768)
        if (authorized(req)?.token !== session.token) { json(res, 401, { error: 'Session expired.' }); return true }
        if (command) { json(res, 409, { error: 'Another command is already running.' }); return true }
        const controller = new AbortController()
        command = controller
        const timeout = setTimeout(() => controller.abort(), Math.min(300_000, session.expiry - clock()))
        res.once('close', () => controller.abort())
        try {
          const result = await ssh.run(body.id, body.command, controller.signal)
          controller.signal.throwIfAborted()
          json(res, 200, result)
        } catch {
          if (!res.destroyed) json(res, 502, { error: 'SSH unavailable or interrupted. Check the host state before retrying.' })
        } finally { clearTimeout(timeout); command = undefined }
      } else if (pathname === terminalRoute + '/workspace') {
        if (copyInProgress) { json(res, 409, { error: 'A workspace copy is running.' }); return true }
        copyInProgress = true
        try {
          const files = (await readJson(req, 2_800_000))?.files
          if (!sessions.has(session.token) || session.expiry <= clock()) { json(res, 401, { error: 'The session expired.' }); return true }
          if (!validCopy(files)) { json(res, 400, { error: 'Invalid workspace paths or size.' }); return true }
          try { json(res, 201, { directory: await runtime.copy(files) }) }
          catch { json(res, 503, { error: 'Workspace copy failed. Check the Weeny runtime setup.' }) }
        } finally { copyInProgress = false }
      } else json(res, 404, { error: 'Terminal route not found.' })
    } catch { json(res, 400, { error: 'The request was invalid or too large.' }) }
    return true
  }

  function reject(socket, status, reason) {
    socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  }

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    const session = authorized(req)
    const id = ssh && /^\/api\/remote-terminal\/ssh\/([a-f0-9]{64})$/.exec(req.url)?.[1]
    if (!configured || (!id && req.url !== terminalRoute + '/socket') || req.headers.origin !== origin || !session)
      return reject(socket, 403, 'Forbidden')
    if (wss.clients.size) return reject(socket, 409, 'Terminal Already Open')
    wss.handleUpgrade(req, socket, head, ws => start(ws, session, id))
  })

  function start(ws, session, id) {
    let shell
    try { shell = id ? ssh.start(id) : runtime.start() } catch { ws.close(1011, 'Shell could not start.'); return }
    const child = shell.process
    const report = (type, message) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type, message })) }
    let lastInput = clock()
    let alive = true
    let cleaned = false
    closeActiveShell = close
    const watchdog = setInterval(() => {
      if (!sessions.has(session.token) || session.expiry <= clock()) return close(4001, 'Terminal session expired.')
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
      if (closeActiveShell === close) closeActiveShell = undefined
      shell.stop()
    }
    function close(code, reason) {
      cleanup()
      if (ws.readyState === WebSocket.OPEN) ws.close(code, reason)
    }
    ws.on('pong', () => { alive = true })
    ws.on('message', (bytes, isBinary) => {
      const message = !isBinary && parseControl(bytes.toString('utf8'))
      if (!message) return close(1008, 'Invalid terminal input.')
      if (!sessions.has(session.token) || session.expiry <= clock()) return close(4001, 'Terminal session expired.')
      if (message.type === 'input') lastInput = clock()
      if (child.stdin.writableLength > bufferLimit) return close(1008, 'Terminal input was too fast.')
      if (child.stdin.writable) child.stdin.write(JSON.stringify(message) + '\n')
    })
    ws.once('close', cleanup)
    ws.once('error', cleanup)
    child.once('error', () => { report('status', 'The Weeny shell runtime could not start.'); close(1011, 'Shell could not start.') })
    child.once('close', code => {
      report('exit', 'Shell exited with code ' + (code ?? 'unknown') + '.')
      close(1000, 'Shell closed.')
    })
    child.stdin.on('error', () => close(1011, 'Shell input closed.'))
    child.stderr.resume()
    child.stdout.on('data', data => {
      if (ws.readyState !== WebSocket.OPEN) return
      if (ws.bufferedAmount > bufferLimit) return close(1008, 'Terminal output was too fast.')
      ws.send(data, { binary: true })
    })
  }

  server.once('close', () => {
    command?.abort()
    for (const client of wss.clients) client.terminate()
    wss.close()
  })
  return { route }
}
