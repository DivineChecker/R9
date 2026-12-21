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
      rows.push([o.provider, name, id(o.openrouterId), o.input, o.output])
    }
  }
  if (!rows.length) throw Error('Empty rates')
  return rows
}

let cached, pending
export async function priceResponse(key, send = fetch) {
  const reply = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })
  if (!key) return reply({ error: 'CostPerToken is not configured on this server.' }, 503)
  if (cached?.expires > Date.now()) return reply(cached.table)
  try {
    pending ??= (async () => {
      const url = new URL('https://costpertoken.vercel.app/api/v1/prices')
      url.searchParams.set('key', key)
      const response = await send(url, { redirect: 'error', signal: AbortSignal.timeout(15000) })
      if (!response.ok) throw Error('Price feed failed')
      const table = priceTable(await response.json())
      cached = { table, expires: Date.now() + 3600000 }
      return table
    })().finally(() => { pending = undefined })
    return reply(await pending)
  } catch { return reply({ error: 'CostPerToken rates unavailable.' }, 502) }
}
