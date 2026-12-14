import assert from 'node:assert/strict'
import test from 'node:test'
import { strToU8, zipSync } from 'fflate'
import { approvedTree, droppedFiles, EXPANDED_LIMIT, pickedFiles, prepareImport } from '../src/workspace/imports.ts'

const tree = { files: { 'old.txt': 'original', 'same.txt': 'abc' }, folders: ['src'] }
const file = (path, content) => ({ path, file: new File([content], path.split('/').at(-1)) })
const zip = (entries, level = 6) => file('test.ZIP', zipSync(entries, { level }))
const text = strToU8('test')
const wrap = bytes => file('test.zip', bytes)

test('review isolates changes, handles duplicates and requires opt-in for overwrite', async () => {
  const plan = await prepareImport([file('old.txt', 'new'), file('same.txt', 'abc'),
    zip({ 'src/a.js': text, 'empty/': new Uint8Array(), 'nested/file': text }),
    file('nested/file', 'duplicate'), file('zero', '')], tree)
  assert.deepEqual(tree, { files: { 'old.txt': 'original', 'same.txt': 'abc' }, folders: ['src'] })
  assert.deepEqual(plan.added, ['src/a.js', 'nested/file', 'zero'])
  assert.deepEqual(plan.folders, ['empty', 'nested'])
  assert.deepEqual(plan.overwrite, ['old.txt'])
  assert.deepEqual(plan.skipped.map(item => item.reason), ['Unchanged', 'Duplicate in import'])
  assert.equal(approvedTree(plan, tree, false).files['old.txt'], 'original')
  assert.equal(approvedTree(plan, tree, true).files['old.txt'], 'new')
  assert.equal(approvedTree(plan, tree, true).files['nested/file'], 'test')
  assert.throws(() => approvedTree(plan, { ...tree, files: { ...tree.files, other: '' } }, true), /Workspace changed/)
})

test('filters traversal, prototype keys, dependencies, nested archives and binary data', async () => {
  const bad = ['../bad', 'src/../../bad', '/root', 'D:/file', 'a\\b', 'src//x', 'src/./x',
    'src/__proto__/x', 'constructor/test', 'a/%2e%2e/file', ' src/x', '.git/config',
    'vendor/node_modules/a.js', '.GIT/hooks/x', 'logo.png', 'archive.zip']
  const plan = await prepareImport([zip({ ...Object.fromEntries(bad.map(p => [p, text])),
    'src/ok': text, 'src/null': new Uint8Array([0]), 'invalid': new Uint8Array([255]) }, 0),
    file('../bad', 'unsafe'), file('ok/.git/x', 'private')], tree)
  assert.deepEqual(plan.added, ['src/ok'])
  assert.deepEqual(plan.skipped.map(s => s.path), [...bad, 'src/null', 'invalid', '../bad', 'ok/.git/x'])
  assert.ok(plan.skipped.every(s => s.reason))
})

test('folder picker preserves root path, UTF-8, BOM and CRLF', async () => {
  const input = new File(['\ufeffनमस्ते\r\n'], 'code.ts')
  Object.defineProperty(input, 'webkitRelativePath', { value: 'root/src/code.ts' })
  const plan = await prepareImport(pickedFiles([input]), tree)
  assert.equal(plan.next.files['root/src/code.ts'], '\ufeffनमस्ते\r\n')
  assert.deepEqual(plan.folders, ['root', 'root/src'])
})

test('drop reads all directory batches, prunes excluded trees and supports mixed input', async () => {
  let reads = 0
  const child = name => ({ name, file: ok => ok(new File(['abc'], name)) })
  const batches = [[child('one')], [child('two'), { name: 'node_modules', isDirectory: true,
    createReader() { assert.fail('excluded tree opened') } }], []]
  const entry = { name: 'root', isDirectory: true, createReader: () => ({ readEntries: ok => ok(batches[reads++]) }) }
  const data = { items: [
    { kind: 'file', webkitGetAsEntry: () => entry, getAsFile: () => null },
    { kind: 'file', getAsFile: () => zip({ 'ok.md': text }).file },
  ] }
  const sources = droppedFiles(data)
  data.items = []
  const plan = await prepareImport(sources, tree)
  assert.equal(reads, 3)
  assert.deepEqual(plan.added, ['root/one','root/two','ok.md'])
  assert.deepEqual(plan.skipped, [{ path: 'root/node_modules', reason: 'Excluded directory' }])
})

test('shared character and tree limits work for both direct and ZIP files', async () => {
  const plan = await prepareImport([file('src', ''), file('old.txt/sub', 'bad'),
    file('large', 'a'.repeat(750001)), zip({ 'large2': strToU8('a'.repeat(750001)), 'ok': strToU8('π'.repeat(750000)) })], tree)
  assert.deepEqual(plan.added, ['ok'])
  assert.equal(plan.skipped.length, 4)
  assert.equal(plan.next.files.ok.length, 750000)
})

test('limits input, aggregate expanded size, entry count and cancellation', async () => {
  const many = Array.from({ length: 501 }, (_, i) => file(String(i), ''))
  await assert.rejects(prepareImport(many, tree), /500 files/)
  await assert.rejects(prepareImport([zip({ huge: new Uint8Array(EXPANDED_LIMIT + 1) })], tree), /8 MiB/)
  const big = 'A'.repeat(700000)
  const compressed = zip(Object.fromEntries(Array.from({ length: 11 }, (_, i) => [String(i), strToU8(big)])))
  await assert.rejects(prepareImport([file('a', big), compressed], tree), /8 MiB/)
  await assert.rejects(prepareImport([{ path: 'x.zip', file: { size: 17 * 1024 * 1024 } }], tree), /16 MiB/)
  await assert.rejects(prepareImport(many, tree, AbortSignal.abort()), { name: 'AbortError' })
})

test('malformed headers, changed local paths, corrupt data and forged inflated sizes reject the batch', async () => {
  const archive = zipSync({ 'abc': strToU8('x'.repeat(450000)) })
  const view = new DataView(archive.buffer)
  const central = view.getUint32(archive.length - 6, true)
  for (const index of [30, central + 16, central + 24 + 2]) {
    const changed = archive.slice()
    changed[index] = 0
    // Make both headers agree so the data checks must catch the forgery.
    if (index === central + 24 + 2) changed[22 + 2] = 0
    if (index === central + 16) changed[14] = 0
    assert.notDeepEqual(changed, archive)
    await assert.rejects(prepareImport([file('first', 'x'), wrap(changed)], tree), /Nothing imported/)
  }
  await assert.rejects(prepareImport([wrap(archive.slice(0, -1))], tree), /Nothing imported/)
  assert.equal(tree.files.first, undefined)
})

test('folder picker groups ignored dependency trees before counting entries', async () => {
  const deps = Array.from({ length: 10001 }, (_, i) => ({ webkitRelativePath: 'app/node_modules/lib/' + i }))
  const plan = await prepareImport(pickedFiles([...deps, new File(['keep'], 'ok.txt')]), tree)
  assert.deepEqual(plan.added, ['ok.txt'])
  assert.deepEqual(plan.skipped, [{ path: 'app/node_modules', reason: 'Excluded directory' }])
})
