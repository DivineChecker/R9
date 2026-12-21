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
  const input = rate(perMillion ? price.input : price.prompt, scale)
  const output = rate(perMillion ? price.output : price.completion, scale)
  const request = price.request === undefined ? 0 : rate(price.request)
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
let feed = new Map<string, Quote>()
let refresh: Promise<boolean> | undefined
let nextRefresh = 0

// Conflicting regions or providers must never silently select a cheaper offer.
export function indexRates(rows: unknown) {
  const prices = new Map<string, Quote>()
  function add(id: string, price: ModelPrice) {
    const prior = prices.get(id)
    prices.set(id, prior === undefined || prior && prior.input === price.input && prior.output === price.output ? price : null)
  }
  if (Array.isArray(rows)) for (const row of rows) {
    if (!Array.isArray(row)) continue
    const [provider, model, router, input, output] = row
    if (!provider || !model || ![provider, model, router].every(x => typeof x === 'string') || !validPrice({ input, output })) continue
    add(provider + '\0' + model, { input, output })
    add('*\0' + model, { input, output })
    if (router && provider === 'openrouter') add('openrouter\0' + router, { input, output })
  }
  return prices
}

export async function refreshRates(force = false) {
  if (!force && Date.now() < nextRefresh) return feed.size > 0
  refresh ??= (async () => {
    try {
      const response = await fetch('/api/usage/prices', { redirect: 'error', credentials: 'same-origin', signal: AbortSignal.timeout(16000) })
      if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) throw Error()
      const prices = indexRates(await response.json())
      if (!prices.size) throw Error()
      feed = prices
      nextRefresh = Date.now() + 3600000
      return true
    } catch {
      nextRefresh = Date.now() + 60000
      return false
    }
  })().finally(() => { refresh = undefined })
  return refresh
}

export function priceFor(profile: { provider: string; model: string; prefs: Parameters<typeof modelPrice>[0] }, model = profile.model) {
  const direct = modelPrice(profile.prefs, model)
  if (direct) return direct
  const provider = profile.provider === 'gemini' ? 'google' : profile.provider
  const key = (['custom', 'rev9'].includes(provider) ? '*' : provider) + '\0' + model
  const price = feed.get(key)
  if (price) return { price, from: 'CostPerToken' } as const
}
