import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

const cookie = '__Host-rev9-owner'
const lifetime = 12 * 60 * 60
const digest = text => createHash('sha256').update(text).digest()
const headers = {
  'Cache-Control': 'no-store', 'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  'Referrer-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff',
}
const page = invalid => `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in · Rev9 Studio</title>
<style>body{margin:0;min-height:100dvh;display:grid;place-items:center;background:#242423;color:#faf8f5;font:16px system-ui}
form{width:min(22rem,80vw)}h1{font-size:1.6rem}p{color:#f9ab85}
input,button{box-sizing:border-box;display:block;width:100%;padding:14px;margin:10px 0 20px;border-radius:10px;font:inherit}
input{background:#1d1d1c;color:inherit;border:1px solid #575754}button{background:#ed976e;border:none;color:#211e1b;font-weight:600;cursor:pointer}</style>
<form method="post" action="/auth/login"><h1>Rev9 Studio</h1>
${invalid ? '<p role="alert">Incorrect owner key. Try again.</p>' : ''}
<label>Owner key<input type="password" name="key" required autocomplete="current-password" autofocus maxlength="64"></label>
<button>Sign in</button></form></html>`

export function vpsAuth(origin, hash, now = Date.now) {
  const url = new URL(origin)
  if (url.origin !== origin || !(url.protocol === 'https:' || origin === 'http://localhost:3019'))
    throw Error('Set an HTTPS origin or use the local SSH tunnel.')
  if (!/^[a-f0-9]{64}$/.test(hash ?? '')) throw Error('Missing VPS owner key hash.')
  const expected = Buffer.from(hash, 'hex')
  const sessions = new Map()
  let attempts = 0, reset = 0
  function session(req) {
    if (req.headers.host !== url.host) return
    const token = req.headers.cookie?.split(';').map(c => c.trim()).find(c => c.startsWith(cookie + '='))?.slice(cookie.length + 1)
    if (token && sessions.get(token) > now()) return token
  }
  function identify(req) {
    return session(req) ? { id: 'owner', isOwner: true, cloud: true } : null
  }
  function redirect(res, token) {
    res.writeHead(303, { ...headers, Location: '/', 'Set-Cookie':
      cookie + '=' + token + '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=' + (token ? lifetime : 0) }).end()
  }
  async function authorize(req, res, path, signOut) {
    if (req.headers.host !== url.host) { res.writeHead(403, headers).end(); return false }
    if (path !== '/auth/login' && path !== '/auth/logout') {
      if (session(req)) return true
      if (path === '/' && req.method === 'GET') res.writeHead(200, headers).end(page(false))
      else res.writeHead(401, headers).end()
      return false
    }
    if (req.method !== 'POST' || req.headers.origin !== origin ||
        req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') {
      res.writeHead(403, headers).end()
      return false
    }
    if (path === '/auth/logout') {
      const token = session(req)
      if (token) signOut(req)
      sessions.delete(token)
      redirect(res, '')
      return false
    }
    if (now() >= reset) { attempts = 0; reset = now() + 60_000 }
    if (++attempts > 20) { res.writeHead(429, headers).end('Try again in one minute.'); return false }
    let body = ''
    for await (const chunk of req) {
      body += chunk.toString()
      if (body.length > 512) { res.writeHead(413, headers).end(); return false }
    }
    const key = new URLSearchParams(body).get('key') ?? ''
    if (!timingSafeEqual(expected, digest(key))) { res.writeHead(401, headers).end(page(true)); return false }
    const token = randomBytes(32).toString('hex')
    sessions.delete(session(req))
    for (const [id, expiry] of sessions) if (expiry <= now()) sessions.delete(id)
    if (sessions.size >= 8) sessions.delete(sessions.keys().next().value)
    sessions.set(token, now() + lifetime * 1000)
    redirect(res, token)
    return false
  }
  return { identify, authorize }
}
