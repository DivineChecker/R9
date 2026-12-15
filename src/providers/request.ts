import { log } from '../store/state'
import { providerFailure } from './errors'
import { authHeaders } from '../../server/providers.mjs'
import { messagesFormat, transportURL, viaRelay } from './connection'
import type { Connection } from './types'

export async function apiRequest(config: Connection, path: string, signal: AbortSignal, body?: object, adjustedLimit = false): Promise<Response> {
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
      signal: listing ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : signal,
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
    // A gateway can require an explicit opt-out even if no effort was supplied.
    // Keep the original tool schemas and never cycle between omission and 'none'.
    if (path === 'chat/completions' && body && [400, 422].includes(response.status) &&
        'tools' in body && Array.isArray(body.tools) && body.tools.some(tool => tool?.type === 'function') &&
        /\btools?\b/i.test(reason) && /reasoning_effort["']?\s*(?:to|=|:)\s*["'`]?none\b/i.test(reason)) {
      if ('reasoning_effort' in body && body.reasoning_effort === 'none') throw failure
      const adjusted: Record<string, unknown> = { ...body, reasoning_effort: 'none' }
      delete adjusted.reasoning
      log('Provider requires reasoning_effort=none for function tools. Retrying with the same tools.', 'warn')
      return apiRequest(config, path, signal, adjusted, adjustedLimit)
    }
    // Some compatible gateways omit limits from /models. Only adjust a rejected
    // output parameter, once, before any response or tool calls were streamed.
    if (body && !adjustedLimit && [400, 422].includes(response.status) &&
        /max[_ ](?:completion[_ ]|output[_ ])?tokens|output token limit/i.test(reason)) {
      const field = 'max_completion_tokens' in body ? 'max_completion_tokens' : 'max_tokens'
      const requested = Number((body as Record<string, unknown>)[field])
      const limit = /(?:at most|up to|maximum(?: (?:allowed|value|number of tokens))?|less than or equal to|cannot exceed|<=|>)\s*(?:is|of|:|=)?\s*([\d,]+)/i.exec(reason)
      const cap = Number(limit?.[1].replaceAll(',', ''))
      if (cap >= 128 && cap < requested) {
        log('Provider accepts up to ' + cap + ' output tokens. Retrying within its limit.', 'warn')
        return apiRequest(config, path, signal, { ...body, [field]: cap }, true)
      }
    }
    if (body && [400, 422].includes(response.status) &&
        /reasoning(?:[_. ]effort)?|output_config|thinking|display|\beffort\b/i.test(reason) &&
        /unsupported|not supported|does not support|unknown|not permitted|unrecognized|invalid|must be|not allowed/i.test(reason)) {
      const adjusted: Record<string, unknown> = { ...body }
      if (adjusted.reasoning_effort === 'none' && adjusted.tools) throw failure
      if (anthropic && /display/i.test(reason) && 'thinking' in body &&
        typeof body.thinking === 'object' && body.thinking && 'display' in body.thinking) {
        const { display, ...thinking } = body.thinking
        return apiRequest(config, path, signal, { ...body, thinking }, adjustedLimit)
      }
      const fields = ['reasoning', 'reasoning_effort', 'thinking', 'output_config']
      if (fields.some(field => field in adjusted)) {
        for (const field of fields) delete adjusted[field]
        log('Model rejected the thinking setting. Retrying with prompt guidance only.', 'warn')
        return apiRequest(config, path, signal, adjusted, adjustedLimit)
      }
    }
    // Some gateways implement only the original Chat Completions parameters.
    if (path === 'chat/completions' && body && [400, 422].includes(response.status)) {
      const adjusted: Record<string, unknown> = { ...body }
      if ('stream_options' in adjusted && /stream_options|include_usage/i.test(reason)) {
        delete adjusted.stream_options
        return apiRequest(config, path, signal, adjusted, adjustedLimit)
      }
      if ('max_tokens' in adjusted && /max_completion_tokens/i.test(reason)) {
        adjusted.max_completion_tokens = adjusted.max_tokens
        delete adjusted.max_tokens
        return apiRequest(config, path, signal, adjusted, adjustedLimit)
      }
    }
    throw failure
  }
  return response
}
