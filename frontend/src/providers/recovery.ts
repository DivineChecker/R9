import type { ApiMessage } from '../agent/types.ts'
import type { Payload } from './adapters/shared.ts'
import { ProviderError } from './errors.ts'

export function contextRejection(error: unknown) {
  return error instanceof ProviderError && !error.authentication && [0, 400, 413, 422].includes(error.status) &&
    (error.status === 413 || /context[_ ](?:length|window)|too many input tokens|prompt (?:is )?too long|input (?:token )?limit|maximum number of input tokens/i.test(error.message))
}

// Keep the original goal and most recent complete exchange together. Never
// synthesize tool calls, replay a partial stream, or truncate a signed message.
export function recoverPayload(payload: Payload): Payload {
  const rows = payload.messages
  let goal = 0
  for (const [i, item] of rows.entries()) {
    if (typeof item.content !== 'string') break
    if (item.role === 'user') goal = i
  }
  const last = rows.findLastIndex(row => row.role === 'assistant')
  const messages: ApiMessage[] = rows.slice(goal, goal + 1)
  if (last > goal) {
    for (const row of rows.slice(last)) {
      if (row.role !== 'user' || typeof row.content === 'string') { messages.push(row); continue }
      messages.push({ ...row, content: row.content.map(b => b.type !== 'tool_result' || b.content.length <= 1800 ? b :
        { ...b, content: b.content.slice(0, 900) + '\n[Shortened for context. Request a smaller excerpt.]\n' + b.content.slice(-800) }) })
    }
  }
  return { ...payload, messages, max_tokens: Math.min(payload.max_tokens, 4096) }
}

// Reference only an exact duplicate of a successful read in the same payload.
// Retain the newest copy so dropping the oldest turns cannot remove the data.
export function dedupeReads(messages: ApiMessage[]) {
  const seen = new Set<string>()
  return messages.slice().reverse().map((row, reverseIndex) => {
    if (row.role !== 'user' || typeof row.content === 'string') return row
    const calls = messages[messages.length - reverseIndex - 2]?.content
    if (!Array.isArray(calls)) return row
    return { ...row, content: row.content.map(b => {
      if (b.type !== 'tool_result' || b.is_error || b.content.length < 300 || !calls.some(c =>
        c.type === 'tool_use' && c.id === b.tool_use_id && ['searchCode', 'readFile', 'listFiles'].includes(c.name))) return b
      if (seen.has(b.content)) return { ...b, content: '[Identical read omitted. See the more recent result.]' }
      seen.add(b.content)
      return b
    }) }
  }).reverse()
}
