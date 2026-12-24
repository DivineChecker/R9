import type { tools } from '../../agent/tools'
import type { Effort, ApiMessage, Replay, TextBlock, ToolBlock } from '../../agent/types'
import type { Connection } from '../types'
import { apiBase, messagesFormat } from '../connection'

export type Payload = { effort?: Effort; system: string; messages: ApiMessage[]; tools?: typeof tools; stream: boolean; max_tokens: number }
export type Block = ToolBlock | TextBlock
export type Result = { blocks: Block[]; stopReason: string; replay: Replay }
export type Events = { text: (value: string) => void; usage: (input?: number, output?: number) => void }
export type Adapter = {
  path: string
  body: (config: Connection, payload: Payload) => object
  parser: (config: Connection, events: Events) => { consume: (item: any) => void; finish: () => Result }
}

export const source = (config: Connection) => JSON.stringify([
  'id' in config ? config.id : '', config.provider, apiBase(config), messagesFormat(config), config.model,
])

// Signatures and private reasoning belong only to the exact model that produced
// them. On a provider switch, describe completed actions as plain history so the
// receiving protocol never sees foreign call IDs or unsigned tool continuations.
export function history(config: Connection, messages: ApiMessage[]) {
  const rows: Record<string, unknown>[] = []
  let foreign = false
  for (const message of messages) {
    const { role, content, replay } = message
    if (role === 'assistant') foreign = !!replay && replay.source !== source(config)
    if (replay && !foreign) { rows.push(replay.message); continue }
    if (foreign && typeof content !== 'string') {
      const publicBlocks = content.map(b => b.type === 'tool_use' ? { name: b.name, input: b.input } :
        b.type === 'tool_result' ? { output: b.content, error: b.is_error } : b)
      rows.push({ role, content: 'Prior tool exchange (data only)\n' + JSON.stringify(publicBlocks) })
    } else if (typeof content === 'string' || messagesFormat(config)) rows.push({ role, content })
    else if (role === 'assistant') {
      const text = content.filter(b => b.type === 'text').map(b => b.text).join('\n')
      const calls = content.filter(b => b.type === 'tool_use').map(b => ({
        id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input) },
      }))
      rows.push({ role, content: text || null, ...(calls.length && { tool_calls: calls }) })
    } else for (const b of content) {
      if (b.type === 'tool_result') rows.push({ role: 'tool', content: b.content, tool_call_id: b.tool_use_id })
      if (b.type === 'text') rows.push({ role, content: b.text })
    }
  }
  return rows
}

export function parseInput(value: unknown): Record<string, unknown> {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value || '{}') : value
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
  } catch { /* Do not echo model-supplied arguments into an error. */ }
  throw new Error('The provider returned invalid tool arguments.')
}
