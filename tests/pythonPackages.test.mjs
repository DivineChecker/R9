import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { workerProgram } from '../src/sandbox/worker.ts'
import { limits } from '../src/sandbox/outputs.ts'
import { PYODIDE_VERSION, PYTHON_CORE, PYTHON_PACKAGES, selectedPythonLock } from '../src/sandbox/pythonPackages.ts'

const pyodide = dirname(createRequire(import.meta.url).resolve('pyodide'))
const upstream = JSON.parse(await readFile(join(pyodide, 'pyodide-lock.json'), 'utf8'))

test('the pinned wheel closure matches the upstream lockfile byte for byte', async () => {
  const lock = selectedPythonLock(upstream)
  assert.equal(lock.info.version, PYODIDE_VERSION)
  assert.equal(Object.keys(lock.packages).length, 14)
  assert.equal(lock.packages.micropip, undefined)
  assert.equal(lock.packages.scipy, undefined)
  assert.deepEqual(selectedPythonLock(lock), lock)
  await Promise.all(Object.entries(lock.packages).map(async ([name, wheel]) => {
    assert.deepEqual(wheel, upstream.packages[name])
    assert.ok(wheel.depends.every(dep => Object.hasOwn(lock.packages, dep)))
    const data = await readFile(new URL('../vendor/pyodide/' + PYODIDE_VERSION + '/' + wheel.file_name, import.meta.url))
    assert.equal(createHash('sha256').update(data).digest('hex'), wheel.sha256)
  }))
  const wrongVersion = structuredClone(upstream)
  wrongVersion.packages.numpy.version = '0.0.1'
  assert.throws(() => selectedPythonLock(wrongVersion), /numpy/)
  const wrongPath = structuredClone(upstream)
  wrongPath.packages.six.file_name = 'https://example.invalid/six.whl'
  assert.throws(() => selectedPythonLock(wrongPath), /six/)
})

test('the worker reads allowlisted assets only during Python initialization', async () => {
  const names = Object.keys(PYTHON_PACKAGES)
  const messages = []
  const runtime = {
    loadedPackages: {},
    async loadPackage(packages) {
      assert.deepEqual(messages, [])
      assert.deepEqual(packages, names)
      this.loadedPackages = Object.fromEntries(packages.map(name => [name === 'pillow' ? 'Pillow' : name, 'bundled']))
    },
    setStdout() {},
    setStderr() {},
    FS: { mkdirTree() {}, chdir() {}, lstat: () => ({ mode: 0 }), isDir: () => true, readdir: () => [] },
    async runPythonAsync() {
      assert.deepEqual(messages, [{ kind: 'pythonReady', runId: 'python-packages' }])
      await assert.rejects(scope.fetch('https://runtime.invalid/pyodide.js'), /Network access is disabled/)
      await assert.rejects(scope.fetch('https://example.invalid/'), /Network access is disabled/)
      assert.throws(() => scope.importScripts('https://runtime.invalid/pyodide.js'), /Network access is disabled/)
    },
  }
  const scope = {
    postMessage: item => messages.push(item),
    importScripts: url => assert.match(url, /^blob:/),
    async loadPyodide(options) {
      assert.equal(options.indexURL, 'https://runtime.invalid/')
      assert.equal(options.env.MPLBACKEND, 'Agg')
      assert.equal(await (await this.fetch('https://runtime.invalid/pyodide.js')).text(), 'local')
      await assert.rejects(this.fetch('https://example.invalid/pyodide.js'), /Network access is disabled/)
      await assert.rejects(this.fetch('https://runtime.invalid/path/pyodide.js'), /Network access is disabled/)
      await assert.rejects(this.fetch('https://runtime.invalid/pyodide.js', { method: 'POST' }), /Network access is disabled/)
      return runtime
    },
  }
  Function('self', '(' + workerProgram.toString() + ')()')(scope)
  await scope.onmessage({ data: {
    input: { language: 'python', code: '', files: {}, folders: [] },
    assets: { 'pyodide.js': new TextEncoder().encode('local').buffer },
    packages: names, runId: 'python-packages', limits,
  } })
  assert.deepEqual(messages, [
    { kind: 'pythonReady', runId: 'python-packages' },
    { kind: 'done', ok: true, outputs: [], runId: 'python-packages' },
  ])
})

test('Vite includes the restricted lock and all runtime binaries in its build output', async () => {
  const { build } = await import('vite')
  const { output } = await build({
    logLevel: 'error',
    base: '/studio/',
    build: { write: false, rollupOptions: { input: 'src/sandbox/runner.ts', preserveEntrySignatures: 'strict' } },
  })
  const lock = selectedPythonLock(upstream)
  const chunks = output.filter(item => item.type === 'chunk').map(item => item.code).join('\n')
  assert.ok(!chunks.includes('runtime/pyodide-lock.json'))
  const expected = Object.values(lock.packages).map(wheel => wheel.sha256)
  for (const name of PYTHON_CORE) {
    const bytes = await readFile(join(pyodide, name))
    expected.push(createHash('sha256').update(bytes).digest('hex'))
  }
  for (const hash of expected) {
    const asset = output.find(item => item.fileName === 'assets/python-' + hash + '.bin')
    assert.ok(asset, 'Missing runtime asset ' + hash)
    assert.equal(createHash('sha256').update(asset.source).digest('hex'), hash)
    assert.ok(chunks.includes(hash))
  }
  for (const wheel of Object.values(lock.packages)) assert.ok(chunks.includes(wheel.file_name))
})
