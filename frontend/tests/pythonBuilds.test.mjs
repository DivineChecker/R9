import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { INITIAL_FILES } from '../src/workspace/starter.ts'
import { jobArgs, jobTargets, buildResult } from '../server/terminal/jobs.mjs'

const runner = resolve('server/terminal/build.py')
const python = (path, args) => spawnSync('python3', ['-I', runner, 'python', '.', 'no', ...args], { cwd: path, encoding: 'utf8' })

test('offline unittest job runs the actual starter tests even without a package marker', t => {
  const dir = mkdtempSync(join(tmpdir(), 'rev9-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const [path, text] of Object.entries(INITIAL_FILES)) {
    if (path === 'tests/__init__.py') continue
    const full = join(dir, path)
    mkdirSync(resolve(full, '..'), { recursive: true })
    writeFileSync(full, text)
  }
  const files = Object.keys(INITIAL_FILES).filter(path => path !== 'tests/__init__.py').map(path => ({ path }))
  const targets = jobTargets({ kind: 'python', files, install: false })
  assert.deepEqual(targets, ['tests/test_main.py'])
  const args = jobArgs('test', 'python', undefined, targets)
  const result = python(dir, args.slice(-5))
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stderr, /Ran 2 tests/)
  assert.ok(buildResult('python', result.status, result.stderr).ok)

  writeFileSync(join(dir, 'tests/test_main.py'), 'import unittest\nclass Fails(unittest.TestCase):\n def test_failure(self): self.fail("expected")\n')
  const failed = python(dir, args.slice(-5))
  assert.equal(failed.status, 1)
  assert.equal(buildResult('python', failed.status, failed.stderr).ok, false)
})

test('pytest uses selected targets even without downloads and empty collections fail', () => {
  const files = [{ path: 'tests/test_main.py' }, { path: 'src/main.py' }]
  assert.deepEqual(jobTargets({ kind: 'pytest', files, install: false }), ['tests/test_main.py'])
  assert.deepEqual(jobArgs('test', 'pytest', undefined, ['tests/test_main.py']).slice(-5),
    ['python3', '-m', 'pytest', '-q', './tests/test_main.py'])
  assert.equal(buildResult('pytest', 5, 'no tests ran').ok, false)
  assert.match(buildResult('pytest', 1, 'No module named pytest').output, /Rebuild rev9-workspace/)
  assert.equal(buildResult('python', 0, 'Ran 0 tests in 0.000s').ok, false)
})
