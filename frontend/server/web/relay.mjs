const prefix = '/api/web/'
const searchURL = 'https://api.tavily.com/search'
const html = { amp: '&', lt: '<', gt: '>', nbsp: ' ', quot: '"', apos: "'" }

export class WebError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export function publicURL(value) {
  if (typeof value !== 'string' || value.length > 2000 || !/^https?:\/\//i.test(value) || /[\\\s\x00-\x1f\x7f]/u.test(value))
    throw new WebError(400, 'Enter a valid public HTTP or HTTPS address.')
  let url
  try { url = new URL(value) } catch { throw new WebError(400, 'Enter a valid public HTTP or HTTPS address.') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port)
    throw new WebError(400, 'Use public HTTP or HTTPS on its standard port without credentials.')
  url.hostname = url.hostname.replace(/\.$/, '')
  const host = url.hostname
  if (!host.includes('.') && !host.startsWith('[') ||
      /(?:^|\.)(?:localhost|local|internal|intranet|lan|home|corp|invalid|test|example|onion)$/.test(host) ||
      /(?:^|\.)home\.arpa$/.test(host))
    throw new WebError(400, 'Local and private addresses are blocked.')
  url.hash = ''
  return url
}

export async function boundedBytes(stream, max, signal) {
  if (!stream) return new Uint8Array()
  const reader = stream.getReader()
  const chunks = []
  let length = 0
  const stop = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', stop, { once: true })
  try {
    signal.throwIfAborted()
    for (;;) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      length += value.byteLength
      if (length > max) throw new WebError(413, 'The response or request exceeded the size limit.')
      chunks.push(value)
    }
  } finally {
    stop()
    signal.removeEventListener('abort', stop)
    reader.releaseLock()
  }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  return bytes
}

const hiddenTags = new Set(['script', 'style', 'template', 'noscript', 'svg', 'iframe', 'head', 'nav', 'footer', 'form'])
const blockTags = new Set(['article', 'section', 'li', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'main', 'div', 'br', 'tr', 'pre', 'blockquote'])

function htmlText(source) {
  const parts = []
  let cursor = 0
  let hidden = ''
  while (cursor < source.length) {
    const start = source.indexOf('<', cursor)
    if (!hidden) parts.push(source.slice(cursor, start < 0 ? source.length : start))
    if (start < 0) break
    if (source.startsWith('<!--', start)) {
      const end = source.indexOf('-->', start + 4)
      if (end < 0) break
      cursor = end + 3
      continue
    }
    const tag = /^<(\/?)([a-z][a-z0-9-]*)/i.exec(source.slice(start, start + 48))
    if (!tag && !source.startsWith('<!', start) && !source.startsWith('<?', start)) {
      if (!hidden) parts.push('<')
      cursor = start + 1
      continue
    }
    let quote = ''
    let end = start + (tag?.[0].length ?? 2)
    for (; end < source.length; end++) {
      const char = source[end]
      if (quote) {
        if (char === quote) quote = ''
      } else if (char === '"' || char === "'") quote = char
      else if (char === '>') break
    }
    if (end === source.length) break
    cursor = end + 1
    const name = tag?.[2].toLowerCase()
    if (hidden) {
      if (tag?.[1] && name === hidden) hidden = ''
    } else if (name) {
      if (!tag[1] && hiddenTags.has(name)) hidden = name
      else if (blockTags.has(name)) parts.push('\n')
    }
  }
  return parts.join('')
}

