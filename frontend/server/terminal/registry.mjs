import { createServer } from 'node:http'
import { connect } from 'node:net'
import { once } from 'node:events'
import { chmod, mkdtemp, rm } from 'node:fs/promises'
import { pinnedAddress } from '../web/node.mjs'

const npm = ['registry.npmjs.org']
const python = ['pypi.org', 'files.pythonhosted.org']
const android = ['dl.google.com', 'maven.google.com', 'repo.maven.apache.org', 'plugins.gradle.org', 'plugins-artifacts.gradle.org']

export function registryHosts(kind) {
  if (kind === 'apk') return [...npm, ...android]
  if (kind === 'install') return [...npm, ...python]
  return kind === 'python' || kind === 'pytest' ? python : npm
}

// An install job gets one disposable Unix socket, never the host network.
// Only open port 443 on the exact package service names for the approved job.
// Pin DNS before connecting. TLS runs end-to-end inside the tunnel.
export function registryServer(kind, signal, resolve = pinnedAddress, dial = connect) {
  const allowed = registryHosts(kind)
  const sockets = new Set()
  let finished = false
  const server = createServer({ maxHeaderSize: 4096, headersTimeout: 10000 }, (req, res) => {
    if (req.method === 'POST' && req.url === '/finish') {
      finished = true
      for (const socket of sockets) if (socket !== req.socket) socket.destroy()
      res.writeHead(204, { Connection: 'close' }).end()
      return
    }
    res.writeHead(403, { Connection: 'close' }).end()
  })
  server.maxConnections = 32
  function track(socket) {
    sockets.add(socket)
    socket.on('error', () => socket.destroy())
    socket.setTimeout(90000, () => socket.destroy())
    socket.once('close', () => sockets.delete(socket))
  }
  server.on('connection', track)
  server.on('connect', async (req, client, head) => {
    const host = allowed.find(name => req.url === name + ':443')
    if (finished || !host) return client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    try {
      const address = await resolve(new URL('https://' + host), signal)
      if (finished || signal.aborted || client.destroyed || !server.listening) return client.destroy()
      const upstream = dial({ host: address, port: 443 })
      track(upstream)
      client.once('close', () => upstream.destroy())
      upstream.once('close', () => client.destroy())
      upstream.once('connect', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head.length) upstream.write(head)
        client.pipe(upstream).pipe(client)
      })
    } catch { client.destroy() }
  })
  return { server, stop() {
    finished = true
    server.close()
    for (const socket of sockets) socket.destroy()
  } }
}

export async function registryProxy(kind, signal) {
  const directory = await mkdtemp('/tmp/rev9-registry-')
  const path = directory + '/proxy.sock'
  const { server, stop } = registryServer(kind, signal)
  async function close() {
    stop()
    await rm(directory, { force: true, recursive: true })
  }
  try {
    server.listen(path)
    await once(server, 'listening')
    // The parent is private (0700). The container sees only the socket inode.
    await chmod(path, 0o666)
    return { path, close }
  } catch (error) { await close(); throw error }
}
