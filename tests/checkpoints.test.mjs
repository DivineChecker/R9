import assert from 'node:assert/strict'
import test from 'node:test'
import { compareTask, latestTasks, planRevert, snapshot } from '../src/workspace/checkpoints.ts'
import { lineDiff } from '../src/workspace/lineDiff.ts'

const before = { files: { a: 'a\nb\n', gone: '', same: 'keep' }, folders: ['empty'], active: 'gone' }
const after = { files: { a: 'a\nc\n', 'lib/nested/file': '', same: 'keep' }, folders: ['empty', 'lib', 'lib/nested'], active: '' }
const task = compareTask('task', 1, 'completed', before, after)

test('snapshots stay independent of future changes and distinguish empty from absent', () => {
  const original = snapshot(before)
  const copy = snapshot(original)
  original.files.a = 'edited'
  original.folders.push('new')
  assert.deepEqual(copy, before)
  assert.deepEqual(task.changes, [
    { path: 'a', before: 'a\nb\n', after: 'a\nc\n' },
    { path: 'gone', before: '', after: null },
    { path: 'lib/nested/file', before: null, after: '' },
  ])
  assert.deepEqual(planRevert(task, after).next, before)
  assert.equal(planRevert(task, before).changed, false)
})

test('single-file revert preserves other results, then task revert skips restored paths', () => {
  const first = planRevert(task, after, 'a')
  assert.deepEqual(first.next.files, { ...after.files, a: before.files.a })
  const rest = planRevert(task, first.next)
  assert.equal(rest.pending.length, 2)
  assert.deepEqual(rest.conflicts, [])
  assert.deepEqual(rest.next, before)
})

test('later edits, recreated files and removed files require a warning', () => {
  const later = { ...after, files: { gone: 'recreated', 'lib/nested/file': 'edited', 'lib/other': 'unrelated' } }
  const all = planRevert(task, later)
  assert.deepEqual(all.conflicts, ['a', 'gone', 'lib/nested/file'])
  assert.deepEqual(planRevert(task, later, 'gone').conflicts, ['gone'])
  assert.equal(all.next.files['lib/other'], 'unrelated')
  assert.deepEqual(all.next.folders, ['empty','lib'])
  assert.equal(later.files.gone, 'recreated')
})

test('never remove unrelated descendants or overwrite a conflicting directory', () => {
  const current = { ...after, files: { ...after.files, 'gone/new': 'untouched' }, folders: [...after.folders, 'gone'] }
  const result = planRevert(task, current)
  assert.equal(result.next, null)
  assert.deepEqual(result.blocked, ['gone'])
  assert.equal(planRevert(task, current, 'a').next.files['gone/new'], 'untouched')
})

test('a task can replace a file with a folder and restore it atomically', () => {
  const a = { files: { name: 'original' }, folders: [], active: '' }
  const b = { files: { 'name/k': 'new' }, folders: ['name'], active: '' }
  const change = compareTask('x', 1, 'stopped', a, b)
  assert.deepEqual(planRevert(change, b).next, a)
  assert.equal(planRevert(change, b, 'name').next, null)
  const empty = compareTask('y', 2, 'failed', { ...a, folders: ['empty'] }, a)
  assert.deepEqual(planRevert(empty, a).next.folders, ['empty'])
})

test('line comparisons cover additions, removals, edits and final newlines', () => {
  const result = lineDiff(task.changes[0])
  assert.deepEqual(result.blocks.map(block => block.kind), ['same','minus','plus'])
  assert.equal(result.plus, 1)
  assert.equal(result.minus, 1)
  assert.equal(lineDiff({before:null,after:'a\nb'}).plus, 2)
  assert.equal(lineDiff({before:'a\nb',after:null}).minus, 2)
  assert.equal(lineDiff({before:'a',after:'a\n'}).minus, 1)
  assert.equal(lineDiff({before:null,after:''}).total, 0)
})

test('history deduplicates, orders newest first and retains only 20 tasks', () => {
  const tasks = Array.from({length:25}, (_, created) => ({ ...task, created, id:String(created) }))
  const result = latestTasks([...tasks, tasks[21]])
  assert.equal(result.length, 20)
  assert.equal(result[0].id, '24')
  assert.equal(result.at(-1).id, '5')
})
