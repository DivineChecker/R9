import type { Profile } from './types'

export const CONTEXT_TOKENS = 1_000_000
export const OUTPUT_TOKENS = 128_000

function positive(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

export function catalogLimits(row: any) {
  const context = positive(row?.context_length) ?? positive(row?.context_window)
  const endpoint = positive(row?.top_provider?.context_length)
  const input = positive(row?.inputTokenLimit) ?? positive(row?.max_input_tokens)
  const output = positive(row?.top_provider?.max_completion_tokens) ?? positive(row?.outputTokenLimit) ??
    positive(row?.max_output_tokens) ?? positive(row?.max_completion_tokens) ?? positive(row?.max_tokens)
  return {
    ...(context || endpoint ? { contextLimit: Math.min(context ?? Infinity, endpoint ?? Infinity) } : {}),
    ...(input ? { inputLimit: input } : {}),
    ...(output ? { outputLimit: output } : {}),
  }
}

// Some catalogs publish independent input and output caps, others include both
// in a single context window. Always apply the app's combined ceiling too.
export function modelLimits(profile: Profile) {
  const model = profile.prefs.list.find(item => item.id === profile.model)
  const context = Math.min(CONTEXT_TOKENS, positive(model?.contextLimit) ?? Infinity)
  return {
    context,
    input: Math.min(context, positive(model?.inputLimit) ?? Infinity),
    output: Math.min(OUTPUT_TOKENS, positive(model?.outputLimit) ?? Infinity),
  }
}

// Some custom endpoints omit model limits. Start compacting sooner there,
// without imposing a new hard limit on individual prompts.
export function compactionWindow(profile: Profile) {
  const model = profile.prefs.list.find(row => row.id === profile.model)
  return model?.contextLimit || model?.inputLimit ? modelLimits(profile).input : 32_768
}
