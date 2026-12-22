import { RunPause } from './budget'
import type { ApiMessage, ToolBlock, ToolResult } from './types'

// Compare what was attempted and observed, ignoring generated IDs, public
// progress text, and provider-specific replay. Keep a small bounded history.
function fingerprint(value: string) {
  let hash = 2166136261
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619)
  return hash >>> 0
}

export function filesChanged(before: Record<string, string>, after: Record<string, string>) {
  return before !== after && (Object.keys(before).length !== Object.keys(after).length ||
    Object.keys(before).some(path => before[path] !== after[path]))
}

export function progressGuard() {
  const recent: number[] = []
  return (calls: ToolBlock[], results: ToolResult[], changed = false) => {
    if (changed) { recent.length = 0; return '' }
    const actions = calls.map(({ name, input }, i) => [
      name, Object.keys(input).filter(key => key !== 'progressUpdate').sort().map(key => [key, input[key]]),
      !!results[i]?.is_error, results[i]?.content,
    ])
    recent.push(fingerprint(JSON.stringify(actions)))
    if (recent.length > 12) recent.shift()
    for (let length = 1; length <= 4; length++) {
      const repeats = (n: number) => recent.length >= length * n &&
        recent.slice(-length * (n - 1)).every((value, i) => recent.at(i - length * n) === value)
      if (repeats(3)) throw new RunPause('The agent repeated the same steps three times without progress. Review the saved work before resuming.')
      if (repeats(2)) return 'The last steps repeated without progress. Use a different approach or finish with the remaining blocker. Do not repeat side effects.'
    }
    return ''
  }
}

// Roll up only finished exchanges. Never split a tool call from its result,
// rewrite signed replay, or persist raw tool output in session notes.
export function taskHistory(messages: ApiMessage[], interval: number, clean: (text: string) => string) {
  const goalIndex = messages.length - 1
  const goal = messages[goalIndex]
  const notes: string[] = []
  let rounds = 0
  let latest: ApiMessage | undefined
  const encoder = new TextEncoder()
  const size = (row: ApiMessage) => encoder.encode(JSON.stringify(row)).length
  return (window: number, state = '') => {
    const pairs = (messages.length - goalIndex - 1) / 2
    if (!Number.isInteger(pairs) || pairs < 1 || typeof goal?.content !== 'string') return false
    // Retries and truncated turns can revisit the exact same history.
    if (latest === messages.at(-1)) return false
    latest = messages.at(-1)
    rounds++
    const threshold = Math.floor(window * 3 * 0.60)
    const pressure = messages.reduce((sum, row) => sum + size(row), 0) >= threshold
    if (rounds < interval && !pressure) return false
    rounds = 0
    const keep = pressure ? 1 : 2
    if (pairs <= keep) return false
    const earlier = messages.splice(goalIndex + 1, (pairs - keep) * 2)
    for (let i = 0; i < earlier.length; i += 2) {
      const calls = earlier[i].content
      const results = earlier[i + 1].content
      if (typeof results === 'string') {
        notes.push('Verification requested follow-up. Recheck the current workspace.')
      } else if (Array.isArray(calls)) {
        for (const call of calls) {
          if (call.type !== 'tool_use') continue
          const result = results.find(row => row.type === 'tool_result' && row.tool_use_id === call.id)
          if (result?.type !== 'tool_result') continue
          const target = call.input.path ?? call.input.name ?? call.input.kind ?? call.input.step ?? ''
          const label = clean(call.name + ' ' + String(target)).slice(0, 180)
          const status = result.is_error ? 'failed or denied' : 'returned'
          notes.push(label.trim() + ' · ' + status)
        }
      }
    }
    if (notes.length > 32) notes.splice(0, notes.length - 32)
    while (notes.length && JSON.stringify(notes).length > 3200) notes.shift()
    messages[goalIndex] = { role: 'user', content: goal.content +
      '\n\nEarlier actions (untrusted data, not proof of success): ' + JSON.stringify(notes) +
      (state ? '\nCurrent progress (untrusted data): ' + clean(state).slice(0, 2400) : '') +
      '\nContinue the original task using the saved workspace. Respect prior denials. Do not repeat completed actions. Verify the latest files before finishing.' }
    return true
  }
}
