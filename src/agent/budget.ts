import { dedupeReads } from '../providers/recovery'
import { compactToolResults } from './context'
import { useWorkspace } from '../store/state'
import { compactionWindow, modelLimits } from '../providers/limits'
import { adapterFor } from '../providers/messages'
import type { Payload } from '../providers/adapters/shared'
import type { Profile } from '../providers/types'
import { estimateCost, priceFor } from '../usage/pricing'
import type { Estimate, Meter } from '../usage/ledger'

export const limitFields = {
  rounds: { title: 'Model rounds', min: 1, max: 100 },
  tokens: { title: 'Total tokens', min: 512, max: 20_000_000 },
  seconds: { title: 'Idle timeout (seconds)', min: 5, max: 3600 },
}
export type Limits = Record<keyof typeof limitFields, number>
export const defaultLimits: Limits = { rounds: 18, tokens: 2_000_000, seconds: 600 }
export type Usage = { rounds: number; tokens: number; estimatedTokens: number; cost?: number; unpriced?: number }
export const emptyUsage: Usage = { rounds: 0, tokens: 0, estimatedTokens: 0 }

export class LimitReached extends Error {}
export class RunPause extends LimitReached {}

export type BeforeSend = (config: Profile, payload: Payload, agent?: string) => {
  payload: Payload; settle: (completed: boolean, meter?: Meter) => void
}
type Accounting = {
  autoContinue?: boolean
  spendLimit?: number
  record?: (profile: Profile, estimate: Estimate, previous?: Estimate, agent?: string) => void
  onExceeded?: (error: LimitReached) => void
}
const tolerance = 1e-12

export function enforceLimits(limits: Limits, get: () => Usage, save: (usage: Usage) => void,
  { autoContinue = false, spendLimit, record, onExceeded }: Accounting = {}): BeforeSend {
  return (config, payload, agent) => {
    const usage = get()
    if (!autoContinue && usage.rounds >= limits.rounds) throw new RunPause('Model round limit reached. Raise the limit in Run limits to continue.')
    const cap = modelLimits(config)
    const size = (candidate: Payload) => 128 + Math.ceil(new TextEncoder().encode(
      JSON.stringify(adapterFor(config).body(config, candidate))).length / 3)
    payload = { ...payload, messages: dedupeReads(payload.messages) }
    let input = size(payload)
    const reserve = Math.min(payload.max_tokens, cap.output, Math.floor(cap.context / 4))
    const available = Math.min(cap.input, cap.context - reserve)
    const toolBudget = Math.min(available, compactionWindow(config))
    if (input > toolBudget && payload.messages.length > 1) {
      payload = { ...payload, messages: compactToolResults(payload.messages, input - toolBudget) }
      input = size(payload)
    }
    if (input > available && payload.messages.length > 1) {
      // Keep the original user goal even when a verifier has added a follow-up.
      // Each later assistant tool call must travel with all its results.
      const { messages } = payload
      const starts: number[] = []
      for (const [i, row] of messages.entries()) {
        if (typeof row.content !== 'string') break
        if (row.role === 'user') starts.push(i)
      }
      const goal = starts.at(-1)
      if (goal !== undefined) {
        for (let i = goal + 3; i < messages.length; i += 2) {
          if (messages[i].role === 'assistant' && messages[i - 1].role === 'user') starts.push(i)
        }
        // Find the longest fitting suffix without repeatedly serializing every turn.
        let low = 0, high = starts.length - 1
        while (low <= high) {
          const mid = Math.floor((low + high) / 2)
          const start = starts[mid]
          const suffix = messages.slice(start)
          if (start > goal) suffix.unshift(messages[goal])
          const candidate = { ...payload, messages: suffix }
          const count = size(candidate)
          if (count > available && mid < starts.length - 1) low = mid + 1
          else {
            payload = candidate
            input = count
            high = mid - 1
          }
        }
      }
    }
    if (input > cap.input || input + 128 > cap.context)
      throw new LimitReached('The latest request exceeds the model context window. Reduce attached content or choose a larger model.')
    let output = Math.min(payload.max_tokens, cap.output, cap.context - input, limits.tokens - usage.tokens - input)
    if (output < 128) throw new RunPause('Token limit reached. The next request would exceed the remaining budget.')
    const price = priceFor(config)?.price
    const unpriced = usage.unpriced ?? (usage.cost === undefined ? usage.rounds : 0)
    if (spendLimit !== undefined) {
      if (!Number.isFinite(spendLimit) || spendLimit < 0) throw new RunPause('Enter a valid estimated spending limit in Run limits.')
      if (!price || unpriced) throw new RunPause('A model price is missing. Check Connections → Pricing and your spending limit.')
      const headroom = spendLimit - (usage.cost ?? 0) - estimateCost(price, input, 0)
      if (headroom >= -tolerance && price.output > 0)
        output = Math.min(output, Math.max(0, Math.floor((headroom + tolerance) * 1_000_000 / price.output)))
      if (headroom < -tolerance || output < 128) throw new RunPause('Estimated spending limit reached. The next request would exceed the remaining budget.')
    }

    const estimate = (i: number, o: number, estimatedTokens: number, quote = price): Estimate =>
      ({ input: i, output: o, estimatedTokens, cost: quote ? estimateCost(quote, i, o) : null })
    const reservation = estimate(input, output, input + output)
    const tokensBefore = useWorkspace.getState().tokens
    function apply(attempt: Estimate, previous?: Estimate) {
      // Other agents may have reserved or settled requests since this one started.
      const current = get()
      const cost = Math.max(0, (current.cost ?? 0) - (previous?.cost ?? 0) + (attempt.cost ?? 0))
      const tokens = current.tokens + attempt.input + attempt.output - (previous ? previous.input + previous.output : 0)
      const missing = current.unpriced ?? (current.cost === undefined ? current.rounds : 0)
      save({ rounds: current.rounds + Number(!previous), tokens,
        estimatedTokens: current.estimatedTokens + attempt.estimatedTokens - (previous?.estimatedTokens ?? 0),
        cost, unpriced: missing + Number(attempt.cost === null) - Number(previous?.cost === null) })
      record?.(config, attempt, previous, agent)
      return { cost, tokens }
    }
    apply(reservation)
    return { payload: { ...payload, max_tokens: output }, settle(completed, meter) {
      // Keep the original budget callers working when they supply only the
      // project counters. Routed calls provide explicit per-attempt usage.
      if (!meter && completed) {
        const totals = useWorkspace.getState().tokens
        const measuredInput = totals.input - tokensBefore.input
        const measuredOutput = totals.output - tokensBefore.output
        if (measuredInput > 0 && measuredOutput > 0) meter = { input: measuredInput, output: measuredOutput }
      }
      const out = meter?.output ?? (completed ? meter?.estimatedOutput : undefined) ?? output
      const final = estimate(meter?.input ?? input, out,
        (meter?.input === undefined ? input : 0) + (meter?.output === undefined ? out : 0), price ?? priceFor(config)?.price)
      const { tokens, cost } = apply(final, reservation)
      const failure = tokens > limits.tokens
        ? 'The provider reported usage above the token limit. The run stopped before executing more tools.'
        : spendLimit !== undefined && cost > spendLimit + tolerance
          ? 'Reported usage raised the cost estimate above the spending limit. No more requests will be sent.'
          : ''
      if (failure) {
        const error = new RunPause(failure)
        onExceeded?.(error)
        throw error
      }
    } }
  }
}
