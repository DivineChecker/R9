import { account } from '../store/storage'
import { create } from 'zustand'
import { prepareWorkspaceCopy, terminalBase } from '../terminal/workspace'
import { redact } from '../workspace/exports'
import { startExecution, terminal, useWorkspace } from '../store/state'
import type { Approval, ToolBlock } from '../agent/types'

export type Server = { temporary?: boolean; alias: string; user: string; host: string; port: number; id: string; publicKey: string }
export type Tab = { id: string; origin: string }
type Control = { ref: number; label: string; kind: string; options?: string[] }
type Page = { snapshot: string; title: string; text: string; controls: Control[] }
export const useAccess = create<{ ssh?: Server; tab?: Tab; freestyle?: string }>(() => ({}))
export const serverName = (s: Server) => s.alias + ' · ' + s.user + '@' + s.host + ':' + s.port

export function sshRequest<T>(path: 'list' | 'run' | 'probe' | 'connect' | 'disconnect', body: object, signal?: AbortSignal) {
  return remoteRequest<T>('/ssh/' + path, body, signal)
}
export async function remoteRequest<T>(path: string, body: object, signal?: AbortSignal): Promise<T> {
  const res = await fetch(terminalBase + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Rev9-Account': account }, body: JSON.stringify(body),
    signal, keepalive: path === '/ssh/disconnect', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
  })
  if (!res.headers.get('content-type')?.includes('application/json')) throw Error('Open the private Studio deployment to run remote commands.')
  const data = await res.json()
  if ((res.status === 410 || res.status === 401) && path === '/ssh/run' && 'id' in body && body.id === useAccess.getState().ssh?.id)
    detachTemporary()
  if (!res.ok) throw Error(data?.error || 'Remote request failed.')
  return data
}

export const sshApproval: Approval = { kind: 'ssh', title: 'Connect SSH server', description: '', detail: '', confirm: 'Connect' }

export function needsSSH(task: string) {
  if (/^\s*(how|what|why|explain|show me how|write (a |an )?(guide|script)|do not|don't)\b/i.test(task)) return false
  return /\b(vps|ssh|remote server)\b/i.test(task) &&
    /\b(install|deploy|set ?up|configure|connect|log ?in|restart|upgrade|check|run|ssh (into|to))\b/i.test(task)
}

export function detachTemporary() {
  if (useAccess.getState().ssh?.temporary) useAccess.setState({ ssh: undefined })
}
useAccess.subscribe(({ ssh }, prev) => {
  if (prev.ssh?.temporary && prev.ssh.id !== ssh?.id)
    void sshRequest('disconnect', { id: prev.ssh.id }).catch(() => {})
})
if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('pagehide', detachTemporary)

export function tabRequest<T>(request: object, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const nonce = crypto.randomUUID()
    const timeout = setTimeout(() => fail('Tab bridge unavailable. Check the shared tab and extension.'), 5000)
    function cleanup() {
      clearTimeout(timeout)
      window.removeEventListener('message', reply)
      signal?.removeEventListener('abort', abort)
    }
    function fail(message: string) { cleanup(); reject(Error(message)) }
    function abort() { fail('Tab request canceled.') }
    function reply(event: MessageEvent) {
      if (event.source !== window || event.origin !== location.origin || event.data?.nonce !== nonce ||
          event.data.kind !== 'rev9-tab-reply') return
      const result = event.data.result
      if (!result || result.error) return fail(result?.error || 'Tab unavailable.')
      cleanup()
      resolve(result)
    }
    window.addEventListener('message', reply)
    signal?.addEventListener('abort', abort, { once: true })
    window.postMessage({ kind: 'rev9-tab-request', nonce, request }, location.origin)
  })
}

export const remoteNames = ['runSSH', 'browserTab']
export function checkName(name: string) {
  return name === 'runSSH' ? 'Remote SSH check' : 'Shared tab check'
}
export function isCheck(call: ToolBlock) {
  return call.name === 'runSSH' ? call.input.check === true :
    call.input.action === 'inspect' && typeof call.input.expect === 'string' && !!call.input.expect.trim()
}

