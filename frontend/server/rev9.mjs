import { authHeaders, providers } from './providers.mjs'

const maxBody = 4 * 1024 * 1024
export function isProviderPath(path) {
  if (/^\/api\/(openai|xai)\/responses$/.test(path)) return true
  return /^\/api\/[a-z0-9]+\/(models|messages|chat\/completions)$/.test(path)
}
function jsonError(status, message) {
  return Response.json({ error: { message } }, { status, headers: { 'Cache-Control': 'no-store' } })
}

export async function relayRev9(request, send = (url, init) => globalThis.fetch(url, init), { quickTunnel = false } = {}) {
  const url = new URL(request.url)
  const provider = url.pathname.split('/')[2]
  if (!isProviderPath(url.pathname) || !Object.hasOwn(providers, provider)) return jsonError(404, 'Unknown provider.')
  const route = url.pathname.split('/').slice(3).join('/')
  const listing = route === 'models'
  if (request.method !== (listing ? 'GET' : 'POST')) return jsonError(405, 'Unsupported request method.')
  const origin = request.headers.get('origin')
  const site = request.headers.get('sec-fetch-site')
  if ((origin && origin !== url.origin) || (site && site !== 'same-origin')) {
    return jsonError(403, 'The API route requires a same-origin request.')
  }
  const key = request.headers.get('x-api-key')?.trim()
  if (!key || key.length > 8192) return jsonError(401, 'Enter a valid API key.')
  if (!listing && request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    return jsonError(415, 'Send a JSON request.')
  }
  const upstreamURL = new URL(providers[provider].base + '/' + route)
  for (const [param, value] of url.searchParams) {
    if (!listing || !['after_id', 'after', 'page', 'pageToken', 'cursor'].includes(param) || value.length > 2048) {
      return jsonError(400, 'Unsupported pagination parameter.')
    }
    upstreamURL.searchParams.set(param, value)
  }
  const anthropic = listing ? request.headers.get('x-api-format') === 'anthropic' : route === 'messages'
  try {
    let body
    if (!listing) {
      if (!request.body || Number(request.headers.get('content-length')) > maxBody) {
        return jsonError(413, 'Request exceeds the allowed size.')
      }
      const reader = request.body.getReader()
      const chunks = []
      let length = 0
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          length += value.byteLength
          if (length > maxBody) {
            await reader.cancel()
            return jsonError(413, 'Request exceeds the allowed size.')
          }
          chunks.push(value)
        }
      } finally { reader.releaseLock() }
      body = new Uint8Array(length)
      let offset = 0
      for (const chunk of chunks) {
        body.set(chunk, offset)
        offset += chunk.byteLength
      }
      // Quick Tunnels do not support SSE. Direct browser calls and named
      // tunnels keep their usual streaming behavior.
      if (quickTunnel || url.hostname.endsWith('.trycloudflare.com')) {
        let payload
        try { payload = JSON.parse(new TextDecoder().decode(body)) }
        catch { return jsonError(400, 'Invalid JSON request.') }
        if (payload?.stream === true) {
          payload.stream = false
          delete payload.stream_options
          body = new TextEncoder().encode(JSON.stringify(payload))
        }
      }
    }
    const upstream = await send(upstreamURL.href, {
      method: request.method, body, redirect: 'manual',
      // The browser monitors model inactivity. Propagate cancellation without
      // imposing a fixed lifetime on the streamed response.
      signal: listing ? AbortSignal.any([request.signal, AbortSignal.timeout(25_000)]) : request.signal,
      headers: { ...authHeaders(key, anthropic), ...(listing ? {} : { 'Content-Type': 'application/json' }) },
    })
    if (upstream.status >= 300 && upstream.status < 400) return jsonError(502, 'Unexpected provider redirect.')
    const type = upstream.headers.get('content-type') ?? ''
    return new Response(upstream.body, {
      status: upstream.status,
      headers: { ...(upstream.headers.has('retry-after') && { 'Retry-After': upstream.headers.get('retry-after') }),
        'Content-Type': type.includes('text/event-stream') ? 'text/event-stream' : 'application/json',
        'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no', 'X-Content-Type-Options': 'nosniff' },
    })
  } catch {
    return jsonError(502, 'The workspace could not reach the provider.')
  }
}
