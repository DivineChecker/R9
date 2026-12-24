import { chatEffort, effortPrompt } from '../thinking'
import { uid } from '../../shared'
import { type Adapter, type Block, history, parseInput, source } from './shared'

type Call = { id: string; name: string; args: string; extra?: unknown }
type Detail = Record<string, any>

export const chat: Adapter = {
  path: 'chat/completions',
  body(config, payload) {
    const functions = payload.tools?.map(tool => ({
      type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.input_schema },
    }))
    return {
      model: config.model,
      ...chatEffort(config, payload.effort, !!functions?.length),
      messages: [{ role: 'system', content: effortPrompt(payload.system, payload.effort) }, ...history(config, payload.messages)],
      stream: payload.stream, ...(functions?.length && { tools: functions }),
      ...(config.provider === 'openai' ? { max_completion_tokens: payload.max_tokens } : { max_tokens: payload.max_tokens }),
      ...(payload.stream && !['openrouter', 'mistral'].includes(config.provider) && { stream_options: { include_usage: true } }),
    }
  },
  parser(config, events) {
    const calls = new Map<number, Call>()
    const details = new Map<number, Detail>()
    const contentParts: Detail[] = []
    let stopReason = '', text = '', reasoning = ''
    let extra: unknown
    const show = (part: string) => { text += part; events.text(part) }
    return {
      consume(item) {
        const usage = item.usage ?? item.x_groq?.usage
        // Reasoning and cached token counts here are already included in the totals.
        if (usage) events.usage(usage.prompt_tokens, usage.completion_tokens)
        const choice = item.choices?.[0]
        if (!choice) return
        const delta = choice.delta ?? choice.message ?? {}
        const content = delta.content ?? delta.refusal
        if (typeof content === 'string' && content) show(content)
        else if (Array.isArray(content)) for (const part of content) {
          if (part?.type === 'text' && typeof part.text === 'string') show(part.text)
          if (config.provider === 'mistral') contentParts.push(part)
        }
        if (typeof delta.reasoning_content === 'string') reasoning += delta.reasoning_content
        if (delta.extra_content) extra = delta.extra_content
        for (const [i, detail] of (delta.reasoning_details ?? []).entries()) {
          const index = detail.index ?? i
          const previous = details.get(index)
          const next = { ...previous, ...detail }
          for (const key of ['text', 'summary', 'data']) {
            if (previous?.[key] && typeof detail[key] === 'string') next[key] = previous[key] + detail[key]
          }
          details.set(index, next)
        }
        for (const [i, chunk] of (delta.tool_calls ?? []).entries()) {
          const index = chunk.index ?? i
          const call = calls.get(index) ?? { id: '', name: '', args: '' }
          if (chunk.id) call.id = chunk.id
          if (chunk.function?.name) call.name += chunk.function.name
          const args = chunk.function?.arguments
          if (args != null) call.args += typeof args === 'string' ? args : JSON.stringify(args)
          if (chunk.extra_content) call.extra = chunk.extra_content
          calls.set(index, call)
        }
        if (choice.finish_reason) stopReason = choice.finish_reason === 'length' ? 'max_tokens' : choice.finish_reason
      },
      finish() {
        if (stopReason === 'error') throw new Error('The provider stopped with an unspecified error.')
        if (calls.size && stopReason !== 'max_tokens' && stopReason !== 'tool_calls' && stopReason !== 'stop')
          throw new Error('The provider did not complete the tool call.')
        const blocks: Block[] = text ? [{ type: 'text', text }] : []
        const tool_calls = []
        if (stopReason !== 'max_tokens') for (const call of calls.values()) {
          if (!call.name) throw new Error('Incomplete tool call.')
          const id = call.id || uid()
          blocks.push({ type: 'tool_use', id, name: call.name, input: parseInput(call.args) })
          tool_calls.push({ id, type: 'function', function: { name: call.name, arguments: call.args || '{}' },
            ...(call.extra ? { extra_content: call.extra } : {}) })
        }
        const message = {
          role: 'assistant', content: contentParts.length ? contentParts : text || null,
          ...(tool_calls.length && { tool_calls }),
          ...(reasoning && { reasoning_content: reasoning }),
          ...(details.size && { reasoning_details: [...details.values()] }),
          ...(extra ? { extra_content: extra } : {}),
        }
        return { blocks, stopReason, replay: { source: source(config), message } }
      },
    }
  },
}
