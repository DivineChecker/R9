import { providers } from '../../server/providers.mjs'
import { uid } from '../shared'
import { CONNECTION_STORE, getSaved, LEGACY_SESSION_KEY, SESSION_KEY, setSaved } from '../store/storage'
import { allModels, normalizeModels, storedModels } from './catalog'
import { apiBase, containsKey, HAS_REV9_ROUTE, initialConnection, providerName } from './connection'
import type { Directory, Profile, Routing, Target } from './types'

export function providerDefaults(provider: string) {
  const preset = providers[provider]
  return {
    label: preset?.name ?? 'Custom', endpoint: preset?.base ?? '',
    format: preset?.format ?? 'openai', useRelay: !!preset && HAS_REV9_ROUTE,
  }
}

export function newProfile(provider: string): Profile {
  return {
    id: uid(), provider, ...providerDefaults(provider), model: '', key: '', remember: false, retries: 3,
    prefs: { list: [], manual: [], hidden: [], model: '' },
  }
}

export function displayName(profile: Profile) {
  const name = providerName(profile)
  return profile.label && profile.label !== name ? name + ' · ' + profile.label : name
}

export const targetKey = ({ id, model }: Target) => JSON.stringify({ id, model })
export const enabled = (profile: Profile) => {
  const hidden = new Set(profile.prefs.hidden)
  return allModels(profile.prefs).filter(row => !hidden.has(row.id))
}
export function routeTarget(directory: Directory, target: Target): Profile {
  const profile = directory.profiles.find(item => item.id === target.id)
  if (!profile || !target.model || !enabled(profile).some(item => item.id === target.model))
    throw new Error('A routed model is disabled or unavailable. Check Connections → Routing.')
  if (!profile.key) throw new Error('Enter a key for ' + displayName(profile) + ' in Connections.')
  return { ...profile, model: target.model }
}
export function removeTargets(routing: Routing, id: string): Routing {
  return {
    roles: Object.fromEntries(Object.entries(routing.roles).filter(([, value]) => value.id !== id)),
    fallbacks: routing.fallbacks.filter(item => item.id !== id),
    ...(routing.agentRoles && {
      agentRoles: Object.fromEntries(Object.entries(routing.agentRoles).filter(([, value]) => value.id !== id)),
    }),
  }
}

// Use the original settings and session keys. A credential is always bound to
// its exact profile and destination. Never spread a runtime profile to disk.
function binding(p: Profile) { return JSON.stringify([p.id, p.provider, apiBase(p)]) }
export function loadDirectory(): Directory {
  const saved = getSaved<Directory & { version: number } | null>(CONNECTION_STORE, null)
  if (saved?.version === 2 && saved.profiles.length) {
    let secrets: Record<string, string> = {}
    try { secrets = JSON.parse(sessionStorage.getItem(SESSION_KEY) || '{}').keys ?? {} } catch { /* blocked */ }
    const profiles = saved.profiles.map(p => {
      const remembered = secrets[binding(p)]
      const builtin = p.provider === 'rev9' && apiBase(p) === providers.rev9.base && (p as Profile & { builtin?: boolean }).builtin
        ? (import.meta.env?.VITE_ANTHROPIC_API_KEY ?? '').trim() : ''
      const prefs = normalizeModels(p.prefs)
      return { ...p, model: prefs.model, key: typeof remembered === 'string' ? remembered : builtin,
        remember: typeof remembered === 'string', prefs }
    })
    return { active: saved.active, profiles, roles: saved.roles, fallbacks: saved.fallbacks, agentRoles: saved.agentRoles }
  }
  const config = initialConnection()
  const prefs = storedModels(apiBase(config), config.model)
  let remember = false
  try {
    const savedKey = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null')
    remember = !!config.key && ((savedKey?.base === apiBase(config) && savedKey.key === config.key) ||
      (config.provider === 'rev9' && config.key === sessionStorage.getItem(LEGACY_SESSION_KEY)))
  } catch { /* blocked */ }
  const profile: Profile = { ...config, model: prefs.model, prefs, id: 'original', label: providerName(config), remember }
  return { active: profile.id, profiles: [profile], roles: {}, fallbacks: [] }
}

export function persistDirectory(directory: Directory) {
  const keys: Record<string, string> = {}
  const profiles = directory.profiles.map(p => {
    if (p.remember && p.key) keys[binding(p)] = p.key
    const { id, label, provider, endpoint, format, model, retries, useRelay, prefs } = p
    const builtin = !!p.key && provider === 'rev9' && p.key === (import.meta.env?.VITE_ANTHROPIC_API_KEY ?? '').trim()
    return { id, label, provider, endpoint, format, model, retries, useRelay, prefs, builtin }
  })
  const data = { version: 2, profiles, active: directory.active, roles: directory.roles, fallbacks: directory.fallbacks, agentRoles: directory.agentRoles }
  let session = true
  try {
    sessionStorage.removeItem(LEGACY_SESSION_KEY)
    if (Object.keys(keys).length) sessionStorage.setItem(SESSION_KEY, JSON.stringify({ version: 2, keys }))
    else sessionStorage.removeItem(SESSION_KEY)
  } catch {
    try { sessionStorage.removeItem(SESSION_KEY) } catch { /* blocked */ }
    session = false
  }
  return { session, local: setSaved(CONNECTION_STORE, data) }
}

export function checkedProfile(profile: Profile, others: Profile[]): Profile {
  const endpoint = apiBase(profile)
  const key = profile.key.trim()
  if (!key || /[\r\n]/.test(key) || key.length > 8192) throw new Error('Enter a single API key.')
  const label = profile.label.trim() || providerName(profile)
  if ([key, ...others.map(p => p.key)].some(k => k && [label, endpoint].some(s => containsKey(s, k))))
    throw new Error('Keep API keys out of names and URLs.')
  if (others.some(p => p.id !== profile.id && p.label === label && p.provider === profile.provider))
    throw new Error('Choose a different connection name for this provider.')
  return { ...profile, endpoint, key, label, useRelay: profile.useRelay && providers[profile.provider]?.base === endpoint }
}
