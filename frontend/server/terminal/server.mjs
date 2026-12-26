import { vpsAuth } from '../vps/auth.mjs'
import { priceResponse } from '../prices.mjs'
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { isProviderPath, relayRev9 } from '../rev9.mjs'
import { relayWeb, webRoute } from '../web/relay.mjs'
import { relayClient, readPublicPage } from '../web/node.mjs'
import { makeDockerRuntime } from './runtime.mjs'
import { makeFreestyle } from './freestyle.mjs'
import { makeSSH } from './ssh.mjs'
import { email, weenyIdentity } from './identity.mjs'
import { attachTerminal } from './service.mjs'

const root = fileURLToPath(new URL('../../dist/client/', import.meta.url))
const port = Number(process.env.REV9_TERMINAL_PORT ?? '3019')
const quick = process.env.REV9_CF_MODE === 'quick'
const origin = (quick && process.env.REV9_QUICK_ORIGIN) || process.env.REV9_TERMINAL_ORIGIN || ''
const vps = process.env.REV9_DEPLOYMENT === 'vps' ? vpsAuth(origin, process.env.REV9_OWNER_KEY_HASH) : null
delete process.env.REV9_OWNER_KEY_HASH
const configDir = vps ? process.env.REV9_DATA_DIR : process.env.WEENY_DATA_DIR
const priceKey = process.env.COSTPERTOKEN_API_KEY?.trim() || (configDir && await readFile(resolve(configDir, 'costpertoken-key'), 'utf8').then(s => s.trim(), () => ''))
delete process.env.COSTPERTOKEN_API_KEY
const owner = email(process.env.REV9_OWNER_EMAIL)
const identify = vps?.identify ?? weenyIdentity(owner, process.env.REV9_FREESTYLE_USERS)
const runtimeFor = id => makeDockerRuntime(id, id === 'owner' ? process.env.REV9_TERMINAL_NETWORK : 'none')
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf', '.woff': 'font/woff', '.woff2': 'font/woff2', '.zip': 'application/zip', '.png': 'image/png', '.ico': 'image/x-icon',
}

async function assets(req, res, url, user) {
  if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405).end(); return }
  const file = resolve(root, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname))
  const absoluteRoot = resolve(root) + sep
  if (!file.startsWith(absoluteRoot)) { res.writeHead(404).end(); return }
  const info = await stat(file).catch(() => null)
  if (!info?.isFile()) { res.writeHead(404).end(); return }
  if (file === resolve(root, 'index.html')) {
    const html = (await readFile(file, 'utf8')).replace('<head>', '<head>' + (vps ? '<meta name="rev9-vps" content="1">' : '') + '<meta name="rev9-account" content="' + user.id + '">')
    res.writeHead(200, {
      'Content-Type': types['.html'], 'Cache-Control': 'private, no-store', 'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    }).end(req.method === 'HEAD' ? undefined : html)
    return
  }
  res.writeHead(200, {
    'Content-Type': types[extname(file)] ?? 'application/octet-stream',
    'Content-Length': info.size, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'same-origin', 'X-Frame-Options': 'DENY',
    'Cache-Control': url.pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
  })
  if (req.method === 'HEAD') res.end()
  else await pipeline(createReadStream(file), res)
}

const server = createServer({ requestTimeout: 30_000, headersTimeout: 15_000 }, async (req, res) => {
  try {
    if (!req.url?.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) {
      res.writeHead(400).end()
      return
    }
    const base = (vps || origin.startsWith('https://')) ? origin : 'http://localhost'
    const url = new URL(req.url, base)
    if (url.pathname === '/health') { res.writeHead(200, { 'Cache-Control': 'no-store' }).end('ok'); return }
    if (vps && !await vps.authorize(req, res, url.pathname, terminal.signOut)) return
    const user = identify(req)
    if (!user && url.pathname !== '/internal/web/read') {
      res.writeHead(owner ? 403 : 503, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' })
        .end(owner ? 'Sign in at the private Weeny URL.' : 'Set REV9_OWNER_EMAIL to the original owner’s Weeny sign-in email before sharing Studio.')
      return
    }
    if (url.pathname === '/api/usage/prices' && req.method === 'GET') {
      const rates = await priceResponse(priceKey)
      res.writeHead(rates.status, Object.fromEntries(rates.headers))
      res.end(await rates.text())
      return
    }
    if (await terminal.route(req, res, url.pathname)) return
    if (isProviderPath(url.pathname) || webRoute(url.pathname) || url.pathname === '/internal/web/read') {
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      const internal = url.pathname === '/internal/web/read'
      const request = new Request(internal ? new URL('/api/web/read', url) : url, {
        method: req.method, headers: req.headers, signal: controller.signal,
        ...(req.method === 'POST' ? { body: Readable.toWeb(req), duplex: 'half' } : {}),
      })
      const response = webRoute(url.pathname) || internal
        ? await relayWeb(request, {
          client: !internal && vps && user?.isOwner && !process.env.REV9_WEB_RELAY_TOKEN
            ? 'vps-owner' : relayClient(request, process.env.REV9_WEB_RELAY_TOKEN),
          readPage: readPublicPage,
          internal,
        })
        : await relayRev9(request)
      res.writeHead(response.status, Object.fromEntries(response.headers))
      if (response.body) await pipeline(Readable.fromWeb(response.body), res)
      else res.end()
      return
    }
    await assets(req, res, url, user)
  } catch {
    if (!res.headersSent) res.writeHead(400, { 'Cache-Control': 'no-store' })
    if (!res.destroyed) res.end('Request could not be served.')
  }
})
const ssh = makeSSH(process.env.REV9_SSH_DIR || (configDir && resolve(configDir, 'ssh-servers')))
const options = {
  key: process.env.FREESTYLE_API_KEY?.trim() || (configDir && await readFile(resolve(configDir, 'freestyle-key'), 'utf8').then(s => s.trim(), () => '')),
  snapshotId: process.env.REV9_FREESTYLE_SNAPSHOT,
}
delete process.env.FREESTYLE_API_KEY
const terminal = attachTerminal(server, { origin, localTunnel: !!vps, identify, runtimeFor, ssh, cloudFor: () => makeFreestyle(options) })
server.listen(port, '127.0.0.1', () => console.log('Rev9 Studio listening on port ' + port))
