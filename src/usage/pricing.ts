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
