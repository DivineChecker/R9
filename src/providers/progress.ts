// Only display text explicitly returned as a user-facing summary. Opaque
// reasoning, signatures and function arguments are activity signals only.
export type Progress = { kind: 'thinking' | 'text' | 'tool' | 'usage'; summary?: string; tool?: string }
export type OnProgress = (event: Progress) => void

const nonempty = (s: unknown): s is string => typeof s === 'string' && s.length > 0

export function modelProgress(item: any, messages: boolean, emit: OnProgress) {
  if (messages) {
    const block = item.content_block ?? item.delta
    if (!block) return
    switch (block.type) {
      case 'thinking':
      case 'thinking_delta':
        if (nonempty(block.thinking)) emit({ kind: 'thinking', summary: block.thinking })
        else if (block.type === 'thinking') emit({ kind: 'thinking' })
        break
      case 'signature_delta':
      case 'redacted_thinking':
        if (block.signature || block.data) emit({ kind: 'thinking' })
        break
      case 'tool_use': emit({ kind: 'tool', tool: block.name }); break
      case 'input_json_delta': if (nonempty(block.partial_json)) emit({ kind: 'tool' }); break
      case 'text_delta':
      case 'text': if (nonempty(block.text)) emit({ kind: 'text' })
    }
    return
  }
  const choice = item.choices?.[0]
  const delta = choice?.delta ?? choice?.message
  if (!delta) return
  if (nonempty(delta.reasoning) || nonempty(delta.reasoning_content) || nonempty(delta.thinking))
    emit({ kind: 'thinking' })
  if (nonempty(delta.reasoning_summary)) emit({ kind: 'thinking', summary: delta.reasoning_summary })
  if (Array.isArray(delta.reasoning_details)) for (const part of delta.reasoning_details) {
    if (part?.type === 'reasoning.summary' && nonempty(part.summary))
      emit({ kind: 'thinking', summary: part.summary })
    else if (nonempty(part?.text) || nonempty(part?.data)) emit({ kind: 'thinking' })
  }
  if (Array.isArray(delta.tool_calls)) for (const call of delta.tool_calls) {
    if (nonempty(call?.function?.arguments) || nonempty(call?.function?.name))
      emit({ kind: 'tool', tool: call.function.name })
  }
  if (nonempty(delta.content) || nonempty(delta.refusal) ||
      (Array.isArray(delta.content) && delta.content.some((part: any) => nonempty(part?.text)))) emit({ kind: 'text' })
}
