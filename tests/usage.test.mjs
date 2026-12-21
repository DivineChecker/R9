import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith('.') && !/\.\w+$/.test(name) ? name + '.ts' : name, context)
  },
})
const { addEstimate, costText, summarizeUsage, validUsageLedger } = await import('../src/usage/ledger.ts')
const { catalogPrice, estimateCost, modelPrice } = await import('../src/usage/pricing.ts')
const { enforceLimits, emptyUsage, LimitReached } = await import('../src/agent/budget.ts')
const { readResponse } = await import('../src/providers/messages.ts')
const { newProfile } = await import('../src/providers/directory.ts')

const model = 'test-model'
const rates = { input: 2, output: 4, request: 0.001 }
const payload = { system: 'test', messages: [], stream: true, max_tokens: 2000 }
const limits = { rounds: 5, tokens: 10_000, seconds: 10 }
function profile(price) {
  const config = newProfile('openrouter')
  return { ...config, model, prefs: { ...config.prefs, list: [{ id: model, price }] } }
}

test('catalog prices normalize to USD per million and take precedence over manual prices', () => {
  assert.deepEqual(catalogPrice({ prompt: '0.000002', completion: '4e-6', request: '0.001' }), rates)
  assert.deepEqual(catalogPrice({ currency: 'USD', unit: 'per_million_tokens', input: 0, output: 1.5 }), { input: 0, output: 1.5 })
  assert.deepEqual(catalogPrice({ prompt: '0', completion: 0 }), { input: 0, output: 0 })
  for (const raw of [{ prompt: '-1', completion: 0 }, { prompt: ' ', completion: '0' },
    { prompt: 0, completion: 0, currency: 'EUR' }, { prompt: 0 }, { prompt: 0, completion: null }])
    assert.equal(catalogPrice(raw), undefined)
  const prices = { [model]: { input: 11, output: 22 } }
  assert.equal(modelPrice({ list: [], prices }, model).from, 'Manual')
  assert.deepEqual(modelPrice({ list: [{ id: model, price: rates }], prices }, model), { price: rates, from: 'Catalog' })
})

test('provider reporting distinguishes a real zero from an absent count and keeps cache input in the total', async () => {
  const readings = []
  const p = { ...profile(rates), provider: 'anthropic', format: 'anthropic', key: '' }
  await readResponse(p, Response.json({
    content: [{ type: 'text', text: 'Done' }], stop_reason: 'end_turn',
    usage: { input_tokens: 10, cache_read_input_tokens: 3, cache_creation_input_tokens: 7, output_tokens: 0 },
  }), () => {}, () => {}, reading => readings.push(reading))
  await readResponse(p, Response.json({
    content: [{ type: 'text', text: 'Done' }], stop_reason: 'end_turn', usage: { output_tokens: 5 },
  }), () => {}, () => {}, reading => readings.push(reading))
  assert.deepEqual(readings, [{ input: 20, output: 0 }, { input: undefined, output: 5 }])
})

test('provider attempts replace their reservation without double counting, retain partial and unpriced estimates', () => {
  let usage = emptyUsage
  let task
  const config = profile(rates)
  const guard = enforceLimits(limits, () => usage, value => { usage = value }, {
    record: (provider, current, previous) => { task = addEstimate(task, provider, current, previous) },
  })
  const first = guard(config, payload)
  first.settle(true, { input: 1000, output: 0 })
  assert.equal(usage.tokens, 1000)
  assert.equal(usage.estimatedTokens, 0)
  assert.equal(usage.cost, 0.003)
  const fallback = guard({ ...profile(), provider: 'custom', label: 'Lab' }, payload)
  fallback.settle(false, { input: 123 })
  const summary = summarizeUsage([task])
  assert.equal(summary.total.attempts, 2)
  assert.equal(summary.total.input, 1123)
  assert.equal(summary.total.output, 2000)
  assert.equal(summary.total.estimatedTokens, 2000)
  assert.equal(summary.total.unpriced, 1)
  assert.equal(costText(summary.total), '$0.003 + unpriced usage')
  assert.deepEqual(summary.providers.map(row => row.name), ['openrouter', 'Lab'])
  assert.ok(validUsageLedger({ task }))
})

