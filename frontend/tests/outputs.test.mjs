import test from 'node:test'
import assert from 'node:assert/strict'
import { loadPyodide } from 'pyodide'
import { strFromU8, strToU8, unzipSync } from 'fflate'
import { workerProgram } from '../src/sandbox/worker.ts'
import { acceptOutputs, limits, validateOutputs } from '../src/sandbox/outputs.ts'
import { binary, pack, unpack } from '../src/workspace/content.ts'
import { chatMarkdown, redact, singleFile, snippetName, zipFiles } from '../src/workspace/exports.ts'

const tree = { files: { 'original.txt': 'unchanged', 'src/test.js': '' }, folders: ['src', 'empty'] }
const output = (path, text) => ({ path, content: strToU8(text) })

async function run(language, code, python) {
  const messages = []
  const scope = { postMessage: data => messages.push(data), importScripts() {}, loadPyodide: () => python }
  // Exercise the same self-contained worker body used by the isolated frame.
  Function('self', '(' + workerProgram.toString() + ')()')(scope)
  await scope.onmessage({ data: {
    input: { ...structuredClone(tree), language, code },
    runId: 'test', assets: { 'pyodide.js': '' }, limits,
  } })
  const result = messages.at(-1)
  assert.equal(result.kind, 'done')
  assert.equal(result.runId, 'test')
  return { ...result, stderr: messages.filter(m => m.kind === 'stderr').map(m => m.text).join(' ') }
}

test('JS read-after-write, final state only, original untouched and binary downloads', async () => {
  const result = await run('javascript', [
    'workspace.writeFile("original.txt", "a")',
    'workspace.writeFile("original.txt", "unchanged")',
    'workspace.writeFile("out/abc.txt", "one")',
    'workspace.writeFile("out/abc.txt", "two")',
    'console.assert(workspace.readFile("out/abc.txt") === "two")',
    'console.assert(workspace.listFiles().includes("out/abc.txt"))',
    'workspace.writeFile("empty/a.bin", new Uint8Array([0,1,255]))',
  ].join('\n'))
  assert.equal(result.ok, true, result.stderr)
  const pending = validateOutputs(result.outputs, tree)
  assert.deepEqual(pending.map(item => item.path), ['out/abc.txt', 'empty/a.bin'])
  const next = acceptOutputs(tree, pending)
  assert.equal(next.files['out/abc.txt'], 'two')
  assert.equal(tree.files['out/abc.txt'], undefined)
  assert.ok(next.folders.includes('out'))
  assert.ok(binary(next.files['empty/a.bin']))
  assert.deepEqual(singleFile('a.bin', next.files['empty/a.bin'], []).bytes, new Uint8Array([0,1,255]))
})

test('real Pyodide captures nested, modified, binary and empty files but no deletions or outside paths', async () => {
  const python = await loadPyodide()
  const result = await run('python', [
    'from pathlib import Path',
    'Path("src/new").mkdir()',
    'Path("src/new/π.txt").write_text("hello")',
    'Path("src/test.js").unlink()',
    'Path("original.txt").write_text("changed")',
    'Path("empty/output").touch()',
    'Path("data.bin").write_bytes(bytes([0, 255, 1]))',
    'Path("/tmp/outside").write_text("outside")',
    'Path("shortcut").symlink_to("/tmp/outside")',
  ].join('\n'), python)
  assert.match(result.stderr, /1 unsupported/)
  const pending = validateOutputs(result.outputs, tree)
  assert.deepEqual(pending.map(item => item.path).sort(), ['data.bin', 'empty/output', 'original.txt', 'src/new/π.txt'])
  const next = acceptOutputs(tree, pending)
  assert.equal(next.files['src/test.js'], '')
  assert.equal(next.files['original.txt'], 'changed')
  assert.equal(next.files['empty/output'], '')
  assert.deepEqual(unpack(next.files['data.bin']), new Uint8Array([0, 255, 1]))
})

test('failed runs keep partial files pending and invalid worker writes fail', async () => {
  const result = await run('javascript', 'workspace.writeFile("new", "x"); workspace.writeFile("../bad", "oops")')
  assert.equal(result.ok, false)
  assert.deepEqual(result.outputs, [output('new', 'x')])
  assert.equal(tree.files.new, undefined)
})

