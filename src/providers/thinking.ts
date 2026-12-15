import type { Effort } from '../agent/types'
import type { Connection } from './types'

export const thinkingLevels = [
  { value: 'auto', label: 'Auto', hint: 'Use the model default' },
  { value: 'low', label: 'Low', hint: 'Fast, focused tasks' },
  { value: 'medium', label: 'Medium', hint: 'Everyday coding' },
  { value: 'high', label: 'High', hint: 'Complex changes and debugging' },
  { value: 'xhigh', label: 'Extra high', hint: 'Hard problems, higher token use' },
] as const

const guidance = {
  low: 'Use a direct approach with focused checks.',
  medium: 'Balance speed and thoroughness. Check the main assumptions.',
  high: 'Consider alternative approaches, edge cases and failure modes. Verify the result carefully.',
  xhigh: 'Examine dependencies and competing explanations in depth. Check difficult edge cases and independently verify critical results.',
}

export function effortPrompt(system: string, effort?: Effort) {
  if (!effort || effort === 'auto' || !Object.hasOwn(guidance, effort)) return system
  return system + '\nTask effort: ' + guidance[effort] + ' Keep the requested response length.'
}

export function chatEffort(config: Connection, effort?: Effort, hasTools = false) {
  const model = config.model.toLowerCase().split('/').at(-1) ?? ''
  // Omitting the field can still enable Hostinger's default reasoning on Auto.
  if (hasTools && model === 'gpt-6.3-astra' && /^https:\/\/router\.hostinger\.com(?::443)?(?:\/|$)/i.test(config.endpoint))
    return { reasoning_effort: 'none' }
  if (!effort || effort === 'auto') return {}
  if (config.provider === 'openrouter') return { reasoning: { effort } }
  if (/^deepseek-v4/.test(model)) {
    return { reasoning_effort: effort === 'xhigh' ? 'max' : effort === 'medium' ? 'high' : effort }
  }
  const capped = effort === 'xhigh' ? 'high' : effort
  if (/^gemini-(2\.5|3|4)/.test(model)) {
    return { reasoning_effort: /^gemini-3-pro/.test(model) && effort === 'medium' ? 'high' : capped }
  }
  if (/^gpt-5-chat|^gpt-5\.\d+-chat|^o1-mini/.test(model)) return {}
  if (/^(gpt-5(?:[.-]|$)|gpt-6|o[134](?:-|$))/.test(model)) {
    return { reasoning_effort: /^gpt-(5\.[2-9]|6)/.test(model) ? effort : capped }
  }
  if (config.provider === 'custom' || config.provider === 'rev9') return { reasoning_effort: effort }
  return {}
}

export function claudeEffort(config: Connection, effort?: Effort) {
  if (!effort || effort === 'auto') return {}
  const model = config.model.toLowerCase()
  if (!/claude-(?:opus|sonnet)-4[.-][678]|claude-(?:opus|sonnet|haiku|fable|mythos)-5/.test(model)) return {}
  const level = effort === 'xhigh' && /-4[.-]6/.test(model) ? 'max' : effort
  return { thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort: level } }
}
