export const STORAGE = 'rev9-studio-workspace-v1'
export const CONNECTION_STORE = 'rev9-studio-connection'
export const SESSION_KEY = 'rev9-studio-provider-key'
export const LEGACY_SESSION_KEY = 'rev9-studio-api-key'
export const CHAT_OPTIONS_KEY = 'rev9-studio-chat-options'
export const modelStorageKey = (base: string) => 'rev9-studio-models:' + base

export function getSaved<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') as T ?? fallback }
  catch { return fallback }
}

export function setSaved(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true }
  catch { return false }
}
