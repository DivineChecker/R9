import { useEffect, useRef, useState } from 'react'
import { messageOf } from '../shared'
import { discoverModels, normalizeModels } from './catalog'
import { apiBase, containsKey } from './connection'
import { loadDirectory, persistDirectory, removeTargets } from './directory'
import { selected } from './router'
import type { CatalogStatus, Directory, ModelPrefs, Profile, Routing } from './types'

export function useConnections(notify: (message: string) => void) {
  const [directory, setDirectory] = useState(loadDirectory)
  const latest = useRef(directory)
  const consent = useRef(new Set<string>())
  const requests = useRef(new Map<string, AbortController>())
  const [status, setStatus] = useState<Record<string, CatalogStatus>>({})
  const active = selected(directory)

  function commit(next: Directory) {
    latest.current = next
    setDirectory(next)
    const saved = persistDirectory(next)
    if (!saved.session) {
      latest.current = { ...next, profiles: next.profiles.map(p => ({ ...p, remember: false })) }
      setDirectory(latest.current)
    }
    if (!saved.local) notify('Storage full. Changes will last only until reload.')
    else if (!saved.session) notify('Session storage unavailable. Keys are in memory only.')
  }
  function change(id: string, value: ModelPrefs, activate = false) {
    const prev = latest.current
    const prefs = normalizeModels(value)
    const keys = prev.profiles.map(p => p.key).filter(Boolean)
    if ([prefs.model, ...prefs.manual, ...prefs.hidden, ...(prefs.pinned ?? []), ...prefs.list.flatMap(m => [m.id, m.name ?? ''])].some(field => keys.some(key => containsKey(field, key)))) {
      notify('Model details cannot contain API keys.')
      return
    }
    commit({ ...prev, active: activate ? id : prev.active, profiles: prev.profiles.map(p =>
      p.id === id ? { ...p, prefs, model: prefs.model } : p) })
  }

  async function refresh(profile: Profile) {
    if (!profile.key) return
    const id = profile.id
    requests.current.get(id)?.abort()
    const controller = new AbortController()
    requests.current.set(id, controller)
    setStatus(prev => ({ ...prev, [id]: { loading: true, error: '' } }))
    try {
      const list = await discoverModels(profile, controller.signal)
      const prefs = latest.current.profiles.find(item => item.id === id)?.prefs
      if (controller.signal.aborted || !prefs) return
      const first = list.find(item => /(^|\/)(gpt-|claude-|gemini-|deepseek-|mistral-|grok-)/i.test(item.id) &&
        !/audio|image|embedding|realtime|transcri|tts|moderation/i.test(item.id))
      const keep = prefs.manual.includes(prefs.model) || list.some(item => item.id === prefs.model)
      change(id, { ...prefs, list, model: keep ? prefs.model : first?.id ?? '' })
      setStatus(prev => ({ ...prev, [id]: { loading: false, error: '', fetched: Date.now() } }))
    } catch (error) {
      if (controller.signal.aborted) return
      const detail = error instanceof SyntaxError ? 'The models endpoint did not return JSON.' : messageOf(error)
      setStatus(prev => ({ ...prev, [id]: { loading: false, error: detail } }))
    } finally {
      if (requests.current.get(id) === controller) requests.current.delete(id)
    }
  }
  function refreshStale() {
    for (const p of latest.current.profiles) if (!requests.current.has(p.id) &&
      Date.now() - (status[p.id]?.fetched ?? 0) > 300000) void refresh(p)
  }
  useEffect(() => {
    refreshStale()
    return () => { for (const request of requests.current.values()) request.abort() }
  }, [])

  function upsert(profile: Profile) {
    const prev = latest.current
    const old = prev.profiles.find(p => p.id === profile.id)
    const reset = old && (old.provider !== profile.provider || apiBase(old) !== apiBase(profile))
    if (old && !reset) profile = { ...profile, model: old.model, prefs: old.prefs }
    if (reset) profile = { ...profile, model: '', prefs: { list: [], manual: [], model: '', hidden: [] } }
    if (!old || reset || profile.key !== old.key || profile.format !== old.format || profile.useRelay !== old.useRelay)
      consent.current.delete(profile.id)
    requests.current.get(profile.id)?.abort()
    const profiles = old ? prev.profiles.map(p => p.id === profile.id ? profile : p) : [...prev.profiles, profile]
    commit({ ...prev, ...(reset && removeTargets(prev, profile.id)), profiles,
      active: !selected(prev).key && profile.key ? profile.id : prev.active })
    if (profile.key) void refresh(profile)
    else setStatus(prior => ({ ...prior, [profile.id]: { loading: false, error: '' } }))
  }
  function remove(id: string) {
    const prev = latest.current
    const profiles = prev.profiles.filter(p => p.id !== id)
    if (!profiles.length) return
    consent.current.delete(id)
    requests.current.get(id)?.abort()
    commit({ ...removeTargets(prev, id), profiles, active: prev.active === id ? profiles[0].id : prev.active })
  }
  function route(routing: Routing) { commit({ ...latest.current, ...routing }) }
  return { directory, active, consent: consent.current, change, status, refresh, refreshStale, upsert, remove, route }
}

export type Connections = ReturnType<typeof useConnections>
