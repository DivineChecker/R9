import type { TestModules } from '../testing/modules.ts'

// Serialized into the same opaque-origin worker as Python and regular scripts.
export async function javascriptTests(
  path: string, modules: TestModules, files: Record<string, string | Uint8Array>, workspace: object,
  print: (kind: 'stdout' | 'stderr', ...values: unknown[]) => void, testConsole: Console,
) {
  const scope = globalThis as typeof globalThis & Record<string, unknown>
  const cases: { name: string; run: () => unknown }[] = []
  const groups: string[] = []
  function test(name: string, run: () => unknown) {
    if (typeof run !== 'function') throw new Error('Use test(name, callback) in the browser runner.')
    if (cases.length >= 240) throw new Error('Test file exceeds 240 test cases.')
    cases.push({ name: [...groups, name].join(' › ').slice(0, 200), run })
  }
  function describe(name: string, register: () => void) {
    groups.push(name)
    try { register() } finally { groups.pop() }
  }
  function check(value: unknown, message = 'Assertion failed.') {
    if (!value) throw new Error(message)
  }
  function equal(actual: unknown, expected: unknown, message?: string) {
    check(Object.is(actual, expected), message ?? `Expected ${String(expected)}, received ${String(actual)}.`)
  }
  function same(a: unknown, b: unknown, seen = new Set<object>()): boolean {
    if (Object.is(a, b)) return true
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false
    if (seen.has(a) || a instanceof Date || a instanceof RegExp || b instanceof Date || b instanceof RegExp) {
      if (a instanceof Date && b instanceof Date) return Object.is(a.getTime(), b.getTime())
      if (a instanceof RegExp && b instanceof RegExp) return String(a) === String(b) && a.lastIndex === b.lastIndex
      throw new Error('Deep assertions only support acyclic arrays and plain objects, dates, and regular expressions.')
    }
    if (!Array.isArray(a) && ![Object.prototype, null].includes(Object.getPrototypeOf(a)))
      throw new Error('Deep assertions only support acyclic arrays and plain objects, dates, and regular expressions.')
    if (Array.isArray(a) && Array.isArray(b) && a.length !== b.length) return false
    const keys = Object.keys(a)
    if (keys.length !== Object.keys(b).length) return false
    seen.add(a)
    try {
      return keys.every(key => Object.hasOwn(b, key) && same(Reflect.get(a, key), Reflect.get(b, key), seen))
    } finally { seen.delete(a) }
  }
  const deepEqual = (actual: unknown, expected: unknown, message = 'Deep equality assertion failed.') => check(same(actual, expected), message)
  const notEqual = (actual: unknown, expected: unknown, message = 'Expected different values.') => check(!Object.is(actual, expected), message)
  const assertion = Object.assign(check, { ok: check, equal, strictEqual: equal, deepEqual, deepStrictEqual: deepEqual, notEqual, notStrictEqual: notEqual })
  const globals = { test, it: test, describe, assert: assertion, workspace, console: testConsole }
  Object.assign(scope, globals)
  scope.__rev9Test = globals
  const builtin = {
    'node:test': 'const {test, it, describe} = globalThis.__rev9Test; export {test, it, describe}; export default test;',
    'node:assert/strict': 'const {assert} = globalThis.__rev9Test; export default assert; export const {ok, equal, strictEqual, deepEqual, deepStrictEqual, notEqual, notStrictEqual} = assert;',
  }

  const urls = new Map<string, string>()
  const visiting = new Set<string>()
  function moduleURL(name: string): string {
    const previous = urls.get(name)
    if (previous) return previous
    if (visiting.has(name)) throw new Error('Circular JavaScript test imports are unsupported: ' + name)
    visiting.add(name)
    let source = builtin[name as keyof typeof builtin] ?? files[name]
    if (typeof source !== 'string') throw new Error('JavaScript module is unavailable: ' + name)
    for (const link of [...(modules.imports[name] ?? [])].reverse()) {
      source = source.slice(0, link.from) + JSON.stringify(moduleURL(link.path)) + source.slice(link.to)
    }
    const url = URL.createObjectURL(new Blob([source, '\n//# sourceURL=workspace:///' + encodeURI(name)], { type: 'text/javascript' }))
    urls.set(name, url)
    visiting.delete(name)
    return url
  }

  const common = new Map<string, { exports: any }>()
  function requireFrom(parent: string, ref: string): any {
    if (ref === 'node:test') return Object.assign((name: string, callback: () => unknown) => test(name, callback), { test, it: test, describe })
    if (/^(?:node:)?assert(?:\/strict)?$/.test(ref)) return assertion
    if (!/^\.\.?\//.test(ref)) throw new Error('Unsupported test require: ' + ref)
    const parts = parent.split('/').slice(0, -1)
    for (const part of ref.split('/')) {
      if (part === '..') {
        if (!parts.length) throw new Error('Test require leaves the workspace.')
        parts.pop()
      } else if (part !== '.') parts.push(part)
    }
    const base = parts.join('/')
    const name = [base, base + '.cjs', base + '.js', base + '/index.js'].find(candidate =>
      /\.[c]?js$/i.test(candidate) && Object.hasOwn(files, candidate) && typeof files[candidate] === 'string')
    if (!name) throw new Error('Test module not found: ' + base)
    return loadCommonJS(name)
  }
  function loadCommonJS(name: string) {
    const saved = common.get(name)
    if (saved) return saved.exports
    if (common.size >= 200) throw new Error('Test modules exceed 200 files.')
    const source = files[name]
    if (typeof source !== 'string') throw new Error('JavaScript module is unavailable: ' + name)
    const module = { exports: {} }
    common.set(name, module)
    const evaluate = new Function('require', 'module', 'exports', '"use strict";\n' + source + '\n//# sourceURL=workspace:///' + encodeURI(name))
    evaluate((ref: string) => requireFrom(name, ref), module, module.exports)
    return module.exports
  }

  try {
    if (typeof files[path] !== 'string' || !files[path].trim()) throw new Error('No test code found.')
    if (modules.commonJS) loadCommonJS(path)
    else {
      // Keep the import in the serialized worker, outside Vite's module rewriting.
      const importModule = new Function('url', 'return import(url)')
      await importModule(moduleURL(path))
    }

    if (!cases.length) {
      print('stdout', 'JavaScript test script completed.')
      return true
    }
    let passed = 0
    for (const item of cases) {
      try {
        await item.run()
        passed++
        print('stdout', 'PASS ' + item.name)
      } catch (error) {
        print('stderr', 'FAIL ' + item.name, error instanceof Error ? error.stack ?? error.message : String(error))
      }
    }
    print('stdout', passed + ' passed · ' + (cases.length - passed) + ' failed')
    return passed === cases.length
  } finally {
    for (const url of urls.values()) URL.revokeObjectURL(url)
  }
}
