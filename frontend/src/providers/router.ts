import type { OnProgress } from './progress'
import type { Meter } from '../usage/ledger'
import type { BeforeSend } from '../agent/budget'
import type { Approve } from '../agent/types'
import { apiBase, viaRelay } from './connection'
import { displayName, routeTarget, targetKey } from './directory'
import { compactionWindow } from './limits'
import { contextRejection, recoverPayload } from './recovery'
import { ProviderError } from './errors'
import { sendMessage } from './messages'
import type { Payload } from './adapters/shared'
import type { Directory, Profile, Role, Target } from './types'

export type Route = Role | 'chat'
export function selected(directory: Directory) {
  return directory.profiles.find(p => p.id === directory.active) ?? directory.profiles[0]
}
export function primary(directory: Directory, role: Route) {
  return role === 'chat' ? selected(directory) : directory.roles[role] ?? selected(directory)
}

function delay(ms: number, signal: AbortSignal) {
  signal.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal.reason) }
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, ms)
    signal.addEventListener('abort', abort, { once: true })
  })
}

export class ConsentDenied extends Error {}
export function createRouter(directory: Directory, approved: Set<string>, approve: Approve, signal: AbortSignal,
  report: (message: string) => void, send = sendMessage, wait = delay, beforeSend?: BeforeSend,
  scoped?: { target: Target; agent: string; consents: Map<string, Promise<void>> },
  progress?: OnProgress) {
  const current = new Map<Route, Target>()
  async function consent(profile: Profile, role: Route, fallback: boolean) {
    signal.throwIfAborted()
    if (approved.has(profile.id)) return
    const existing = scoped?.consents.get(profile.id)
    if (existing) return existing
    const purpose = (fallback ? 'Fallback · ' : '') + role
    const ask = async () => {
      const allowed = await approve({
        kind: 'provider', providerId: profile.id,
        title: 'Connect to ' + displayName(profile),
        description: 'Send prompts, chat history, notes, relevant files and tool results across models and roles until reload or connection changes.',
        detail: purpose + ' · ' + profile.model + '\n' + apiBase(profile) + (viaRelay(profile) ? '\nVia workspace relay' : '\nDirect browser connection'),
        confirm: 'Allow & send',
      }, signal)
      signal.throwIfAborted()
      if (!allowed) throw new ConsentDenied('Sharing declined. No request was sent to ' + displayName(profile) + '.')
      approved.add(profile.id)
    }
    const pending = ask()
    scoped?.consents.set(profile.id, pending)
    try { await pending }
    finally { scoped?.consents.delete(profile.id) }
  }

  async function request(role: Route, payload: Payload, onText: (delta: string) => void = () => {}, rollback = () => {}) {
    const order = [scoped?.target ?? primary(directory, role), ...directory.fallbacks]
    const unique = order.filter((p, i) => order.findIndex(other => targetKey(other) === targetKey(p)) === i)
    const start = unique.findIndex(item => targetKey(item) === targetKey(current.get(role) ?? unique[0]))
    let retried = false
    let recovered = false
    for (let index = start; index < unique.length; index++) {
      signal.throwIfAborted()
      const config = routeTarget(directory, unique[index])
      await consent(config, role, index !== 0)
      signal.throwIfAborted()
      report(role + ' · ' + displayName(config) + ' · ' + config.model)
      const attempt = beforeSend?.(config, payload, scoped?.agent)
      let completed = false
      let streamed = false
      let meter: Meter = {}
      try {
        const result = await send(config, attempt?.payload ?? payload, signal, delta => { streamed = true; onText(delta) }, value => { meter = value }, progress)
        completed = true
        if (attempt && meter.output === undefined)
          meter.estimatedOutput = Math.ceil(new TextEncoder().encode(JSON.stringify(result.replay.message)).length / 3)
        signal.throwIfAborted()
        current.set(role, config)
        return result
      } catch (error) {
        // Chromium rejects the pending fetch just before pagehide. Let that
        // event save the run before a network error can settle it as failed.
        if (!signal.aborted && !(error instanceof ProviderError) && typeof window !== 'undefined')
          await new Promise(resolve => setTimeout(resolve, 0))
        signal.throwIfAborted()
        if (!recovered && !streamed && contextRejection(error)) {
          recovered = true
          rollback()
          payload = recoverPayload(attempt?.payload ?? payload)
          if (error instanceof ProviderError && error.status && !Object.keys(meter).length) meter = { input: 0, output: 0 }
          report('Context limit reached · Retrying once with a shorter history')
          index--
          continue
        }
        if (!(error instanceof ProviderError) || !error.retryable) throw error
        const retry = index + 1 >= unique.length
        if (retry && (!scoped || error.status !== 429 || retried)) throw error
        rollback()
        const ms = Math.max(Math.min(8000, 500 * 2 ** (index - start)), error.retryAfter)
        if (ms > 120000) throw new Error('Provider requested more than two minutes of backoff. Try again later.')
        report('HTTP ' + error.status + ' · Waiting ' + ms / 1000 + 's before ' + (retry ? 'retry' : 'fallback'))
        await wait(ms, signal)
        if (retry) { retried = true; index-- }
      } finally { attempt?.settle(completed, meter) }
    }
    throw new Error('No route available.')
  }

  function contextLimit(role: Route) {
    const target = current.get(role) ?? scoped?.target ?? primary(directory, role)
    const profile = directory.profiles.find(item => item.id === target.id) ?? selected(directory)
    return compactionWindow({ ...profile, model: target.model })
  }
  return { request, contextLimit, planner: !!directory.roles.planner, retries: directory.profiles.find(p => p.id === primary(directory, 'coder').id)?.retries ?? selected(directory).retries }
}
export type Router = ReturnType<typeof createRouter>
