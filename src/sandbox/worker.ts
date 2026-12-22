import type { javascriptTests } from './javascriptTests'

// This function is serialized as the body of a fresh worker in an opaque-origin frame.
export function workerProgram(runJavascriptTests?: typeof javascriptTests) {
  const ctx = self as any
  const send = ctx.postMessage.bind(ctx)
  const print = (kind: 'stdout' | 'stderr', ...values: unknown[]) => {
    const text = values.map(value => {
      if (typeof value === 'string') return value
      try { return JSON.stringify(value) ?? String(value) }
      catch { return String(value) }
    }).join(' ')
    send({ kind, text })
  }
  ctx.onmessage = async ({ data }: MessageEvent) => {
    const { input, assets, packages, limits, runId } = data
    const outputs = new Map<string, Uint8Array>()
    const encoder = new TextEncoder()
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    function asText(bytes: Uint8Array) {
      if (bytes.includes(0)) return null
      try { return decoder.decode(bytes) } catch { return null }
    }
    const asBytes = (value: string | Uint8Array) => typeof value === 'string' ? encoder.encode(value) : value
    const valid = (path: string) => typeof path === 'string' && path.length <= 240 &&
      !/[\\:\x00-\x1f\u202a-\u202e\u2066-\u2069]|%(?:2e|2f|5c|00)/i.test(path) &&
      path.split('/').every(part => part.trim() === part && !['', '.', '..', '__proto__', 'constructor', 'prototype'].includes(part))
    let total = 0
    let skipped = 0
    function stage(path: string, value: string | Uint8Array) {
      if (!valid(path)) throw new Error('Use a relative project file path.')
      if (!(typeof value === 'string' || value instanceof Uint8Array)) throw new Error('Expected a string or Uint8Array.')
      if (value.length > (typeof value === 'string' ? limits.chars : limits.chars * 3))
        throw new Error('Output exceeds the per-file limit.')
      const bytes = asBytes(value)
      const previous = outputs.get(path)?.length ?? 0
      if (Object.hasOwn(input.files, path)) {
        const original = asBytes(input.files[path])
        if (bytes.length === original.length && bytes.every((v, i) => original[i] === v)) {
          outputs.delete(path)
          total -= previous
          return
        }
      }
      if (bytes.length > limits.binaryBytes) {
        const text = asText(bytes)
        if (text === null || text.length > limits.chars) throw new Error('Output exceeds the per-file limit.')
      }
      if ((!outputs.has(path) && outputs.size >= limits.files) || total - previous + bytes.length > limits.bytes)
        throw new Error('Sandbox output exceeds 500 files or 8 MiB.')
      total += bytes.length - previous
      outputs.set(path, new Uint8Array(bytes))
    }
    let collect: (() => void) | undefined
    let ok = true
    try {
      const workspace = Object.freeze({
        readFile(path: string) {
          if (outputs.has(path)) {
            const bytes = outputs.get(path)!
            return asText(bytes) ?? bytes.slice()
          }
          if (!Object.hasOwn(input.files, path)) throw new Error(`File not found: ${path}`)
          return input.files[path].slice()
        },
        writeFile: stage,
        listFiles() { return [...new Set([...Object.keys(input.files), ...outputs.keys()])] },
      })
      if (input.language === 'python') {
        const base = 'https://runtime.invalid/'
        let initializing = true
        const localAsset = (url: string) => {
          const name = url.startsWith(base) ? url.slice(base.length) : ''
          if (!initializing || !/^[a-zA-Z0-9_.-]+$/.test(name) || !Object.hasOwn(assets, name))
            throw new Error('Network access is disabled in the Python workspace.')
          return name
        }
        const importScript = ctx.importScripts.bind(ctx)
        ctx.importScripts = (...urls: string[]) => {
          for (const url of urls) {
            const name = localAsset(url)
            if (name !== 'pyodide.js' && name !== 'pyodide.asm.js') throw new Error('External scripts are disabled.')
            const blob = URL.createObjectURL(new Blob([assets[name]], { type: 'text/javascript' }))
            try { importScript(blob) }
            finally { URL.revokeObjectURL(blob) }
          }
        }
        ctx.fetch = async (resource: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof resource === 'string' ? resource : resource instanceof URL ? resource.href : resource.url
          const method = init?.method ?? (typeof resource === 'string' || resource instanceof URL ? 'GET' : resource.method)
          if (method?.toUpperCase() !== 'GET') throw new Error('Network access is disabled in the Python workspace.')
          const name = localAsset(url)
          const type = name.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream'
          return new Response(assets[name], { headers: { 'Content-Type': type } })
        }
        const python = await (async () => {
          try {
            ctx.importScripts(base + 'pyodide.js')
            const runtime = await ctx.loadPyodide({ indexURL: base, fullStdLib: false, env: { MPLBACKEND: 'Agg' } })
            if (packages?.length) {
              const errors: string[] = []
              await runtime.loadPackage(packages, {
                messageCallback() {},
                errorCallback(message: string) { if (errors.length < 4) errors.push(String(message).slice(0, 350)) },
              })
              const loaded = new Set(Object.keys(runtime.loadedPackages).map(name => name.toLowerCase()))
              const missing = packages.filter((name: string) => !loaded.has(name))
              if (errors.length || missing.length)
                throw new Error('The bundled Python packages could not be initialized. ' + (errors.join(' ') || missing.join(', ')))
            }
            return runtime
          } finally { initializing = false }
        })()
        python.setStdout({ batched: (line: string) => print('stdout', line) })
        python.setStderr({ batched: (line: string) => print('stderr', line) })
        python.FS.mkdirTree('/project')
        python.FS.chdir('/project')
        for (const folder of input.folders) if (valid(folder)) python.FS.mkdirTree('/project/' + folder)
        for (const [path, content] of Object.entries(input.files)) {
          if (!valid(path)) continue
          const full = '/project/' + path
          python.FS.mkdirTree(full.slice(0, full.lastIndexOf('/')))
          python.FS.writeFile(full, content)
        }
        collect = () => {
          const fs = python.FS
          if (!fs.isDir(fs.lstat('/project').mode)) throw new Error('Project directory unavailable.')
          const dirs = ['']
          let visited = 0
          while (dirs.length) {
            const prefix = dirs.pop()!
            for (const name of fs.readdir('/project/' + prefix)) {
              if (name === '.' || name === '..') continue
              if (++visited > 10000) throw new Error('Sandbox scan exceeded 10,000 entries.')
              const path = prefix + name
              if (!valid(path)) { skipped++; continue }
              const full = '/project/' + path
              const info = fs.lstat(full)
              if (fs.isDir(info.mode)) dirs.push(path + '/')
              else if (fs.isFile(info.mode) && info.size <= limits.chars * 3) {
                try { stage(path, fs.readFile(full)) } catch { skipped++ }
              } else skipped++
            }
          }
        }
        // Only signal readiness once the trusted runtime, packages and project files are loaded.
        send({ kind: 'pythonReady', runId })
        if (input.compileOnly) {
          const path = JSON.stringify(input.path)
          await python.runPythonAsync(`with open(${path}, "rb") as source:\n    compile(source.read(), ${path}, "exec")\n`)
          print('stdout', 'Syntax OK: ' + input.path)
        } else {
          // Run files with __main__, their own directory, and the project root on sys.path.
          await python.runPythonAsync(
            'import sys, os\nsys.dont_write_bytecode = True\nsys.path.insert(0, "/project")\n' + (input.path && !input.unitTest
              ? `import runpy\nfile_path = ${JSON.stringify(input.path)}\nsys.path.insert(0, os.path.dirname(os.path.abspath(file_path)))\nrunpy.run_path(file_path, run_name="__main__")\n`
              : input.code ?? ''),
          )
        }
      } else {
        const sandboxConsole = Object.freeze({
          log: (...args: unknown[]) => print('stdout', ...args),
          info: (...args: unknown[]) => print('stdout', ...args),
          warn: (...args: unknown[]) => print('stderr', ...args),
          error: (...args: unknown[]) => print('stderr', ...args),
          assert(condition: unknown, ...args: unknown[]) {
            if (!condition) throw new Error(args.length ? args.map(String).join(' ') : 'Assertion failed.')
          },
        })
        if (input.unitTest) {
          if (!runJavascriptTests) throw new Error('The JavaScript test runner is missing.')
          ok = await runJavascriptTests(input.path, input.modules, input.files, workspace, print, sandboxConsole as Console)
        } else {
          const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
          const code = input.code ?? input.files[input.path]
          const script = new AsyncFunction('console', 'workspace', '"use strict";\n' + code)
          if (input.compileOnly) print('stdout', 'Syntax OK: ' + input.path)
          else {
            const result = await script(sandboxConsole, workspace)
            if (result !== undefined) print('stdout', result)
          }
        }
      }
    } catch (error) {
      const text = String(error)
      const exit = /SystemExit:\s*(\d*)\s*$/.exec(text)
      if (input.unitTest || !(exit && Number(exit[1] || 0) === 0)) {
        ok = false
        print('stderr', input.unitTest && input.language === 'javascript' && error instanceof Error ? error.stack ?? text : text)
      }
    }
    try { collect?.() } catch (error) { ok = false; print('stderr', String(error)) }
    if (skipped) {
      ok = false
      print('stderr', skipped + ' unsupported, unsafe or oversized sandbox entries skipped.')
    }
    send({ kind: 'done', runId, ok, outputs: Array.from(outputs, ([path, content]) => ({ path, content })) })
  }
}
