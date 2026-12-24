import { messageOf, own, uid } from '../shared'
import { startExecution, terminal, useRuntime, useWorkspace } from '../store/state'
import type { ExecInput, RunResult } from './types'
import { binary, unpack } from '../workspace/content'
import type { FileTree } from '../workspace/writes'
import { checkedPath, limits, validateOutputs } from './outputs'
import { workerProgram } from './worker'
import { javascriptTests } from './javascriptTests'
import { testLanguage } from '../testing/discovery'
import { unittestCode } from '../testing/python'

import { PYTHON_CORE, PYTHON_LOCK, PYTHON_PACKAGES, selectedPythonLock } from './pythonPackages'

const packageNames = Object.keys(PYTHON_PACKAGES)
let pythonPromise: Promise<Record<string, ArrayBuffer>> | undefined

declare const __REV9_PYTHON__: { lock: unknown; hashes: Record<string, string> }

async function fetchRuntimeAsset(name: string, hash: string) {
  const file = 'python-' + hash + '.bin'
  // Production chunks and Python binaries are siblings even under a path prefix.
  const url = import.meta.env.DEV
    ? new URL(import.meta.env.BASE_URL + 'assets/' + file, document.baseURI)
    : new URL(file, import.meta.url)
  if (url.origin !== location.origin) throw new Error('The Python runtime must be served by this app.')
  const response = await fetch(url, {
    mode: 'same-origin', credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) throw new Error('Python asset ' + name + ' returned HTTP ' + response.status + '. Redeploy the complete app assets.')
  const bytes = await response.arrayBuffer()
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const actual = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  if (actual !== hash) throw new Error('Bundled Python asset failed integrity verification: ' + name)
  return [name, bytes] as const
}

async function bundledPythonAssets() {
  const lock = selectedPythonLock(__REV9_PYTHON__.lock)
  const index = new TextEncoder().encode(JSON.stringify(lock)).buffer
  const core = PYTHON_CORE.map(name => fetchRuntimeAsset(name, __REV9_PYTHON__.hashes[name]))
  const wheels = Object.values(lock.packages).map(wheel => fetchRuntimeAsset(wheel.file_name, wheel.sha256))
  return Object.fromEntries([[PYTHON_LOCK, index], ...await Promise.all([...core, ...wheels])])
}

function loadPythonAssets(signal: AbortSignal) {
  signal.throwIfAborted()
  if (!pythonPromise) {
    pythonPromise = bundledPythonAssets().catch(error => { pythonPromise = undefined; throw error })
  }
  const pending = pythonPromise
  return new Promise<Record<string, ArrayBuffer>>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    void pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

export type ExecutionOptions = { compileOnly?: boolean; test?: 'panel' | 'agent'; tree?: FileTree; isolated?: boolean; label?: string }

function runner(taskId: string | null, signal: AbortSignal, input: ExecInput, original: FileTree, options?: ExecutionOptions, assets?: Record<string, ArrayBuffer>): Promise<RunResult> {
  return new Promise(resolve => {
    const frame = document.createElement('iframe')
    frame.hidden = true
    frame.setAttribute('title', 'Isolated code runner')
    frame.setAttribute('sandbox', 'allow-scripts')
    const channel = new MessageChannel()
    const token = uid()
    const testWorker = input.modules ? javascriptTests.toString() : ''
    const source = JSON.stringify(`(${workerProgram.toString()})(${testWorker});`).replace(/</g, '\\u003c')
    const bootstrap = `addEventListener('message', function start(event) {
      if (event.source !== parent || event.data !== ${JSON.stringify(token)} || !event.ports[0]) return;
      removeEventListener('message', start);
      const port = event.ports[0];
      port.onmessage = ({data}) => {
        try {
          const url = URL.createObjectURL(new Blob([${source}], {type: 'text/javascript'}));
          const worker = new Worker(url);
          URL.revokeObjectURL(url);
          worker.onmessage = event => {
            const message = event.data;
            if (message?.kind === 'done') {
              if (message.runId !== data.runId) return;
              worker.terminate();
            } else if (message?.kind === 'pythonReady') {
              if (message.runId !== data.runId || data.input.language !== 'python') return;
              port.postMessage({ kind: 'pythonReady' });
              return;
            } else if (!['stdout','stderr'].includes(message?.kind) || typeof message.text !== 'string') return;
            port.postMessage(message);
          };
          worker.onerror = event => { port.postMessage({kind: 'stderr', text: event.message || 'The worker could not start.'}); port.postMessage({kind:'done',ok:false}); worker.terminate(); };
          worker.postMessage(data, Object.values(data.assets ?? {}));
        } catch (error) { port.postMessage({kind:'stderr',text:String(error)}); port.postMessage({kind:'done',ok:false}); }
      };
    });`
    frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:; connect-src 'none'; form-action 'none'; base-uri 'none'"><script>${bootstrap}</script>`
    let stdout = ''
    let stderr = ''
    let count = 0
    let finished = false
    let pendingFiles = 0
    const record = (kind: 'stdout' | 'stderr', text: string) => {
      if (kind === 'stdout') stdout += text + '\n'
      else stderr += text + '\n'
      terminal(options?.label ? options.label + ' · ' + text : text, kind)
    }
    const finish = (ok: boolean, detail?: string) => {
      if (finished) return
      finished = true
      if (detail) record('stderr', detail)
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      channel.port1.close()
      frame.remove()
      resolve({ ok, stdout, stderr, ...(pendingFiles ? { pendingFiles } : {}) })
    }
    const abort = () => finish(false, 'Execution stopped.')
    let startingPython = input.language === 'python'
    const deadline = (seconds: number, stage: string) =>
      window.setTimeout(() => finish(false, `${stage} timed out after ${seconds} seconds.`), seconds * 1000)
    let timer = startingPython ? deadline(120, 'Python startup') : deadline(10, 'Execution')
    if (signal.aborted) { abort(); return }
    signal.addEventListener('abort', abort, { once: true })
    channel.port1.onmessage = ({ data }) => {
      if (finished) return
      // A second ready message must never extend a running program's time limit.
      if (data?.kind === 'pythonReady' && startingPython) {
        startingPython = false
        clearTimeout(timer)
        timer = deadline(30, 'Execution')
        return
      }
      if (data?.kind === 'done') {
        try {
          const pending = useRuntime.getState().pending
          const changes = options?.isolated ? [] : validateOutputs(data.outputs ?? [], original, pending)
          if (changes.length) {
            pendingFiles = changes.length
            const label = input.path ?? (input.language === 'python' ? 'Python snippet' : 'JavaScript snippet')
            useRuntime.setState({ pending: [...pending, { id: token, taskId: taskId ?? undefined, label, changes, failed: data.ok !== true }] })
            terminal(pendingFiles + ' sandbox files pending review.', 'meta')
          }
          finish(data.ok === true)
        } catch (error) { finish(false, 'Sandbox files rejected. ' + messageOf(error)) }
        return
      }
      if ((data?.kind !== 'stdout' && data?.kind !== 'stderr') || typeof data.text !== 'string') return
      if (++count > 300 || stdout.length + stderr.length + data.text.length > 64_000) {
        finish(false, 'Execution stopped after reaching the output limit.')
        return
      }
      record(data.kind, data.text)
    }
    frame.onload = () => {
      frame.contentWindow?.postMessage(token, '*', [channel.port2])
      channel.port1.postMessage({ input, assets, packages: assets ? packageNames : undefined, runId: token, limits })
    }
    document.body.appendChild(frame)
  })
}

export async function execute(language: string, path: string | undefined, code: string | undefined, signal: AbortSignal,
  options?: ExecutionOptions) {
  if (language !== 'python' && language !== 'javascript') throw new Error('Choose a Python or JavaScript file.')
  const { files, folders } = options?.tree ?? useWorkspace.getState()
  if (path) checkedPath(path)
  if (path && !own(files, path)) throw new Error(`File not found: ${path}`)
  if (options?.compileOnly && (!path || options.test || code !== undefined || binary(files[path])))
    throw new Error('Compile one saved text file without test mode or inline code.')
  const taskId = useRuntime.getState().taskId
  if (options?.test !== 'panel' && !options?.isolated) startExecution()
  const command = options?.compileOnly ? 'compile ' + language : options?.test ? (language === 'python' ? 'unittest' : 'js test') : language === 'python' ? 'python' : 'js'
  terminal((options?.label ? options.label + ' · ' : '') + `$ ${command} ${path ?? '<snippet>'}`, 'command')
  const start = performance.now()
  try {
    let modules: ExecInput['modules']
    if (options?.test) {
      if (!path || testLanguage(path, files[path]) !== language) throw new Error('Choose a discovered ' + language + ' test file.')
      if (language === 'python') code = unittestCode(path)
      else modules = (await import('../testing/modules')).testModules(files, path)
    }
    const assets = language === 'python' ? await loadPythonAssets(signal) : undefined
    signal.throwIfAborted()
    const inputs = Object.fromEntries(Object.entries(files).map(([name, content]) => [name, unpack(content)]))
    const result = await runner(taskId, signal, { language, path, code, files: inputs, folders, compileOnly: options?.compileOnly,
      ...(options?.test ? { unitTest: true, modules } : {}) }, { files, folders }, options, assets)
    terminal(`Exit code ${result.ok ? 0 : 1} · ${((performance.now() - start) / 1000).toFixed(2)}s`, result.ok ? 'ok' : 'meta')
    return result
  } catch (error) {
    const stderr = messageOf(error)
    terminal(stderr, 'stderr')
    return { ok: false, stdout: '', stderr } satisfies RunResult
  }
}