test('host verifies relative paths, payload types, collisions, sizes and aggregate budgets', () => {
  for (const path of ['../foo','/abc','a\\c','a/%2e%2e/file','foo//bar','a/./b','a/.. /b','c:bad','x\u0000y','a/__proto__/b','x'.repeat(241),'src','original.txt/child']) {
    assert.throws(() => validateOutputs([output(path,'a')], tree))
  }
  for (const raw of [null, {}, [null], [{ path: 'a', content: 'bad' }], [output('a','x'),output('a','y')],
    [output('a','x'.repeat(750001))], Array(501).fill(output('a','x'))])
    assert.throws(() => validateOutputs(raw, tree))
  assert.throws(() => validateOutputs([output('a','x')], tree, [{ changes: [{ size: limits.bytes }] }]), /8 MiB/)
  assert.deepEqual(validateOutputs([output('original.txt','unchanged')], tree), [])
})

test('accepting selected files protects later edits and preserves the rest', () => {
  const pending = validateOutputs([output('original.txt','generated'), output('b','x')], tree)
  const later = { ...tree, files: { ...tree.files, 'original.txt': 'user edit' } }
  assert.throws(() => acceptOutputs(later, pending), /workspace changed/)
  const accepted = acceptOutputs(later, [pending[0]], true)
  assert.equal(accepted.files['original.txt'], 'generated')
  assert.equal(accepted.files.b, undefined)
  assert.equal(later.files['original.txt'], 'user edit')
})

test('single, selection and project downloads preserve exact safe bytes and exclude credentials', () => {
  const key = 'arbitrary-dummy-test-value'
  const files = { 'nested/a.md': 'π\r\n', 'nested/file': 'secret ' + key, [key + '.txt']: 'sensitive',
    '.env.local': 'secret', 'x.bin': pack(new Uint8Array([0,2,255])), 'test.pem': 'sensitive' }
  const filtered = zipFiles(files, ['empty', key], [key])
  const archive = unzipSync(filtered.bytes)
  assert.deepEqual(Object.keys(archive).sort(), ['empty/', 'nested/a.md', 'nested/file', 'x.bin'])
  assert.equal(strFromU8(archive['nested/a.md']), 'π\r\n')
  assert.equal(strFromU8(archive['nested/file']), 'secret [redacted]')
  assert.equal(singleFile('a.bin', pack(strToU8('\0' + key)), [key]), null)
  assert.deepEqual(archive['x.bin'], new Uint8Array([0,2,255]))
  assert.deepEqual(Object.keys(unzipSync(zipFiles({ 'nested/a.md': 'π' }, [], []).bytes)), ['nested/a.md'])
  assert.throws(() => zipFiles({ '../bad': 'x' }, [], []))
})

test('chat includes only message roles and markdown, code filenames cannot traverse', () => {
  const keys = ['custom-secret/qa']
  const md = chatMarkdown([
    { role:'user', text:'show source custom-secret/qa', id:'no-id', key:'do-not-include' },
    { role:'assistant', text:'~~~python\nprint(1)\n~~~\nAuthorization: Bearer dummy-authorization\nAPI_KEY="dummy-value"' },
  ], keys)
  assert.doesNotMatch(md, /custom-secret|dummy-|no-id|do-not-include/)
  assert.match(md, /## You[\s\S]*## Rev9 agent[\s\S]*~~~python\nprint\(1\)\n~~~/)
  assert.equal(snippetName('python'), 'snippet.py')
  assert.equal(snippetName('../../key'), 'snippet.txt')
  assert.equal(redact('print("hello")\n', keys), 'print("hello")\n')
  assert.doesNotMatch(redact('sk-ant-testing123456 custom-secret%2Fqa', keys), /testing|secret/)
})

test('binary size limit and readback preserve earlier valid output', async () => {
  const result = await run('javascript', [
    'workspace.writeFile("empty/b", new Uint8Array([0,1,2]))',
    'console.assert(workspace.readFile("empty/b") instanceof Uint8Array)',
    'workspace.writeFile("too-big",new Uint8Array(' + (limits.binaryBytes + 1) + '))',
  ].join('\n'))
  assert.match(result.stderr, /per-file limit/)
  assert.equal(result.outputs.length, 1)
  assert.equal(result.outputs[0].path, 'empty/b')
})

test('credential filtering keeps JSON parseable and does not replace environment lookups', () => {
  const json = JSON.stringify({ apiKey: 'made-up-value', Authorization: 'Bearer examplecredential', data: 'ok' })
  assert.deepEqual(JSON.parse(redact(json, [])), { apiKey: '[redacted]', Authorization: '[redacted]', data: 'ok' })
  const code = 'const apiKey = process.env.MY_KEY\n'
  assert.equal(redact(code, []), code)
  assert.doesNotMatch(redact('API key: private-secret', []), /private-secret/)
})

test('ordinary headings and project names stay intact', () => {
  assert.equal(redact('Basic usage\nSee task-documentation.md', []), 'Basic usage\nSee task-documentation.md')
})
