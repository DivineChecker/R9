// Run against the local Docker images after deployment.
import assert from 'node:assert/strict'
import { buildJob } from './jobs.mjs'

async function check(kind, project, install = true) {
  const files = Object.entries(project).map(([path, text]) => ({ path, data: Buffer.from(text).toString('base64') }))
  const job = await buildJob({ kind, install, files }, new AbortController().signal)
  assert.ok(job.ok, job.output)
  console.log(kind, 'passed', job.filename ?? '')
  return job
}

const manifest = JSON.stringify({ name: 'smoke', version: '1.0.0', dependencies: { 'is-number': '7.0.0' },
  scripts: { postinstall: 'exit 42' } })
const lock = await check('install', { 'package.json': manifest })
assert.equal(lock.filename, 'package-lock.json')
await check('node', {
  'package.json': manifest, 'package-lock.json': lock.bytes.toString(),
  'smoke.test.js': "require('node:test')('installed', () => require('node:assert')(require('is-number')('42')))",
})
await check('python', {
  'requirements.txt': 'six==1.17.0',
  'test_install.py': 'import six, unittest\nclass Install(unittest.TestCase):\n    def test_import(self): self.assertEqual(six.__version__, "1.17.0")',
})
const nested = {
  'src/main.py': 'value = 42',
  'tests/test_smoke.py': 'import unittest\nfrom src.main import value\nclass Nested(unittest.TestCase):\n    def test_value(self): self.assertEqual(value, 42)',
}
await check('python', nested, false)
await check('pytest', nested, false)
// pytest must be installed in the isolated venv even if requirements.txt does not list it.
await check('pytest', { ...nested, 'requirements.txt': 'six==1.17.0' })
if (process.argv.includes('--android')) {
  const apk = await check('apk', {
    'settings.gradle': "pluginManagement { repositories { google(); mavenCentral(); gradlePluginPortal() } }\ndependencyResolutionManagement { repositories { google(); mavenCentral() } }\ninclude ':app'",
    'app/build.gradle': "plugins { id 'com.android.application' version '8.10.1' }\nandroid { namespace 'dev.rev9.smoke'; compileSdk 36; defaultConfig { minSdk 24 } }",
    'app/src/main/AndroidManifest.xml': '<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application android:label="Smoke"/></manifest>',
    'app/src/main/java/dev/rev9/smoke/Smoke.java': 'package dev.rev9.smoke; public class Smoke {}',
  })
  assert.equal(apk.filename, 'app-debug.apk')
  assert.equal(apk.bytes.subarray(0, 2).toString(), 'PK')
}
