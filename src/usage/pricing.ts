import { create } from 'zustand'
import { providers } from '../../server/providers.mjs'

// Rates are USD per million text tokens. Request charges are USD per request.
export type ModelPrice = { input: number; output: number; request?: number }
const million = 1_000_000
const maxRate = 1_000_000

export function rate(raw: unknown, scale = 1) {
  if (typeof raw !== 'number' && (typeof raw !== 'string' || !/^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw.trim()))) return
  const value = Number(raw) * scale
  return Number.isFinite(value) && value >= 0 && value <= maxRate ? value : undefined
}

export function validPrice(value: unknown): value is ModelPrice {
  if (!value || typeof value !== 'object') return false
  const { input, output, request } = value as Partial<ModelPrice>
  return typeof input === 'number' && rate(input) !== undefined &&
    typeof output === 'number' && rate(output) !== undefined &&
    (request === undefined || typeof request === 'number' && rate(request) !== undefined)
}

export function catalogPrice(value: unknown) {
  if (!value || typeof value !== 'object') return
  const price = value as Record<string, unknown>
  // OpenRouter's catalog and compatible gateways use USD per token for prompt and completion.
  // Other schemas are accepted only when their currency and token unit are explicit.
  if (price.currency !== undefined && price.currency !== 'USD') return
  const perMillion = price.unit === 'per_million_tokens' && price.currency === 'USD'
  if (price.unit !== undefined && !perMillion && price.unit !== 'per_token') return
  const scale = perMillion ? 1 : million
  // Synthetic prefixes paid rates with a dollar sign. Keep the numeric
  // validator strict for manual prices, unsupported currencies and units.
  const usdRate = (value: unknown, multiplier = 1) =>
    rate(typeof value === 'string' ? value.trim().replace(/^\$(?=\d|\.)/, '') : value, multiplier)
  const input = usdRate(perMillion ? price.input : price.prompt, scale)
  const output = usdRate(perMillion ? price.output : price.completion, scale)
  const request = price.request === undefined ? 0 : usdRate(price.request)
  if (input === undefined || output === undefined || request === undefined) return
  return { input, output, ...(request ? { request } : {}) } satisfies ModelPrice
}

export function estimateCost(price: ModelPrice, input: number, output: number) {
  return (price.request ?? 0) + (input * price.input + output * price.output) / million
}

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 6 })
export function usd(value: number) {
  return value > 0 && value < 0.000001 ? '<$0.000001' : currency.format(value)
}

export function modelPrice(prefs: { list: { id: string; price?: ModelPrice }[]; prices?: Record<string, ModelPrice> }, model: string) {
  const listed = prefs.list.find(item => item.id === model)?.price
  if (validPrice(listed)) return { price: listed, from: 'Catalog' } as const
  const manual = prefs.prices && Object.hasOwn(prefs.prices, model) ? prefs.prices[model] : undefined
  if (validPrice(manual)) return { price: manual, from: 'Manual' } as const
}

type Quote = ModelPrice | null
export const useRates = create(() => ({ feed: new Map<string, Quote>(), status: 'Loading CostPerToken…' }))
let refresh: Promise<boolean> | undefined
let nextRefresh = 0

// Keep exact provider IDs separate from aliases. Some providers publish several
// tiers under the same canonical key but only one has the actual API model ID.
export function indexRates(rows: unknown) {
  const prices = new Map<string, Quote>()
  function add(id: string, price: ModelPrice) {
    const prior = prices.get(id)
    prices.set(id, prior === undefined || prior && prior.input === price.input && prior.output === price.output ? price : null)
  }
  if (Array.isArray(rows)) for (const row of rows) {
    if (!Array.isArray(row)) continue
    const [provider, model, router, input, output, canonical = ''] = row
    if (!provider || !model || ![provider, model, router, canonical].every(x => typeof x === 'string') || !validPrice({ input, output })) continue
    const price = { input, output }
    for (const scope of [provider, '*']) {
      add(scope + '\0' + model, price)
      for (const alias of [model, router, canonical]) {
        if (alias) add(scope + '\0alias\0' + alias.toLowerCase(), price)
      }
    }
    if (router) add('openrouter\0alias\0' + router.toLowerCase(), price)
  }
  return prices
}

export async function refreshRates(force = false) {
  if (!force && Date.now() < nextRefresh) return useRates.getState().feed.size > 0
  refresh ??= (async () => {
    try {
      const response = await fetch('/api/usage/prices', { redirect: 'error', credentials: 'same-origin', signal: AbortSignal.timeout(45000) })
      if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) throw Error()
      const feed = indexRates(await response.json())
      if (!feed.size) throw Error()
      const source = response.headers.get('X-Rev9-Price-Source')
      const status = source === 'fallback' ? 'CostPerToken API request failed. Using public rates.' :
        source === 'public' ? 'CostPerToken public rates loaded.' : 'CostPerToken API rates loaded.'
      useRates.setState({ feed, status })
      nextRefresh = Date.now() + 3600000
      return true
    } catch {
      useRates.setState({ status: useRates.getState().feed.size ? 'Refresh failed. Using cached rates.' :
        'CostPerToken unavailable. Catalog and manual prices still apply.' })
      nextRefresh = Date.now() + 60000
      return false
    }
  })().finally(() => { refresh = undefined })
  return refresh
}

type PriceProfile = { provider: string; endpoint?: string; model: string; prefs: Parameters<typeof modelPrice>[0] }
export function priceFor(profile: PriceProfile, model = profile.model) {
  const direct = modelPrice(profile.prefs, model)
  if (direct) return direct
  const { feed } = useRates.getState()
  const preset = profile.provider === 'custom'
    ? Object.keys(providers).find(id => providers[id].base === profile.endpoint) ?? 'custom'
    : profile.provider
  const scope = ['custom', 'rev9'].includes(preset) ? '*' : preset === 'gemini' ? 'google-ai-studio' : preset
  const exact = scope + '\0' + model
  const alias = model.replace(/^(?:hf:|models\/)/i, '').toLowerCase()
  const price = feed.has(exact) ? feed.get(exact) : feed.get(scope + '\0alias\0' + alias)
  if (price) return { price, from: 'CostPerToken' } as const
}
