import { getSaved, modelStorageKey } from '../store/storage'
import { containsKey } from './connection'
import { catalogPrice } from '../usage/pricing'
import { catalogLimits } from './limits'
import { apiRequest } from './request'
import type { Connection, ModelInfo, ModelPrefs } from './types'

export async function discoverModels(config: Connection, signal: AbortSignal) {
  const models = new Map<string, ModelInfo>()
  const pages = new Set<string>()
  let route = 'models'
  while (route) {
    if (pages.has(route) || pages.size >= 100) throw new Error('The provider returned an invalid pagination sequence.')
    pages.add(route)
    const response = await apiRequest(config, route, signal)
    const body = await response.json()
    const entries = Array.isArray(body) ? body : body?.data ?? body?.models
    if (!Array.isArray(entries)) throw new Error('No model list was returned. Check the base URL or add a model ID manually.')
    for (const item of entries) {
      let id = typeof item === 'string' ? item : item?.id ?? item?.name
      if (typeof id !== 'string' || !id.trim() || containsKey(id.trim(), config.key)) continue
      id = id.trim()
      if (config.provider === 'gemini') id = id.replace(/^models\//, '')
      const label = item?.display_name ?? item?.displayName ?? item?.name
      const name = typeof label === 'string' && label !== id && !containsKey(label, config.key) ? label : undefined
      const price = catalogPrice(item?.pricing)
      models.set(id, { id, name, ...catalogLimits(item), ...(price ? { price } : {}) })
    }
    route = ''
    const cursor = body.nextPageToken || body.next_cursor || (body.has_more && (body.last_id || entries.at(-1)?.id))
    if (cursor) {
      if (containsKey(String(cursor), config.key)) throw new Error('Invalid model catalog cursor.')
      const field = body.nextPageToken ? 'pageToken' : body.next_cursor ? 'cursor' : config.format === 'anthropic' ? 'after_id' : 'after'
      route = 'models?' + new URLSearchParams({ [field]: String(cursor) })
    } else if (body.has_more) throw new Error('The provider omitted the next model page cursor.')
  }
  if (!models.size) throw new Error('No models are available for this key. You can still enter a model ID.')
  return [...models.values()].sort((a, b) => a.id.localeCompare(b.id))
}

export function storedModels(base: string, fallback = ''): ModelPrefs {
  return getSaved<ModelPrefs>(modelStorageKey(base), { list: [], manual: [], hidden: [], model: fallback })
}

export function allModels(prefs: ModelPrefs) {
  const models = [...prefs.list]
  const ids = new Set(models.map(model => model.id))
  for (const id of prefs.manual) if (!ids.has(id)) models.push({ id })
  if (!models.length && prefs.model) models.push({ id: prefs.model })
  return models
}

export function normalizeModels(prefs: ModelPrefs) {
  const hidden = new Set(prefs.hidden)
  const enabled = allModels(prefs).filter(item => !hidden.has(item.id))
  const model = enabled.some(item => item.id === prefs.model) ? prefs.model : enabled[0]?.id ?? ''
  return { ...prefs, model }
}
