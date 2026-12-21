import { estimateCost, priceFor, usd } from './pricing.ts'
import type { Profile } from '../providers/types.ts'

export type Meter = { input?: number; output?: number; estimatedOutput?: number }
export type Estimate = { input: number; output: number; estimatedTokens: number; cost: number | null }
export type Totals = { input: number; output: number; estimatedTokens: number; cost: number; unpriced: number; attempts: number }
export type ProviderUsage = Totals & { provider: string; label: string; model: string }
export type TaskUsage = Record<string, ProviderUsage>
export type UsageLedger = Record<string, TaskUsage>

export const zero: Totals = { input: 0, output: 0, estimatedTokens: 0, cost: 0, unpriced: 0, attempts: 0 }

function sum(a: Totals, b: Totals): Totals {
  return {
    input: a.input + b.input, output: a.output + b.output, estimatedTokens: a.estimatedTokens + b.estimatedTokens,
    cost: a.cost + b.cost, unpriced: a.unpriced + b.unpriced, attempts: a.attempts + b.attempts,
  }
}

function contribution(value: Estimate, sign: 1 | -1): Totals {
  return {
    input: sign * value.input, output: sign * value.output, estimatedTokens: sign * value.estimatedTokens,
    cost: sign * (value.cost ?? 0), unpriced: value.cost === null ? sign : 0, attempts: sign,
  }
}

export function addEstimate(task: TaskUsage | undefined, target: Pick<ProviderUsage, 'provider' | 'label' | 'model'> & { id: string },
  value: Estimate, previous?: Estimate): TaskUsage {
  const id = JSON.stringify([target.id, target.provider, target.label, target.model])
  const current = task?.[id] ?? zero
  const totals = previous ? sum(current, contribution(previous, -1)) : current
  const next = sum(totals, contribution(value, 1))
  next.cost = Math.max(0, next.cost)
  return { ...task, [id]: { ...next, provider: target.provider, label: target.label, model: target.model } }
}

export type UsageProfile = Pick<Profile, 'id' | 'provider' | 'label' | 'endpoint' | 'model' | 'prefs'>

export function summarizeUsage(tasks: Iterable<TaskUsage>, profiles: UsageProfile[] = []) {
  const providers = new Map<string, { name: string; totals: Totals }>()
  let total = zero
  let repriced = false
  for (const task of tasks) for (const [id, stored] of Object.entries(task)) {
    let entry = stored
    // The ledger aggregates per connection/model. A mixed row has no token
    // breakdown for its unpriced portion, so never reprice that row.
    if (stored.unpriced > 0 && stored.unpriced === stored.attempts && stored.cost === 0) {
      const profile = profiles.find(p => p.provider === stored.provider && p.label === stored.label &&
        JSON.stringify([p.id, p.provider, p.label, stored.model]) === id)
      const price = profile && priceFor(profile, stored.model)?.price
      if (price) {
        const cost = estimateCost(price, stored.input, stored.output) + (stored.attempts - 1) * (price.request ?? 0)
        entry = { ...stored, cost, unpriced: 0 }
        repriced = true
      }
    }
    const name = entry.provider === 'custom' ? entry.label : entry.provider
    const existing = providers.get(name)?.totals ?? zero
    providers.set(name, { name, totals: sum(existing, entry) })
    total = sum(total, entry)
  }
  return { total, repriced, providers: [...providers.values()].sort((a, b) => b.totals.cost - a.totals.cost || a.name.localeCompare(b.name)) }
}

export function costText(totals: Totals) {
  if (!totals.unpriced) return usd(totals.cost)
  if (totals.unpriced === totals.attempts) return 'Cost unavailable'
  return usd(totals.cost) + ' + unpriced usage'
}

export function validUsageLedger(raw: unknown): raw is UsageLedger {
  const object = (data: unknown): data is Record<string, unknown> => typeof data === 'object' && data !== null && !Array.isArray(data)
  const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
  return object(raw) && Object.values(raw).every(task => object(task) && Object.values(task).every(entry =>
    object(entry) && typeof entry.provider === 'string' && typeof entry.label === 'string' && typeof entry.model === 'string' &&
    ['input', 'output', 'estimatedTokens', 'unpriced', 'attempts'].every(key => count(entry[key])) &&
    typeof entry.cost === 'number' && Number.isFinite(entry.cost) && entry.cost >= 0))
}
