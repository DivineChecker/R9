import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { priceResponse } from './prices.mjs'
import { isProviderPath, relayRev9 } from './rev9.mjs'
import { readPublicPage } from './web/node.mjs'
import { relayWeb, webRoute } from './web/relay.mjs'

// The Python backend signs users in, then forwards the classic workspace's model and web requests here.
createServer(async (incoming, outgoing) => {
  const controller = new AbortController()
  outgoing.once('close', () => controller.abort())
  try {
    const path = incoming.url.split('?')[0]
    const request = new Request('http://' + incoming.headers.host + incoming.url, {
      method: incoming.method, headers: incoming.headers, signal: controller.signal,
      ...(incoming.method === 'POST' ? { body: Readable.toWeb(incoming), duplex: 'half' } : {}),
    })
    const response = path === '/api/usage/prices' ? await priceResponse(process.env.COSTPERTOKEN_API_KEY)
      : webRoute(path) ? await relayWeb(request, { client: incoming.headers['x-studio-user'], readPage: readPublicPage })
        : isProviderPath(path) ? await relayRev9(request) : new Response(null, { status: 404 })
    outgoing.writeHead(response.status, Object.fromEntries(response.headers))
    if (response.body) await pipeline(Readable.fromWeb(response.body), outgoing)
    else outgoing.end()
  } catch {
    if (!outgoing.headersSent) outgoing.writeHead(502, { 'Content-Type': 'application/json' })
    if (!outgoing.destroyed) outgoing.end('{"error":{"message":"The workspace API route is unavailable."}}')
  }
}).listen(Number(process.env.RELAY_PORT), '127.0.0.1')
