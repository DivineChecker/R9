// The private relay injects a validated opaque account ID before modules load.
// Standalone builds and the original owner retain the existing storage keys.
export const account = typeof document === 'undefined' ? '' : document.querySelector<HTMLMetaElement>('meta[name="rev9-account"]')?.content ?? ''
export const accountKey = (key: string) => account && account !== 'owner' ? 'rev9:' + account + ':' + key : key

export const STORAGE = accountKey('rev9-studio-workspace-v1')
export const CONNECTION_STORE = 'rev9-studio-connection'
export const SESSION_KEY = accountKey('rev9-studio-provider-key')
export const LEGACY_SESSION_KEY = accountKey('rev9-studio-api-key')
export const CHAT_OPTIONS_KEY = 'rev9-studio-chat-options'
export const modelStorageKey = (base: string) => 'rev9-studio-models:' + base

export function getSaved<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(accountKey(key)) ?? 'null') as T ?? fallback }
  catch { return fallback }
}

export function setSaved(key: string, value: unknown) {
  try { localStorage.setItem(accountKey(key), JSON.stringify(value)); return true }
  catch { return false }
}
