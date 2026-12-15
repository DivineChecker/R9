import { claudeEffort, effortPrompt } from '../thinking'
import { type Adapter, type Block, history, parseInput, source } from './shared'

export const anthropic: Adapter = {
  path: 'messages',
  body(config, payload) {
    const { effort, system, messages, ...options } = payload
    return { model: config.model, ...options, ...claudeEffort(config, effort),
      system: effortPrompt(system, effort), messages: history(config, messages) }
  },
  parser(config, events) {
    const parts = new Map<number, Record<string, any>>()
    const json = new Map<number, string>()
    let stopReason = ''
    function start(index: number, part: Record<string, any>) {
      parts.set(index, { ...part })
      if (part.type === 'text' && part.text) events.text(part.text)
    }
    return {
      consume(item) {
        const usage = item.usage ?? item.message?.usage
        if (usage) {
          const parts = [usage.input_tokens, usage.cache_creation_input_tokens, usage.cache_read_input_tokens]
          const input = parts.some(value => value !== undefined) ?
            parts.reduce((total, value) => total + (value ?? 0), 0) : undefined
          events.usage(input, usage.output_tokens)
        }
        if (Array.isArray(item.content)) {
          item.content.forEach((part: Record<string, any>, i: number) => start(i, part))
          stopReason = item.stop_reason ?? ''
        }
        const { index, delta } = item
        if (item.type === 'message_delta') stopReason = delta.stop_reason ?? stopReason
        if (item.type === 'content_block_start') start(index, item.content_block)
        if (item.type !== 'content_block_delta') return
        const part = parts.get(index)
        if (!part) throw new Error('Missing Claude block start.')
        if (delta.type === 'text_delta' && part.type === 'text') {
          part.text += delta.text
          events.text(delta.text)
        } else if (delta.type === 'input_json_delta') json.set(index, (json.get(index) ?? '') + delta.partial_json)
        else if (delta.type === 'thinking_delta') part.thinking = (part.thinking ?? '') + delta.thinking
        else if (delta.type === 'signature_delta') part.signature = (part.signature ?? '') + delta.signature
      },
      finish() {
        const blocks: Block[] = []
        for (const [index, part] of parts) {
          if (part.type === 'text') blocks.push({ type: 'text', text: part.text })
          if (part.type === 'tool_use' && stopReason !== 'max_tokens') {
            if (stopReason !== 'tool_use' || !part.name || !part.id) throw new Error('Incomplete Claude tool call.')
            part.input = parseInput(json.get(index) || part.input)
            blocks.push({ type: 'tool_use', name: part.name, id: part.id, input: part.input })
          }
        }
        const message = { role: 'assistant', content: [...parts.values()] }
        return { blocks, stopReason, replay: { source: source(config), message } }
      },
    }
  },
}
