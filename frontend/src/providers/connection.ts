import { providers } from '../../server/providers.mjs'
import { CONNECTION_STORE, getSaved, LEGACY_SESSION_KEY, SESSION_KEY } from '../store/storage'
import type { Connection } from './types'

const DEFAULT_ENDPOINT = 'https://api.rev9.top/v1/messages'
export const HAS_REV9_ROUTE = !!import.meta.env?.DEV || import.meta.env?.MODE === 'hosted' ||
  (typeof document !== 'undefined' && document.querySelector('meta[name="rev9-vps"]')?.getAttribute?.('content') === '1')
export const DEFAULT_MODEL = 'claude-sonnet-4-6'
const BUILTIN_KEY = (import.meta.env?.VITE_ANTHROPIC_API_KEY ?? '').trim()

function baseFor(value: string) {
  let url: URL
  try { url = new URL(value.trim()) } catch { throw new Error('Enter a complete API base URL.') }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
      url.username || url.password || url.search || url.hash) {
    throw new Error('Use HTTPS or a local HTTP server. Leave credentials and query parameters out of the URL.')
  }
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/(messages|models|chat\/completions)$/, '') || '/v1'
  return url.href
}

export function apiBase(config: Connection) {
  return baseFor(config.endpoint || providers[config.provider]?.base || '')
}

export function messagesFormat(config: Connection) {
  return config.format === 'anthropic' || (config.format === 'auto' && /(^|\/)claude[-.]/i.test(config.model))
}

export function viaRelay(config: Connection) {
  return HAS_REV9_ROUTE && config.useRelay && providers[config.provider]?.base === apiBase(config)
}

export function transportURL(config: Connection, path: string) {
  return (viaRelay(config) ? '/api/' + config.provider : apiBase(config)) + '/' + path
}

export function providerName(config: Connection) {
  return providers[config.provider]?.name ?? new URL(config.endpoint).host
}

export function containsKey(value: string, key: string) {
  return value === key || (key.length >= 8 && value.includes(key))
}

export function safeError(message: unknown, key: string) {
  const text = String(message ?? '')
  return (key ? text.replaceAll(key, '[redacted]') : text).slice(0, 300)
}

export function initialConnection(): Connection {
  const saved = getSaved<Partial<Connection> & { disconnected?: boolean }>(CONNECTION_STORE, {})
  const legacy = !saved.provider && saved.endpoint && saved.endpoint !== DEFAULT_ENDPOINT
  const provider = legacy ? 'custom' : saved.provider ?? 'rev9'
  const connection: Connection = {
    provider, format: saved.format ?? (legacy ? 'anthropic' : 'auto'),
    endpoint: providers[provider]?.base ?? saved.endpoint ?? providers.rev9.base, model: saved.model ?? DEFAULT_MODEL,
    useRelay: saved.useRelay ?? HAS_REV9_ROUTE, retries: saved.retries ?? 3,
    key: provider === 'rev9' && !saved.disconnected ? BUILTIN_KEY : '',
  }
  try {
    const session = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null')
    if (session?.base === apiBase(connection) && typeof session.key === 'string') connection.key = session.key
    else if (provider === 'rev9') connection.key = sessionStorage.getItem(LEGACY_SESSION_KEY) || connection.key
  } catch { /* A tab may block session storage. */ }
  return connection
}
