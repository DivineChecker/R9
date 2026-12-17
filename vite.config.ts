import { createHash } from 'node:crypto'
import { createReadStream, readFileSync } from 'node:fs'
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { relayRev9, isProviderPath } from './server/rev9.mjs'
import { relayWeb, webRoute } from './server/web/relay.mjs'
import { readPublicPage, relayClient } from './server/web/node.mjs'
import { PYODIDE_VERSION, PYTHON_CORE, PYTHON_LOCK, selectedPythonLock } from './src/sandbox/pythonPackages'

const require = createRequire(import.meta.url)
const pyodide = dirname(require.resolve('pyodide'))
const lock = selectedPythonLock(JSON.parse(readFileSync(resolve(pyodide, PYTHON_LOCK), 'utf8')))
const runtime = new Map<string, string>(PYTHON_CORE.map(name => [name, resolve(pyodide, name)]))
const lockJSON = JSON.stringify(lock)
for (const wheel of Object.values(lock.packages)) {
  const path = resolve('vendor', 'pyodide', PYODIDE_VERSION, wheel.file_name)
  const actual = createHash('sha256').update(readFileSync(path)).digest('hex')
  if (actual !== wheel.sha256) throw new Error('Bundled Python wheel failed integrity verification: ' + wheel.file_name)
  runtime.set(wheel.file_name, path)
}
const pythonAssets: Plugin = {
  name: 'local-python-runtime',
  configureServer(server) {
    server.middlewares.use('/runtime', (request, response, next) => {
      const name = request.url?.split('?')[0].slice(1)
      if (name === PYTHON_LOCK) {
        response.setHeader('Content-Type', 'application/json')
        response.end(lockJSON)
        return
      }
      const file = name && runtime.get(name)
      if (!file) return next()
      if (name.endsWith('.wasm')) response.setHeader('Content-Type', 'application/wasm')
      createReadStream(file).on('error', next).pipe(response)
    })
  },
  async closeBundle() {
    const target = 'dist/client/runtime'
    await mkdir(target, { recursive: true })
    await Promise.all([
      writeFile(resolve(target, PYTHON_LOCK), lockJSON),
      ...[...runtime].map(([name, source]) => copyFile(source, resolve(target, name))),
    ])
  },
}
const apiRoute: Plugin = {
  name: 'rev9-messages-route',
  configureServer(server) {
    server.middlewares.use(async (incoming, outgoing, next) => {
      if (!incoming.url) return next()
      const path = incoming.url.split('?')[0]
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
    await Promise.all(['index.js', 'rev9.mjs', 'providers.mjs', 'wrangler.json'].map(name => copyFile('server/' + name, 'dist/server/' + name)))
    await mkdir('dist/server/web', { recursive: true })
    await copyFile('server/web/relay.mjs', 'dist/server/web/relay.mjs')
  },
}
export default defineConfig(({ mode }) => ({
  // A shared build must never ship an operator's provider credential.
  define: mode === 'hosted' ? { 'import.meta.env.VITE_ANTHROPIC_API_KEY': '""' } : {},
  build: { outDir: 'dist/client' },
  plugins: [react(), tailwindcss(), pythonAssets, apiRoute, ...(mode === 'hosted' ? [hostedBuild] : [])],
}))
