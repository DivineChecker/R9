// Never proxy caller-provided URLs or forward workspace data to the price feed.
export function priceTable(data) {
  if (data?.version !== 1 || data.units !== 'USD per 1M tokens' || !Array.isArray(data.models)) throw Error('Invalid rates')
  const rows = []
  const valid = x => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1e6
  const id = x => typeof x === 'string' && /^[a-z0-9._:/@+-]{1,240}$/i.test(x) ? x : ''
  for (const model of data.models) {
    if (!Array.isArray(model?.offers)) continue
    for (const o of model.offers) {
      if (!id(o?.provider) || !valid(o.input) || !valid(o.output)) continue
      const name = id(o.providerModelId) || id(model.key)
      if (!name) continue
      rows.push([o.provider, name, id(o.openrouterId), o.input, o.output, id(model.key)])
    }
  }
  if (!rows.length) throw Error('Empty rates')
  return rows
}

const endpoint = 'https://costpertoken.vercel.app/api/v1/prices'
async function fetchTable(key, send) {
  async function load(url, options) {
    const response = await send(new URL(url), { redirect: 'error', ...options })
    if (!response.ok) throw Error('Price feed failed')
    return priceTable(await response.json())
  }
  if (key) {
    try {
      const table = await load(endpoint, { headers: { Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(12000) })
      return { table, source: 'api' }
    } catch { /* The public file has the same schema and requires no credentials. */ }
  }
  const table = await load(endpoint + '.json', { signal: AbortSignal.timeout(30000) })
  return { table, source: key ? 'fallback' : 'public' }
}

let cached, pending
export async function priceResponse(key, send = fetch) {
  const headers = { 'Cache-Control': 'private, no-store' }
  try {
    if (!cached || cached.expires <= Date.now()) {
      pending ??= fetchTable(key?.trim(), send)
        .then(result => ({ ...result, expires: Date.now() + 3600000 }))
        .finally(() => { pending = undefined })
      cached = await pending
    }
    return Response.json(cached.table, { headers: { ...headers, 'X-Rev9-Price-Source': cached.source } })
  } catch {
    return Response.json({ error: 'CostPerToken rates unavailable.' }, { status: 502, headers })
  }
}
