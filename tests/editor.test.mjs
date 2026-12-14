import assert from 'node:assert/strict'
import test from 'node:test'
import { registerHooks } from 'node:module'
import { closeTab, conflictingDraft, dirtyTab, editTab, emptyEditor, openTab, syncTabs } from '../src/workspace/editor.ts'
import { pack } from '../src/workspace/content.ts'

const files = { 'a.py': 'first', 'b.py': 'second', 'empty.md': '' }
const first = openTab(emptyEditor, 'a.py', files)
const edited = editTab(first, 'a.py', 'local draft')
const background = openTab(edited, 'b.py', files)

test('tabs preserve independent drafts, do not duplicate, and close to a neighbor', () => {
  const state = openTab(background, 'a.py', files)
  assert.equal(state.tabs.length, 2)
  assert.equal(state.tabs[0].text, 'local draft')
  assert.equal(files['a.py'], 'first')
  assert.equal(state.tabs[1].text, 'second')
  assert.equal(closeTab(state, 'a.py').current, 'b.py')
  assert.equal(closeTab(first, 'a.py'), emptyEditor)
  assert.equal(openTab(first, 'missing', files), first)
  assert.equal(openTab(first, 'binary', { binary: pack(new Uint8Array([0])) }), first)
})

test('matching saves preserve undo state, clean updates reload, empty files are valid', () => {
  assert.equal(dirtyTab(editTab(edited, 'a.py', files['a.py']).tabs[0]), false)
  const saved = syncTabs(edited, { ...files, 'a.py': 'local draft' })
  assert.equal(dirtyTab(saved.tabs[0]), false)
  assert.equal(saved.tabs[0].version, 0)
  const clean = syncTabs(saved, { 'a.py': '' })
  assert.equal(clean.tabs[0].text, '')
  assert.equal(clean.tabs[0].version, 1)
  assert.equal(syncTabs(clean, {}), emptyEditor)
})

test('external changes and removals preserve a local draft until review', () => {
  const external = syncTabs(background, { 'a.py': 'new', 'b.py': 'changed' })
  assert.equal(external.tabs[0].text, 'local draft')
  assert.equal(external.tabs[1].text, 'changed')
  assert.ok(dirtyTab(editTab(external, 'a.py', 'first').tabs[0]))
  assert.equal(syncTabs(edited, {}).tabs[0].text, 'local draft')
  assert.equal(syncTabs(edited, {}, 'a.py'), emptyEditor)
  const chosen = syncTabs(external, { 'a.py': 'new', 'b.py': 'changed' }, 'a.py')
  assert.equal(chosen.tabs[0].text, 'new')
  assert.ok(!dirtyTab(chosen.tabs[0]))
})

test('conflicts include background tabs and only divergent versions', () => {
  assert.deepEqual(conflictingDraft(background, 'a.py', 'first', 'agent'), { path: 'a.py', before: 'local draft', after: 'agent' })
  assert.equal(conflictingDraft(background, 'a.py', 'first', 'first'), undefined)
  assert.equal(conflictingDraft(background, 'a.py', 'first', 'local draft'), undefined)
  assert.equal(conflictingDraft(background, 'b.py', 'second', 'agent'), undefined)
})

// Resolve the app's extensionless TypeScript imports for these Node-only tests.
const loader = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('.ts') && /^\.{1,2}\/.*\/?[a-z]+$/i.test(specifier) && !specifier.endsWith('.ts'))
      return next(specifier + '.ts', context)
    return next(specifier, context)
  },
})
const { createToolSession, tools } = await import('../src/agent/tools.ts')
const { useWorkspace } = await import('../src/store/state.ts')
const { useEditor, editFile } = await import('../src/store/editor.ts')
const { startCheckpoint, recordManualSave, useCheckpoints } = await import('../src/store/checkpoints.ts')
loader.deregister()

function session(approve, state = background) {
  useWorkspace.setState({ files: { ...files }, folders: [], active: 'b.py' })
  useEditor.setState({ ...state, visible: false })
  const { toolCall } = createToolSession(tools, new AbortController().signal, approve, 0)
  return (name, content = 'agent') => toolCall({ name, id: 'test', input: { path: 'a.py', content } })
}

test('keeping a draft blocks repeat writes and deletes without returning draft content to the model', async () => {
  const requests = []
  const call = session(async request => { requests.push(request); return false })
  assert.match((await call('readFile')).content, /first/)
  for (const name of ['writeFile', 'writeFile', 'deleteFile']) {
    const result = await call(name)
    assert.equal(result.is_error, true)
    assert.doesNotMatch(result.content, /local draft/)
  }
  assert.equal(requests.length, 1)
  assert.equal(requests[0].diff.before, 'local draft')
  assert.equal(useWorkspace.getState().files['a.py'], 'first')
  assert.equal(useEditor.getState().tabs[0].text, 'local draft')
})

test('accepting an agent write refreshes the correct tab and clears its marker', async () => {
  const call = session(async request => request.confirm === 'Use agent version')
  assert.ok(!(await call('writeFile')).is_error)
  assert.equal(useWorkspace.getState().files['a.py'], 'agent')
  const editor = useEditor.getState()
  assert.equal(editor.current, 'b.py')
  assert.equal(editor.tabs[0].text, 'agent')
  assert.ok(!dirtyTab(editor.tabs[0]))
})

test('approval cannot discard newer edits, and deletion needs explicit approval', async () => {
  const call = session(async () => { editFile('a.py', 'newer'); return true })
  assert.equal((await call('writeFile')).is_error, true)
  assert.equal(useEditor.getState().tabs[0].text, 'newer')
  const remove = session(async request => request.confirm === 'Delete and discard edits')
  assert.ok(!(await remove('deleteFile')).is_error)
  assert.equal(useWorkspace.getState().files['a.py'], undefined)
  assert.equal(useEditor.getState().tabs.length, 1)
})

test('manual saves during a task are protected from later task reverts', async () => {
  const call = session(async () => true)
  const finish = startCheckpoint('checkpoint-test')
  useWorkspace.setState({ files: { ...files, 'a.py': 'local draft' } })
  recordManualSave('a.py', 'local draft')
  await call('writeFile')
  finish('completed')
  assert.deepEqual(useCheckpoints.getState().tasks[0].changes, [{ path: 'a.py', before: 'local draft', after: 'agent' }])
})