test('Autopilot caps output by available USD and blocks priced or unpriced routes before dispatch when necessary', () => {
  let usage = emptyUsage
  const guard = enforceLimits(limits, () => usage, value => { usage = value }, { spendLimit: 0.005 })
  assert.throws(() => guard(profile(), payload), /model price is missing/)
  assert.equal(usage.rounds, 0)
  const attempt = guard(profile(rates), payload)
  assert.ok(attempt.payload.max_tokens < payload.max_tokens)
  assert.ok(usage.cost <= 0.005 + 1e-12)
  attempt.settle(true, { input: 800, output: 450 })
  assert.ok(Math.abs(usage.cost - 0.0044) < 1e-12)
  assert.throws(() => guard(profile(rates), payload), /spending limit reached/)
  assert.equal(usage.rounds, 1)

  const free = enforceLimits(limits, () => emptyUsage, () => {}, { spendLimit: 0 })
  assert.doesNotThrow(() => free(profile({ input: 0, output: 0 }), payload))
  assert.throws(() => free(profile(rates), payload), LimitReached)
})

test('a provider usage overrun is recorded and ends the run before the next request', () => {
  let usage = emptyUsage
  const guard = enforceLimits(limits, () => usage, value => { usage = value }, { spendLimit: 0.005 })
  const attempt = guard(profile(rates), payload)
  assert.throws(() => attempt.settle(true, { input: 1000, output: 1000 }), /above the spending limit/)
  assert.equal(usage.cost, estimateCost(rates, 1000, 1000))
  assert.throws(() => guard(profile(rates), payload), /spending limit reached/)
})

test('Synthetic dollar-prefixed per-token catalog rates reach the task estimate and spending limit', async t => {
  const { discoverModels } = await import('../src/providers/catalog.ts')
  const config = { ...newProfile('custom'), endpoint: 'https://api.synthetic.new/v1', key: 'fixture', model: 'syn:large:text' }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [
    { id: config.model, pricing: { prompt: '$0.0000006', completion: '$0.0000012', request: '0' } }
  ] }))
  config.prefs.list = await discoverModels(config, new AbortController().signal)
  assert.deepEqual(config.prefs.list[0].price, { input: 0.6, output: 1.2 })
  let usage = emptyUsage
  const guard = enforceLimits(limits, () => usage, value => { usage = value }, { spendLimit: 0.01 })
  guard(config, payload).settle(true, { input: 4000, output: 431 })
  assert.ok(Math.abs(usage.cost - 0.0029172) < 1e-12)
  for (const bad of ['$$1', '$-1', '€0.01', '$0.5 USD', '$']) assert.equal(catalogPrice({ prompt: bad, completion: '0' }), undefined)
  assert.equal(catalogPrice({ prompt: '$1', completion: '$1', currency: 'CAD' }), undefined)
})

test('current rates fill only fully unpriced groups for the same profile without mutating history', () => {
  const p = profile(rates)
  const missing = { input: 500, output: 250, estimatedTokens: 0, cost: null }
  const first = addEstimate(undefined, p, missing)
  const both = addEstimate(first, p, missing)
  const summary = summarizeUsage([both], [p])
  assert.equal(summary.total.cost, 0.006)
  assert.equal(summary.total.unpriced, 0)
  assert.equal(summary.repriced, true)
  assert.equal(summarizeUsage([both]).total.unpriced, 2)
  assert.equal(summarizeUsage([both], [{ ...p, id: 'different' }]).total.unpriced, 2)
  assert.equal(summarizeUsage([both], [{ ...p, label: 'different' }]).total.unpriced, 2)
  const mixed = addEstimate(first, p, { ...missing, cost: 7 })
  assert.equal(summarizeUsage([mixed], [p]).total.cost, 7)
  assert.equal(summarizeUsage([mixed], [p]).total.unpriced, 1)
  assert.equal(summarizeUsage([mixed], [p]).repriced, false)
})

test('a feed arriving during generation prices the settled task without counting a second attempt', async t => {
  const { refreshRates } = await import('../src/usage/pricing.ts')
  let usage = emptyUsage
  const guard = enforceLimits(limits, () => usage, value => { usage = value })
  const pending = guard(profile(), payload)
  assert.equal(usage.unpriced, 1)
  t.mock.method(globalThis, 'fetch', async () => Response.json([['openrouter', model, '', 2, 4]]))
  assert.ok(await refreshRates(true))
  pending.settle(true, { input: 500, output: 250 })
  assert.equal(usage.cost, 0.002)
  assert.equal(usage.rounds, 1)
  assert.equal(usage.unpriced, 0)
})
