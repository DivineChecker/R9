import { setTimeout as wait } from 'node:timers/promises'
import { gzipSync } from 'node:zlib'

const idleMs = 60_000
const quote = text => "'" + text.replaceAll("'", "'\\''") + "'"

// Only validated files reach this function. Data travels on stdin, never as
// command-line arguments. Each invocation sees a fresh working directory.
function execution(command, files) {
  const lines = ['set -eu', 'umask 077', 'dir=$(mktemp -d)', 'cd "$dir"']
  for (const { path, data } of files) {
    const name = './' + path
    lines.push('mkdir -p ' + quote(name.slice(0, name.lastIndexOf('/'))),
      'base64 -d > ' + quote(name) + " <<'REV9_END'", data, 'REV9_END')
  }
  lines.push('exec sh -c ' + quote(command) + ' </dev/null')
  const input = gzipSync(lines.join('\n') + '\n')
  if (input.length > 1024 * 1024) throw Error('Select fewer files for Freestyle (1 MiB compressed limit).')
  return { command: 'set -e; script=$(mktemp); gzip -dc > "$script"; exec sh "$script"', stdin: input.toString('base64'), timeoutMs: 270000 }
}

export function makeFreestyle({ key, snapshotId, request = fetch, clock = Date.now }) {
  if (!key) return
  let current
  let busy = false

  async function api(method, path, data, signal, timeout = 10000) {
    const deadline = AbortSignal.timeout(timeout)
    const options = {
      redirect: 'error', signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      headers: { Authorization: 'Bearer ' + key },
    }
    const background = path.endsWith('/exec-await') ? { 'x-freestyle-background-after-secs': '5' } : {}
    let response = await request('https://api.freestyle.sh/v5/vms' + path, {
      ...options, method, headers: { ...options.headers, 'Content-Type': 'application/json', ...background },
      body: data && JSON.stringify(data),
    })
    if (response.status === 202 && method !== 'DELETE') {
      // Poll the same API origin. Never replay the command or follow a supplied URL with the key.
      const id = response.headers.get('x-freestyle-background-request-id') || (await response.clone().json()).requestId
      if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(id)) throw Error('Missing Freestyle request ID.')
      while (response.status === 202) {
        await response.body?.cancel()
        await wait(2000, undefined, { signal: options.signal })
        response = await request('https://api.freestyle.sh/v5/background-requests/' + id, { ...options, method: 'GET' })
      }
    }
    if (method === 'DELETE' && response.status === 404) return
    if (!response.ok) {
      await response.body?.cancel()
      throw Error('Freestyle returned HTTP ' + response.status + '. Check the server key, snapshot and quota.')
    }
    if (method === 'DELETE' || (method === 'PATCH' && response.status === 204)) { await response.body?.cancel(); return }
    const chunks = []
    let bytes = 0
    for await (const part of response.body) {
      if ((bytes += part.length) > 1024 * 1024) throw Error('Freestyle output exceeded 1 MiB. Limit the command output.')
      chunks.push(part)
    }
    return JSON.parse(Buffer.concat(chunks).toString())
  }

  async function dispose(vm) {
    if (!vm || vm !== current) return
    clearTimeout(vm.timer)
    current = undefined
    // Provider TTL is a fallback for lost responses, relay exits and failed deletes.
    try { await api('DELETE', vm.path) } catch { /* expires automatically */ }
  }

  async function renew(vm, signal) {
    // Freestyle uses age from creation, not a duration from this PATCH.
    const ttlSeconds = Math.ceil((clock() + idleMs - vm.created) / 1000)
    await api('PATCH', vm.path, { ttlSeconds }, signal)
  }

  async function run(scope, command, files, signal) {
    if (busy) throw Error('A Freestyle command is already running.')
    if (typeof command !== 'string' || !command.trim() || command.length > 12000 || command.includes('\0'))
      throw Error('Invalid Freestyle command.')
    const body = execution(command, files)
    signal.throwIfAborted()
    busy = true
    let refresh
    let pending
    const lease = new AbortController()
    const active = AbortSignal.any([lease.signal, signal])
    try {
      if (current && (current.scope !== scope || current.until <= clock())) await dispose(current)
      if (!current) {
        active.throwIfAborted()
        const data = await api('POST', '', {
          displayName: 'Rev9 temporary sandbox', firewall: { rules: [] },
          ttlSeconds: 60, automaticRestart: false, ...(snapshotId ? { snapshotId } : {}),
        }, active, 40000)
        if (typeof data.id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(data.id)) throw Error('Invalid Freestyle VM identifier.')
        current = { scope, path: '/' + data.id, created: Date.parse(data.createdAt) }
        if (!Number.isFinite(current.created)) throw Error('Missing Freestyle creation time.')
      }
      const vm = current
      clearTimeout(vm.timer)
      await renew(vm, active)
      // Silent builds count as active. Only a foreground command holds the lease.
      refresh = setInterval(() => {
        if (!pending) pending = renew(vm, active).catch(() => lease.abort()).finally(() => { pending = undefined })
      }, 20000)
      const result = await api('POST', vm.path + '/exec-await', body, active, 285000)
      const finished = clock()
      clearInterval(refresh)
      await pending
      active.throwIfAborted()
      await renew(vm, active)
      active.throwIfAborted()
      vm.until = finished + idleMs
      vm.timer = setTimeout(() => { void dispose(vm) }, Math.max(0, vm.until - clock()))
      vm.timer.unref?.()
      const code = Number.isInteger(result.statusCode) ? result.statusCode : 124
      const output = [result.stdout, result.stderr, result.statusCode == null && 'Command timed out.']
        .filter(Boolean).join('\n').replaceAll(key, '[redacted]').slice(0, 16000)
      return { code, output, idleSeconds: 60 }
    } catch (error) {
      clearInterval(refresh)
      lease.abort()
      await dispose(current)
      if (/^Freestyle (returned HTTP \d+\.|output exceeded )/.test(error?.message)) throw error
      throw Error('Freestyle command interrupted. Check the dashboard before retrying.')
    } finally { busy = false }
  }
  return { run, close: () => dispose(current) }
}
