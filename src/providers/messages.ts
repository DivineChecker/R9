import { modelProgress, type OnProgress } from './progress'
import type { Meter } from '../usage/ledger'
import { useWorkspace } from '../store/state'
import { messagesFormat } from './connection'
import { apiRequest } from './request'
import { providerFailure } from './errors'
import { anthropic } from './adapters/anthropic'
import { chat } from './adapters/chat'
import type { Payload } from './adapters/shared'
import type { Connection } from './types'

export const adapterFor = (config: Connection) => messagesFormat(config) ? anthropic : chat

export async function sendMessage(config: Connection, payload: Payload, signal: AbortSignal, onText: (text: string) => void, onUsage?: (usage: Meter) => void, progress?: OnProgress) {
  const adapter = adapterFor(config)
  const response = await apiRequest(config, adapter.path, signal, adapter.body(config, payload))
  return readResponse(config, response, onText, (input, output) => {
    useWorkspace.setState(state => ({ tokens: { input: state.tokens.input + input, output: state.tokens.output + output } }))
  }, onUsage, progress)
}

export async function readResponse(config: Connection, response: Response, text: (value: string) => void,
  count: (input: number, output: number) => void, onUsage?: (usage: Meter) => void, progress?: OnProgress) {
  if (!response.body) throw new Error('The provider returned an empty response.')
  let input: number | undefined
  let output: number | undefined
  let done = false
  const observed = (next: number | undefined, previous: number | undefined) =>
    next !== undefined && Number.isSafeInteger(next) && next >= 0 ? Math.max(previous ?? 0, next) : previous
  // An endpoint can echo its credential, including across stream fragments.
  // Keep only potential key prefixes back and reject contaminated tool calls.
  const key = config.key
  let pending = ''
  function visible(part: string) {
    if (!key) return text(part)
    const value = (pending + part).replaceAll(key, '[redacted]')
    let carry = Math.min(value.length, key.length - 1)
    while (carry && !value.endsWith(key.slice(0, carry))) carry--
    pending = value.slice(value.length - carry)
    if (value.length > carry) text(value.slice(0, value.length - carry))
  }
  const parser = adapterFor(config).parser(config, {
    text: visible,
    usage(i, o) {
      const nextInput = observed(i, input)
      const nextOutput = observed(o, output)
      const inputDelta = (nextInput ?? 0) - (input ?? 0)
      const outputDelta = (nextOutput ?? 0) - (output ?? 0)
      if (inputDelta || outputDelta) count(inputDelta, outputDelta)
      if (outputDelta > 0) progress?.({ kind: 'usage' })
      input = nextInput
      output = nextOutput
      onUsage?.({ input, output })
    },
  })
  function consume(item: any) {
    if (item.error || item.type === 'error' || item.choices?.[0]?.error)
      throw providerFailure(config, item.choices?.[0]?.error ?? item)
    parser.consume(item)
    if (progress) {
      const messages = messagesFormat(config)
      if (messages && Array.isArray(item.content)) {
        for (const content_block of item.content) modelProgress({ content_block }, true, progress)
      } else modelProgress(item, messages, progress)
    }
    if (item.type === 'message_stop') done = true
  }
  function finish() {
    const result = parser.finish()
    if (!result.stopReason && (!done || result.blocks.some(block => block.type === 'tool_use')))
      throw new Error('The stream ended before the response was complete.')
    for (const block of result.blocks) {
      if (block.type === 'text' && key) block.text = block.text.replaceAll(key, '[redacted]')
      if (block.type === 'tool_use' && key && JSON.stringify(block).includes(key))
        throw new Error('The provider returned a credential in a tool call. Execution stopped.')
    }
    if (pending) text(pending)
    return result
  }
  if (response.headers.get('content-type')?.includes('application/json')) {
    const body = await response.json().catch(() => { throw new Error('Invalid provider response.') })
    consume(body)
    return finish()
  }
  function event(raw: string) {
    const data = raw.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
    if (!data) return
    if (data.trim() === '[DONE]') { done = true; return }
    if (data.length > 1_500_000) throw new Error('An event exceeded the streaming limit.')
    try { consume(JSON.parse(data)) }
    catch (error) {
      if (error instanceof SyntaxError) throw new Error('Invalid provider stream data.')
      throw error
    }
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (!done) {
      const result = await reader.read()
      buffer += result.done ? decoder.decode() : decoder.decode(result.value, { stream: true })
      const chunks = buffer.split(/\r?\n\r?\n/)
      buffer = chunks.pop() ?? ''
      for (const chunk of chunks) { event(chunk); if (done) break }
      if (result.done) { if (buffer.trim() && !done) event(buffer); break }
      if (buffer.length > 1_500_000) throw new Error('An event exceeded the streaming limit.')
    }
  } finally { await reader.cancel().catch(() => {}) }
  return finish()
}
