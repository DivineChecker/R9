import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { copyFile, mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { priceResponse } from './server/prices.mjs'
import { relayRev9, isProviderPath } from './server/rev9.mjs'
import { relayWeb, webRoute } from './server/web/relay.mjs'
import { readPublicPage, relayClient } from './server/web/node.mjs'
import { PYODIDE_VERSION, PYTHON_CORE, PYTHON_LOCK, selectedPythonLock } from './src/sandbox/pythonPackages'

const require = createRequire(import.meta.url)
const pyodide = dirname(require.resolve('pyodide'))
const lock = selectedPythonLock(JSON.parse(readFileSync(resolve(pyodide, PYTHON_LOCK), 'utf8')))
// Keep Python in Vite's output graph, including deployments that publish only
// the entry page and assets directory. The client never fetches a separate lock.
const runtime = new Map<string, Buffer>()
const hashes: Record<string, string> = {}
function addPythonAsset(name: string, path: string, expected?: string) {
  const bytes = readFileSync(path)
  const hash = createHash('sha256').update(bytes).digest('hex')
  if (expected && hash !== expected) throw new Error('Bundled Python wheel failed integrity verification: ' + name)
  hashes[name] = hash
  runtime.set('python-' + hash + '.bin', bytes)
}
for (const name of PYTHON_CORE) addPythonAsset(name, resolve(pyodide, name))
for (const { file_name, sha256 } of Object.values(lock.packages))
  addPythonAsset(file_name, resolve('vendor', 'pyodide', PYODIDE_VERSION, file_name), sha256)

const pythonAssets: Plugin = {
  name: 'local-python-runtime',
  config() {
    return { define: { __REV9_PYTHON__: JSON.stringify({ lock, hashes }) } }
  },
  configureServer(server) {
    server.middlewares.use(server.config.base + 'assets', (request, response, next) => {
      const name = request.url?.split('?')[0].slice(1)
      const bytes = name && runtime.get(name)
      if (!bytes) return next()
      response.setHeader('Content-Type', 'application/octet-stream')
      response.end(bytes)
    })
  },
  generateBundle() {
    for (const [name, source] of runtime)
      this.emitFile({ type: 'asset', fileName: 'assets/' + name, source })
  },
}
const apiRoute: Plugin = {
  name: 'rev9-messages-route',
  configureServer(server) {
    server.middlewares.use(async (incoming, outgoing, next) => {
      if (!incoming.url) return next()
      const path = incoming.url.split('?')[0]
      if (path === '/api/usage/prices' && incoming.method === 'GET') {
        const rates = await priceResponse(process.env.COSTPERTOKEN_API_KEY)
        outgoing.writeHead(rates.status, Object.fromEntries(rates.headers))
        outgoing.end(await rates.text())
        return
      }
      if (!isProviderPath(path) && !webRoute(path)) return next()
      const controller = new AbortController()
      outgoing.once('close', () => controller.abort())
      try {
        const request = new Request(`http://${incoming.headers.host}${incoming.url}`, {
          method: incoming.method,
          headers: incoming.headers as Record<string, string>,
          signal: controller.signal,
          ...(incoming.method === 'POST' ? { body: Readable.toWeb(incoming) as ReadableStream<Uint8Array>, duplex: 'half' } : {}),
        })
        const local = process.env.REV9_WEB_ALLOW_LOCAL === '1' &&
          ['::1', '127.0.0.1', '::ffff:127.0.0.1'].includes(incoming.socket.remoteAddress ?? '')
        const response = webRoute(path)
          ? await relayWeb(request, { client: relayClient(request, process.env.REV9_WEB_RELAY_TOKEN, local), readPage: readPublicPage })
          : await relayRev9(request)
        outgoing.writeHead(response.status, Object.fromEntries(response.headers))
        if (response.body) await pipeline(Readable.fromWeb(response.body as never), outgoing)
        else outgoing.end()
      } catch {
        if (!outgoing.headersSent) outgoing.writeHead(502, { 'Content-Type': 'application/json' })
        if (!outgoing.destroyed) outgoing.end('{"error":{"message":"The workspace API route is unavailable."}}')
      }
    })
  },
}
const hostedBuild: Plugin = {
  name: 'workspace-hosted-build',
  async closeBundle() {
    await mkdir('dist/server', { recursive: true })
    await Promise.all(['index.js', 'prices.mjs', 'rev9.mjs', 'providers.mjs', 'wrangler.json'].map(name => copyFile('server/' + name, 'dist/server/' + name)))
    await mkdir('dist/server/web', { recursive: true })
    await copyFile('server/web/relay.mjs', 'dist/server/web/relay.mjs')
  },
}
export default defineConfig(({ mode }) => ({
  // A shared build must never ship an operator's provider credential.
  define: mode === 'hosted' || mode === 'classic' ? { 'import.meta.env.VITE_ANTHROPIC_API_KEY': '""' } : {},
  envPrefix: ['VITE_', 'REACT_APP_'],
  resolve: { dedupe: ['react', 'react-dom'] },
  server: { host: '0.0.0.0', port: 3000, strictPort: true, allowedHosts: true, hmr: { clientPort: 443, protocol: 'wss' } },
  build: { outDir: mode === 'classic' ? 'dist/client' : 'build', chunkSizeWarningLimit: 4000 },
  plugins: [react(), tailwindcss(), pythonAssets, apiRoute, ...(mode === 'hosted' ? [hostedBuild] : [])],
}))
