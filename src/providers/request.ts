import { log } from '../store/state'
import { providerFailure } from './errors'
import { authHeaders } from '../../server/providers.mjs'
import { messagesFormat, transportURL, viaRelay } from './connection'
import type { Connection } from './types'

export async function apiRequest(config: Connection, path: string, signal: AbortSignal, body?: object): Promise<Response> {
  const listing = !body
  const anthropic = listing ? config.format === 'anthropic' : messagesFormat(config)
  const relay = viaRelay(config)
  const headers: Record<string, string> = relay
    ? { 'x-api-key': config.key, 'x-api-format': anthropic ? 'anthropic' : 'openai' }
    : authHeaders(config.key, anthropic)
  if (!relay && anthropic) headers['anthropic-dangerous-direct-browser-access'] = 'true'
  if (body) headers['Content-Type'] = 'application/json'
  let response: Response
  try {
    response = await fetch(transportURL(config, path), {
      method: listing ? 'GET' : 'POST', headers, body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.any([signal, AbortSignal.timeout(listing ? 30_000 : 150_000)]),
      credentials: relay ? 'same-origin' : 'omit', redirect: 'error', cache: 'no-store',
    })
  } catch (error) {
    if (signal.aborted) throw error
    throw new Error(relay ? 'The workspace could not reach the provider.' : 'Check the API URL and that the server allows browser requests from this site.')
  }
  if (!response.ok) {
    const raw = (await response.text()).slice(0, 2000)
    let data: unknown = raw
    try { data = JSON.parse(raw) } catch { /* plain HTTP error */ }
    const failure = providerFailure(config, data, response.status, response.headers.get('retry-after'))
    if (failure.authentication) throw failure
    const reason = failure.message
    if (body && [400, 422].includes(response.status) &&
        /reasoning(?:[_. ]effort)?|output_config|thinking|\beffort\b/i.test(reason) &&
        /unsupported|not supported|does not support|unknown|not permitted|unrecognized|invalid|must be|not allowed/i.test(reason)) {
      const adjusted: Record<string, unknown> = { ...body }
      const fields = ['reasoning', 'reasoning_effort', 'thinking', 'output_config']
      if (fields.some(field => field in adjusted)) {
        for (const field of fields) delete adjusted[field]
        log('Model rejected the thinking setting. Retrying with prompt guidance only.', 'warn')
        return apiRequest(config, path, signal, adjusted)
      }
    }
    // Some gateways implement only the original Chat Completions parameters.
    if (path === 'chat/completions' && body && [400, 422].includes(response.status)) {
      const adjusted: Record<string, unknown> = { ...body }
      if ('stream_options' in adjusted && /stream_options|include_usage/i.test(reason)) {
        delete adjusted.stream_options
        return apiRequest(config, path, signal, adjusted)
      }
      if ('max_tokens' in adjusted && /max_completion_tokens/i.test(reason)) {
        adjusted.max_completion_tokens = adjusted.max_tokens
        delete adjusted.max_tokens
        return apiRequest(config, path, signal, adjusted)
      }
    }
    throw failure
  }
  return response
}
