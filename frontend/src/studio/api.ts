import { useAuth } from '@clerk/react'
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'

export const BASE = import.meta.env.REACT_APP_BACKEND_URL + '/api'
export type Api = ReturnType<typeof useApi>
export type Me = {
  user_id: string; email: string; name: string; role: 'admin' | 'member'; status: 'active' | 'waiting' | 'suspended'; needs_owner: boolean
  memory: { enabled: boolean; items: { id: string; text: string }[] }
  limits: Record<string, number>; usage: { minutes: number; tokens: number }; connections: number
  search: string | null
  computers: { cloud: boolean; server: boolean }
}
export type Check = { name: string; viewport: 'desktop' | 'phone'; ok: boolean; shot_id: string; at: string }
export type Run = {
  id: string; kind: 'build' | 'ask'; status: string; stage: string; partial: string; reason: string; prompt: string; summary: string
  problems: string[]; checks: Check[]; seconds: number; tokens: number; steps: number; created_at: string; version?: number
  plan: { title: string; summary: string; steps: string[]; checks: string[] } | null
}
export type StudioEvent = { seq: number; type: string; text: string; detail: string; at: string; run_id?: string; shot_id?: string; status?: string }
export type Version = { id: string; number: number; sha: string; label: string; status: string; created_at: string; run_id: string }
export type Publication = { status: string; url: string; error: string; current: string | null; releases: { sha: string; number: number; label: string; at: string }[] }
export type Project = { id: string; name: string; driver: 'cloud' | 'local'; preview_url?: string; app_running?: boolean; updated_at: string; secret_names: string[]; run_status?: string; live_url?: string }
export type ProjectState = { project: Project; events: StudioEvent[]; run: Run | null; publication: Publication | null; versions: Version[] }
export type Connection = { id: string; provider: string; name: string; model: string; models: string[]; vision: boolean; storage: 'server' | 'tab' }

export const ACTIVE = ['planning', 'running']
export const messageOf = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong.'

function detailOf(body: unknown, status: number) {
  const detail = (body as { detail?: unknown })?.detail
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail)) return detail.map(item => `${item.loc?.at(-1) ?? 'Input'}: ${item.msg}`).join('. ')
  return `The request failed (${status}). Try again.`
}

export function useApi() {
  const { getToken } = useAuth()
  const send = useCallback(async (path: string, method = 'GET', body?: unknown) => {
    const form = body instanceof FormData
    let response: Response
    try {
      response = await fetch(BASE + path, {
        method, body: form ? body : body === undefined ? undefined : JSON.stringify(body),
        headers: { Authorization: 'Bearer ' + await getToken(), ...(body === undefined || form ? {} : { 'Content-Type': 'application/json' }) },
      })
    } catch { throw new Error('Rev9 Studio could not be reached. Check your connection.') }
    if (!response.ok) throw new Error(detailOf(await response.json().catch(() => null), response.status))
    return response
  }, [getToken])
  return useMemo(() => ({
    get: async <T,>(path: string) => await (await send(path)).json() as T,
    send: async <T = { ok: boolean }>(method: string, path: string, body?: unknown) => await (await send(path, method, body)).json() as T,
    blob: async (path: string) => (await send(path)).blob(),
  }), [send])
}

type Session = { me: Me; refresh: () => Promise<void>; notify: (text: string) => void }
export const SessionContext = createContext<Session | null>(null)
export const useSession = () => useContext(SessionContext)!

/** Runs one action at a time and reports its error through the toast. */
export function useAction() {
  const { notify } = useSession()
  const [busy, setBusy] = useState('')
  const act = useCallback(async (name: string, work: () => Promise<unknown>) => {
    setBusy(name)
    try { await work(); return true } catch (error) { notify(messageOf(error)); return false } finally { setBusy('') }
  }, [notify])
  return { busy, act }
}

const TAB_KEYS = 'rev9-tab-keys'
export const tabKeys = (): Record<string, string> => { try { return JSON.parse(sessionStorage.getItem(TAB_KEYS) ?? '{}') } catch { return {} } }
export function saveTabKey(id: string, key: string) { sessionStorage.setItem(TAB_KEYS, JSON.stringify({ ...tabKeys(), [id]: key })) }

/** Keys the customer chose not to store are lent to the server only while this tab is open. */
export function useTabKeys(api: Api, active: boolean) {
  useEffect(() => {
    if (!active) return
    const lend = () => { for (const [id, key] of Object.entries(tabKeys())) void api.send('POST', `/connections/${id}/tab-key`, { key }).catch(() => undefined) }
    lend()
    const timer = setInterval(lend, 30000)
    return () => clearInterval(timer)
  }, [api, active])
}

export function worked(seconds: number) {
  const minutes = Math.max(1, Math.round(seconds / 60))
  return minutes < 60 ? minutes + ' min' : `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

export function ago(value: string) {
  const minutes = Math.round((Date.now() - Date.parse(value)) / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return minutes + ' min ago'
  if (minutes < 1440) return Math.round(minutes / 60) + ' h ago'
  return new Date(value).toLocaleDateString()
}
