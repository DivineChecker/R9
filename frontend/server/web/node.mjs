import { lookup } from 'node:dns/promises'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { BlockList, isIP } from 'node:net'
import { timingSafeEqual } from 'node:crypto'
import { Readable } from 'node:stream'
import { boundedBytes, publicURL, readableText, WebError } from './relay.mjs'

const blocked = new BlockList()
for (const [net, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3], ['168.63.129.16', 32],
]) blocked.addSubnet(net, prefix, 'ipv4')
for (const [net, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]])
  blocked.addSubnet(net, prefix, 'ipv6')
const ipv6Global = new BlockList()
ipv6Global.addSubnet('2000::', 3, 'ipv6')

export function publicAddress(address) {
  const version = isIP(address)
  return version === 4 ? !blocked.check(address, 'ipv4') :
    version === 6 && ipv6Global.check(address, 'ipv6') && !blocked.check(address, 'ipv6')
}

export function relayClient(request, token, local = false) {
  if (local) return 'local-development'
  const provided = request.headers.get('X-Rev9-Relay-Token') ?? ''
  if (!token || token.length < 24 || provided.length !== token.length) return undefined
  const expected = Buffer.from(token)
  const received = Buffer.from(provided)
  if (received.length === expected.length && timingSafeEqual(received, expected)) return 'authorized-node-client'
}

async function abortable(operation, signal) {
  signal.throwIfAborted()
  let abort
  const untilAborted = new Promise((_, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
  })
  try { return await Promise.race([operation, untilAborted]) }
  finally { signal.removeEventListener('abort', abort) }
}

export async function pinnedAddress(url, signal, resolve = lookup) {
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const records = isIP(host) ? [{ address: host }] : await abortable(resolve(host + '.', { all: true }), signal)
  if (!records.length || !records.every(record => publicAddress(record.address)))
    throw new WebError(400, 'The address resolves to a private, reserved or metadata network.')
  return records.find(record => isIP(record.address) === 4)?.address ?? records[0].address
}

function requestPinned(url, address, signal) {
  return new Promise((resolve, reject) => {
    const encrypted = url.protocol === 'https:'
    const host = url.hostname.replace(/^\[|\]$/g, '')
    const request = (encrypted ? httpsRequest : httpRequest)({
      hostname: address, port: encrypted ? 443 : 80, path: url.pathname + url.search, method: 'GET', signal, agent: false,
      ...(encrypted && !isIP(host) ? { servername: host } : {}),
      headers: { Host: url.host, Accept: 'text/html, text/plain, text/markdown', 'Accept-Encoding': 'identity', 'User-Agent': 'Rev9StudioReader/1.0' },
    }, resolve)
    request.once('error', reject)
    request.end()
  })
}

export async function readPublicPage(start, signal, { resolve = lookup, request = requestPinned, maxBytes = 512_000, maxText = 12_000, extraKinds = [] } = {}) {
  const url = publicURL(start.href)
  const address = await pinnedAddress(url, signal, resolve)
  const response = await request(url, address, signal)
  const { statusCode, headers } = response
  try {
    if ([301, 302, 303, 307, 308].includes(statusCode)) {
      if (!headers.location) throw new WebError(502, 'The page returned an invalid redirect.')
      const next = publicURL(new URL(headers.location, url).href)
      await pinnedAddress(next, signal, resolve)
      return { redirect: next.href }
    }
    if (statusCode < 200 || statusCode >= 300) throw new WebError(502, 'The page returned an HTTP error.')
    const kind = String(headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
    if (!['text/html', 'application/xhtml+xml', 'text/plain', 'text/markdown', ...extraKinds].includes(kind))
      throw new WebError(415, 'This page does not provide supported readable text.')
    if (headers['content-encoding'] && headers['content-encoding'] !== 'identity')
      throw new WebError(415, 'This page requires unsupported response compression.')
    if (Number(headers['content-length']) > maxBytes) throw new WebError(413, `The page exceeded the ${Math.round(maxBytes / 1000)} KB limit.`)
    const bytes = await boundedBytes(Readable.toWeb(response), maxBytes, signal)
    const charset = /charset=\s*"?([\w-]+)/i.exec(String(headers['content-type']))?.[1] ?? 'utf-8'
    const decoder = new TextDecoder(['utf-8', 'utf8', 'windows-1252', 'iso-8859-1'].includes(charset.toLowerCase()) ? charset : 'utf-8')
    const source = decoder.decode(bytes)
    const markup = kind === 'text/html' || kind === 'application/xhtml+xml'
    const header = source.slice(0, 8192)
    const title = markup ? readableText(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(header)?.[1] ?? '').slice(0, 200) : ''
    const text = readableText(source, markup)
    const hasScript = markup && /<script\b/i.test(source)
    if (!text) throw new WebError(422, hasScript ?
      'The initial HTML contained no readable text. The site may require JavaScript in a browser.' :
      'No readable text was found in the page response.')
    const loadingScreen = hasScript && text.length < 600 &&
      /\b(?:loading (?:renderer|app(?:lication)?)\b|enable javascript\b|javascript is required\b)/i.test(text)
    return { url: url.href, title, text: text.slice(0, maxText), truncated: text.length > maxText,
      ...(loadingScreen && { limited: 'client-rendered' }) }
  } finally { response.destroy() }
}
