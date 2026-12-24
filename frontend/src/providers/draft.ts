import { apiBase } from './connection'
import { providerDefaults } from './directory'
import type { Profile } from './types'

type Preset = Pick<Profile, 'label' | 'endpoint' | 'format' | 'useRelay'>
export type ConnectionEdits = Partial<Preset & Pick<Profile, 'provider' | 'key' | 'remember' | 'retries'>>

function destination(profile: Profile) {
  if (!profile.endpoint.trim()) return ''
  try { return apiBase(profile) } catch { return '' } // Allow incomplete URLs while typing.
}

export function connectionDraft(profile: Profile) {
  const preset = providerDefaults(profile.provider)
  const overrides: Partial<Preset> = {}
  if (profile.endpoint !== preset.endpoint) overrides.endpoint = profile.endpoint
  if (profile.label !== preset.label) overrides.label = profile.label
  if (profile.format !== preset.format) overrides.format = profile.format
  if (profile.useRelay !== preset.useRelay) overrides.useRelay = profile.useRelay
  return { profile, overrides, keyBase: profile.key ? destination(profile) : '' }
}

export type ConnectionDraft = ReturnType<typeof connectionDraft>

export function updateDraft(draft: ConnectionDraft, edits: ConnectionEdits): ConnectionDraft {
  const { provider, key, remember, retries, ...fields } = edits
  const overrides = { ...draft.overrides, ...fields }
  const preset = provider ? providerDefaults(provider) : {}
  const profile = { ...draft.profile, ...preset, ...overrides, ...edits }
  const keyBase = key === undefined ? draft.keyBase : destination(profile)
  return { profile, overrides, keyBase }
}

// Only the normalized destination may be confirmed. Never send a carried key
// to a new base just because the user edited a preset or pasted a different URL.
export function keyTransfer(draft: ConnectionDraft, profiles: Profile[]) {
  const key = draft.profile.key.trim()
  const base = destination(draft.profile)
  if (!key || !base) return ''
  const known = profiles.filter(profile => profile.key === key)
  const changed = known.length ? !known.some(profile => destination(profile) === base) :
    draft.keyBase && draft.keyBase !== base
  return changed ? base : ''
}