export function createAccessSession(signal: AbortSignal, keys: string[], io = { sshRequest, tabRequest, remoteRequest }) {
  const { tab, freestyle } = useAccess.getState()
  let ssh = useAccess.getState().ssh
  let requested = false
  let page: Page | undefined
  const clean = (value: string) => redact(value, keys).replace(/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '')
  function plain(value: unknown, size: number) {
    if (typeof value !== 'string' || value.length > size || !value.trim() || value !== clean(value))
      throw Error('Use short, plain text without credentials or control characters.')
    return value
  }
  type Confirm = (request: Approval) => Promise<void>
  async function share(detail: string, confirm: Confirm) {
    if (!detail.trim()) return
    await confirm({ title: 'Share this result with the model?', detail, confirm: 'Share result',
      description: 'Review the entire output for private data. It will be available to the task’s model providers. Denying cannot undo an action.' })
    signal.throwIfAborted()
  }
  async function run(call: ToolBlock, confirm: Confirm) {
    const { input } = call
    signal.throwIfAborted()
    if (call.name === 'runFreestyle') {
      const saved = useWorkspace.getState().files
      function checkTarget() {
        signal.throwIfAborted()
        if (!freestyle || freestyle !== useAccess.getState().freestyle) throw Error('Freestyle detached.')
        if (saved !== useWorkspace.getState().files) throw Error('Workspace changed. Rerun the check on the latest files.')
      }
      checkTarget()
      const command = plain(input.command, 12000)
      const paths = input.paths ?? []
      if (!Array.isArray(paths) || paths.length > 300 || paths.some(p => typeof p !== 'string' || !Object.hasOwn(saved, p)))
        throw Error('Select existing saved files by exact path.')
      const copy = paths.length ? prepareWorkspaceCopy(Object.fromEntries(paths.map(p => [p, saved[p]])), keys) : { files: [], filtered: 0 }
      const { files } = copy
      if (copy.filtered || files.length !== paths.length) throw Error('Remove duplicate, sensitive or excluded files from this request.')
      await confirm({ title: 'Run in Freestyle?', confirm: 'Run in cloud',
        description: 'Send this command and the listed saved files to a temporary Linux VM. Internet access is blocked. Compute may incur charges. The VM is deleted after 60 seconds idle.',
        detail: command + '\n\n' + (files.length ? 'Saved files\n' + files.map(f => f.path).join('\n') : 'No files'), danger: true })
      checkTarget()
      startExecution()
      terminal('Freestyle · Running approved command', 'meta')
      const controller = new AbortController()
      const unsub = useAccess.subscribe(state => { if (state.freestyle !== freestyle) controller.abort() })
      try {
        const { code, output } = await io.remoteRequest<{ code: number; output: string }>('/freestyle/run',
          { attachment: freestyle, command, files }, AbortSignal.any([controller.signal, signal]))
        checkTarget()
        terminal('Freestyle · Exit ' + code + ' · Shuts down after 60 seconds idle', code === 0 ? 'ok' : 'stderr')
        const safe = clean(output).slice(0, 14000)
        await share(safe, confirm)
        checkTarget()
        if (safe) terminal(safe, code === 0 ? 'stdout' : 'stderr')
        return { text: JSON.stringify({ exit: code, untrustedOutput: safe, truncated: output.length > 14000 }), error: code !== 0 }
      } finally { unsub() }
    }
    if (call.name === 'requestSSH' || call.name === 'runSSH') {
      if (!ssh && account === 'owner' && !requested) {
        requested = true
        await confirm(sshApproval)
        signal.throwIfAborted()
        ssh = useAccess.getState().ssh
      }
      if (!ssh || ssh !== useAccess.getState().ssh) throw Error('SSH is disconnected. Respect the user’s choice and do not request credentials in chat.')
      if (call.name === 'requestSSH') return { text: 'SSH attached. Use runSSH to inspect the system.', error: false }
      const command = plain(input.command, 12000)
      const label = ssh.temporary ? ssh.alias : serverName(ssh)
      const check = isCheck(call)
      await confirm({ title: check ? 'Run SSH verification?' : 'Run remote command?', confirm: 'Run on ' + ssh.alias,
        description: 'Main agent · ' + serverName(ssh) + '. Runs outside the sandbox. Review the entire command. Workspace Revert cannot undo it.',
        detail: command, danger: true })
      signal.throwIfAborted()
      if (ssh !== useAccess.getState().ssh) throw Error('Server disconnected.')
      startExecution()
      terminal('SSH · ' + label + ' · Running approved command', 'meta')
      const { code, output } = await io.sshRequest<{ code: number; output: string }>('run', { id: ssh.id, command }, signal)
      signal.throwIfAborted()
      const safe = clean(output).slice(0, 14000)
      if (ssh !== useAccess.getState().ssh) throw Error('Server detached. Check the outcome manually.')
      terminal('SSH · ' + label + ' · Exit ' + code, code === 0 ? 'ok' : 'stderr')
      await share(safe, confirm)
      if (ssh !== useAccess.getState().ssh) throw Error('Server detached. Check the outcome manually.')
      if (safe) terminal(safe, code === 0 ? 'stdout' : 'stderr')
      return { text: JSON.stringify({ exit: code, untrustedOutput: safe, truncated: output.length > 14000 }), error: code !== 0 }
    }
    if (!tab || tab !== useAccess.getState().tab) throw Error('Attach a website in Terminal → Browser before starting a task.')
    const action = plain(input.action, 12)
    if (action === 'inspect') {
      page = undefined
      const offset = Number.isSafeInteger(input.offset) ? Number(input.offset) : 0
      const controlOffset = Number.isSafeInteger(input.controlOffset) ? Math.min(2000, Math.max(0, Number(input.controlOffset))) : 0
      const expected = input.expect === undefined ? '' : plain(input.expect, 180)
      const read = await io.tabRequest<Page>({ id: tab.id, action, offset, controlOffset }, signal)
      signal.throwIfAborted()
      if (tab !== useAccess.getState().tab) throw Error('Tab disconnected.')
      const text = clean(read.text)
      const matched = !expected || text.includes(expected)
      const controls: Control[] = []
      let length = 0
      for (const control of read.controls) {
        const safe = { ...control, label: clean(control.label), options: control.options?.map(clean) }
        length += JSON.stringify(safe).length
        if (length > 10000) break
        controls.push(safe)
      }
      const result = JSON.stringify({ title: clean(read.title), untrustedText: text, matched: expected ? matched : undefined,
        controls, nextControlOffset: controls.length < read.controls.length || controls.length === 70 ? controlOffset + controls.length : undefined })
      await share(tab.origin + '\n' + result, confirm)
      if (tab !== useAccess.getState().tab) throw Error('Tab disconnected.')
      page = { ...read, controls: read.controls.slice(0, controls.length) }
      return { text: result, error: !matched }
    }
    const current = page
    if (!current || !['click','fill','select','scroll','navigate'].includes(action)) throw Error('Inspect the tab before each action.')
    const control = current.controls.find(c => c.ref === input.ref && c.kind === action)
    if (action !== 'scroll' && action !== 'navigate' && !control) throw Error('Choose an available control of the right type.')
    const value = action === 'click' ? '' : plain(input.value, 1600)
    if (action === 'navigate') {
      const dest = new URL(value, tab.origin)
      if (!value.startsWith('/') || dest.origin !== tab.origin || dest.username || dest.password || dest.href !== tab.origin + value)
        throw Error('Use a path beginning with / on the attached website.')
    }
    if (action === 'select' && !control?.options?.includes(value)) throw Error('Select a listed option.')
    if (action === 'scroll' && !['up','down'].includes(value)) throw Error('Scroll up or down.')
    if (control && clean(control.label) !== control.label) throw Error('Handle sensitive controls manually.')
    await confirm({ title: 'Allow browser action?', confirm: 'Allow once', danger: true,
      description: 'Main agent · ' + tab.origin + '. Actions use your signed-in account. Review the site before approving.',
      detail: JSON.stringify({ action, control: control?.label, value: value || undefined }, null, 2) })
    signal.throwIfAborted()
    if (tab !== useAccess.getState().tab) throw Error('Tab disconnected.')
    page = undefined
    await io.tabRequest({ id: tab.id, action, ref: control?.ref ?? 0, value, snapshot: current.snapshot }, signal)
    return { text: 'Action dispatched. Inspect again to verify what changed.', error: false }
  }
  return { run }
}
