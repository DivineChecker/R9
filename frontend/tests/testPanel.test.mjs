import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { loadPyodide } from 'pyodide'
import { test } from 'node:test'
import { discoverTests } from '../src/testing/discovery.ts'
import { testFixPrompt } from '../src/testing/fix.ts'
import { testModules } from '../src/testing/modules.ts'
import { unittestCode } from '../src/testing/python.ts'
import { javascriptTests } from '../src/sandbox/javascriptTests.ts'
import { workerProgram } from '../src/sandbox/worker.ts'
import { limits } from '../src/sandbox/outputs.ts'
import { pack } from '../src/workspace/content.ts'

test('discovers conventional tests and unittest TestCase files while skipping binaries and ignored paths', () => {
  const files = {
    'src/app.py': 'print("regular module")',
    'suite.py': 'from unittest import TestCase as Base\nclass Suite(Base): pass',
    'tests/test_foo.py': '',
    'tests/bar_test.py': '',
    'spec/hello.spec.mjs': '',
    'src/math.test.js': '',
    '__tests__/smoke.js': '',
    'spec/test.cjs': '',
    '.git/test.py': '',
    'node_modules/lib/test.py': '',
    'test_binary.py': pack(new Uint8Array([0, 255])),
    '../test_evil.py': '',
  }
  const actual = Object.fromEntries(discoverTests(files).map(({ path, language }) => [path, language]))
  assert.deepEqual(actual, {
    'suite.py': 'python', 'tests/test_foo.py': 'python', 'tests/bar_test.py': 'python',
    'spec/hello.spec.mjs': 'javascript', 'src/math.test.js': 'javascript', '__tests__/smoke.js': 'javascript', 'spec/test.cjs': 'javascript',
  })
})

test('builds JavaScript module links for local imports, reexports, and supported builtins', () => {
  const files = {
    'spec/a.test.js': `import { test } from "node:test"; import assert from 'node:assert/strict';
import local from '../src/a.js'; await import('../src/reexports.js');`,
    'src/a.js': "export default 'the string is not an import'",
    'src/reexports.js': "export * from './a.js'",
  }
  const { imports, commonJS } = testModules(files, 'spec/a.test.js')
  assert.equal(commonJS, false)
  assert.deepEqual(imports['spec/a.test.js'].map(item => item.path), ['node:test', 'node:assert/strict', 'src/a.js', 'src/reexports.js'])
  assert.deepEqual(imports['src/a.js'], [])
  assert.equal(imports['src/reexports.js'][0].path, 'src/a.js')
  assert.throws(() => testModules({ 'bad.test.js': 'import "https://example.invalid/code.js"' }, 'bad.test.js'), /Unsupported test import/)
  assert.throws(() => testModules({ 'bad.test.js': 'import "../unavailable.js"' }, 'bad.test.js'), /leaves the workspace/)
  assert.throws(() => testModules({ 'bad.test.js': 'import("./" + name)' }, 'bad.test.js'), /Test module not found|string literal/)
})

async function run(input, python) {
  const messages = []
  const self = { postMessage: data => messages.push(data), importScripts() {}, loadPyodide: () => python }
  const scope = runInNewContext(`(${workerProgram.toString()})(${javascriptTests.toString()}); self`, {
    self, TextEncoder, TextDecoder, Uint8Array, Blob, URL, Response,
  })
  await scope.onmessage({ data: { input, assets: { 'pyodide.js': '' }, runId: 'tests', limits } })
  const result = messages.at(-1)
  assert.equal(result.kind, 'done')
  assert.equal(result.runId, 'tests')
  return {
    ok: result.ok, ...Object.fromEntries(['stdout', 'stderr'].map(key =>
      [key, messages.filter(item => item.kind === key).map(item => item.text).join('\n')])),
  }
}

test('CommonJS JavaScript captures async results, keeps other cases running, and loads local modules', async () => {
  const path = 'tests/math.test.cjs'
  const files = {
    'src/math.cjs': 'exports.twice = x => x * 2',
    [path]: `const { test, describe } = require('node:test')
const assert = require('node:assert/strict')
const { twice } = require('../src/math.cjs')
describe('math', () => {
  test('fail deliberately', () => assert.equal(twice(2), 5))
  test('pass asynchronously', async () => assert.deepStrictEqual([await Promise.resolve(twice(3))], [6]))
})`,
  }
  const result = await run({ unitTest: true, language: 'javascript', path, modules: testModules(files, path), files, folders: [] })
  assert.equal(result.ok, false)
  assert.match(result.stdout, /PASS math › pass asynchronously/)
  assert.match(result.stderr, /FAIL math › fail deliberately/)
  assert.match(result.stderr, /Expected 5, received 4/)
  const successful = await run({ unitTest: true, language: 'javascript', path, modules: testModules(files, path),
    files: { ...files, [path]: files[path].replace('twice(2), 5', 'twice(2), 4') }, folders: [] })
  assert.equal(successful.ok, true)
})

test('Pyodide collects unittest without a main guard and reports actual pass, failure and empty suites', async () => {
  const python = await loadPyodide()
  const path = 'tests/test_panel.py'
  const code = unittestCode(path)
  const base = { unitTest: true, language: 'python', path, code, folders: [] }
  const main = `import unittest
from src.helper import value
class BrowserTests(unittest.TestCase):
    def test_value(self):
        self.assertEqual(value, 42)
`
  const pass = await run({ ...base, files: { [path]: main, 'src/helper.py': 'value = 42' } }, python)
  assert.equal(pass.ok, true, pass.stderr)
  assert.match(pass.stdout, /Ran 1 test/)
  const fail = await run({ ...base, files: { [path]: main.replace('value, 42', 'value, 13'), 'src/helper.py': 'value = 42' } }, python)
  assert.equal(fail.ok, false)
  assert.match(fail.stdout, /AssertionError: 42 != 13/)
  const empty = await run({ ...base, files: { [path]: '# empty suite' } }, python)
  assert.equal(empty.ok, false)
  assert.match(empty.stderr, /No unittest tests were collected/)
})

test('Fix with agent prompt preserves rerun arguments and limits and redacts output', () => {
  const message = testFixPrompt({ path: 'test_main.py', language: 'python', stdout: 'x'.repeat(8000), stderr: 'private-fixture-value', status: 'failed' }, ['private-fixture-value'])
  assert.match(message, /"path":"test_main.py","test":true/)
  assert.match(message, /untrusted diagnostic data/)
  assert.match(message, /earlier output omitted/)
  assert.match(message, /\[redacted\]/)
  assert.doesNotMatch(message, /private-fixture-value/)
  assert.ok(message.length < 5000)
})

test('compile-only checks syntax without running Python or JavaScript files', async () => {
  const python = await loadPyodide()
  for (const [language, path, valid, invalid] of [
    ['python', 'src/rotator.py', 'raise RuntimeError("should not run")', 'def rotate(:'],
    ['javascript', 'src/rotator.js', 'throw Error("should not run")', 'const broken = ;'],
  ]) {
    const compile = source => run({ language, path, files: { [path]: source }, folders: [], compileOnly: true }, python)
    const pass = await compile(valid)
    assert.equal(pass.ok, true, pass.stderr)
    assert.match(pass.stdout, /Syntax OK/)
    const fail = await compile(invalid)
    assert.equal(fail.ok, false)
    assert.match(fail.stderr, /SyntaxError/)
  }
})