export function readableText(value, markup = true) {
  if (markup) {
    value = htmlText(value)
      .replace(/&(#(?:x[\da-f]+|\d+)|amp|lt|gt|nbsp|quot|apos);/gi, (whole, entity) => {
        const key = entity.toLowerCase()
        if (key[0] !== '#') return html[key] ?? whole
        const number = key[1] === 'x' ? Number.parseInt(key.slice(2), 16) : Number(key.slice(1))
        return number > 0 && number <= 0x10ffff && !(number >= 0xd800 && number <= 0xdfff) ? String.fromCodePoint(number) : ' '
      })
  }
  return value.replace(/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/[^\S\n]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

export function webRoute(path) {
  return path === prefix + 'search' || path === prefix + 'read'
}

export function webQuota({ clock = Date.now, perClient = 20, shared = 120, concurrent = 8 } = {}) {
  let minute = -1
  let total = 0
  let active = 0
  const used = new Map()
  return client => {
    const now = Math.floor(clock() / 60_000)
    if (now !== minute) {
      minute = now
      used.clear()
      total = 0
    }
    const count = used.get(client) ?? 0
    if (active >= concurrent || total >= shared || count >= perClient) return null
    used.set(client, count + 1)
    total++
    active++
    return () => { active-- }
  }
}

const takeQuota = webQuota()
const json = (value, status = 200, headers = {}) => Response.json(value, {
  status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers },
})

async function tavily(query, key, signal, send) {
  if (!/^tvly-[A-Za-z0-9_-]{8,250}$/.test(key)) throw new WebError(400, 'Enter a valid Tavily API key in Web access settings.')
  if (typeof query !== 'string' || !query.trim() || query.length > 300 || /[\x00-\x1f\x7f]/u.test(query) ||
      /tvly-[A-Za-z0-9_-]+|(?:sk-(?:ant-|proj-|or-)?)\w{10,}|(?:github_pat_|ghp_)\w{12,}|\b(?:password|token|secret|api[_ -]?key)\s*[:=]/i.test(query))
    throw new WebError(400, 'Search requires a short public query without credentials.')
  const response = await send(searchURL, {
    method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, search_depth: 'basic', max_results: 5, include_answer: false, include_raw_content: false, include_images: false }),
    redirect: 'error', signal,
  })
  if (!response.ok) {
    void response.body?.cancel().catch(() => {})
    if ([401, 403].includes(response.status)) throw new WebError(401, 'Tavily rejected the search key.')
    if (response.status === 429 || response.status === 432) throw new WebError(429, 'Tavily’s search limit was reached.')
    throw new WebError(502, 'Tavily could not complete the search.')
  }
  const payload = JSON.parse(new TextDecoder().decode(await boundedBytes(response.body, 128_000, signal)))
  if (!Array.isArray(payload.results)) throw new WebError(502, 'Tavily returned an invalid response.')
  const results = []
  for (const row of payload.results.slice(0, 5)) {
    if (typeof row?.url !== 'string' || row.url.includes(key)) continue
    let url
    try { url = publicURL(row.url).href } catch { continue }
    const text = value => typeof value === 'string' ? readableText(value.replaceAll(key, '[redacted]').slice(0, 2500)) : ''
    results.push({ url, title: text(row.title).slice(0, 200), text: text(row.content).slice(0, 1200) })
  }
  return { results }
}

export async function relayWeb(request, { client, readPage, send = fetch, quota = takeQuota, internal = false } = {}) {
  const url = new URL(request.url)
  if (!client) return json({ error: 'Sign in or configure a web relay access token.' }, 401)
  if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405, { Allow: 'POST' })
  if (!internal && (request.headers.get('Origin') !== url.origin || request.headers.get('Sec-Fetch-Site') === 'cross-site'))
    return json({ error: 'Web relay requests must come from Rev9 Studio.' }, 403)
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type') ?? ''))
    return json({ error: 'Send JSON.' }, 415)
  const release = quota(client)
  if (!release) return json({ error: 'The web relay is busy. Try again in a minute.' }, 429, { 'Retry-After': '60' })
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(10_000)])
  try {
    let payload
    try { payload = JSON.parse(new TextDecoder().decode(await boundedBytes(request.body, 5000, signal))) }
    catch (error) {
      if (signal.aborted || error instanceof WebError) throw error
      throw new WebError(400, 'Send a valid JSON object.')
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new WebError(400, 'Send a valid JSON object.')
    if (url.pathname === prefix + 'search') {
      const relayToken = request.headers.get('X-Rev9-Relay-Token')
      if (relayToken && typeof payload.query === 'string' && payload.query.includes(relayToken))
        throw new WebError(400, 'Keep relay credentials out of the search query.')
      return json(await tavily(payload.query, request.headers.get('X-Rev9-Search-Key') ?? '', signal, send))
    }
    if (!readPage) throw new WebError(503, 'Page reading needs a private Node web reader. See Web access in the setup guide.')
    return json(await readPage(publicURL(payload.url), signal))
  } catch (error) {
    return signal.aborted ? json({ error: 'The web request timed out or was cancelled.' }, 504) :
      error instanceof WebError ? json({ error: error.message }, error.status) :
        json({ error: 'The web relay could not complete the request.' }, 502)
  } finally { release() }
}

export function tunnelReader(binding, token) {
  if (!binding?.fetch || !token) return undefined
  return async (url, signal) => {
    const response = await binding.fetch('http://web-reader/internal/web/read', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Rev9-Relay-Token': token },
      body: JSON.stringify({ url: url.href }), redirect: 'error', signal,
    })
    const result = JSON.parse(new TextDecoder().decode(await boundedBytes(response.body, 100_000, signal)))
    if (!response.ok) throw new WebError(response.status, typeof result?.error === 'string' ? result.error.slice(0, 200) : 'The private reader failed.')
    return result
  }
}
