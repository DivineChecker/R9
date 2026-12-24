import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { IDBObjectStore } from 'fake-indexeddb'

registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith('.') && !/\.\w+$/.test(name) ? name + '.ts' : name, context)
  },
})
const storage = new Map()
Object.defineProperty(globalThis, 'localStorage', {
  value: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
})

const { changeProject, flushWorkspace, openWorkspace, useProjects } = await import('../src/store/workspaceStorage.ts')
const { useRuntime, useWorkspace } = await import('../src/store/state.ts')
const { editFile, openFile, useEditor } = await import('../src/store/editor.ts')
const { prepareAutopilotCheckpoint, retryCheckpoints, startCheckpoint, useCheckpoints } = await import('../src/store/checkpoints.ts')
const { defaultConfig, newRun, saveAutopilot, useAutopilot } = await import('../src/store/autopilot.ts')
const { FIRST_PROJECT, emptyWorkspace } = await import('../src/store/projectTypes.ts')
const { WORKSPACE_DATABASE, workspaceDatabase, WorkspaceConflict } = await import('../src/store/workspaceDb.ts')
const { readLegacyCheckpoints } = await import('../src/store/legacyCheckpoints.ts')
const { snapshot, compareTask } = await import('../src/workspace/checkpoints.ts')

const first = {
  ...emptyWorkspace,
  files: { 'a.js': 'original' }, folders: ['empty'], active: 'a.js',
  chat: [{ id: 'original-chat', role: 'user', text: 'Original chat' }],
  threads: [{ chat: [{ id: 'archive', role: 'user', text: 'Archived' }], memory: 'Archived context', summarized: 1 }],
  titles: { 'original-chat': 'Original title' }, memory: 'Original context', summarized: 1,
  tokens: { input: 3, output: 2 },
}
const previous = { ...snapshot(first), files: { 'a.js': 'prior' } }
const checkpoint = compareTask('legacy-task', 2, 'completed', previous, first)
const baseline = { id: 'first-run', created: 3, before: snapshot(first) }
const firstRun = { ...newRun({ id: 'first-run', thread: 'original-chat', goalId: 'original-chat', detail: 'Quick', config: defaultConfig }), checkpointReady: true }

function seed(name, version, write) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(name, version)
    open.onerror = () => reject(open.error)
    open.onupgradeneeded = () => write(open.result)
    open.onsuccess = () => { open.result.close(); resolve() }
  })
}

test('migration, independent sessions, safe copies, and durable deletion', async t => {
  await seed(WORKSPACE_DATABASE, 1, db => {
    db.createObjectStore('workspace').put({ revision: 'legacy', workspace: first, verified: true, legacyDigest: null }, 'current')
  })
  await seed('rev9-studio-checkpoints-v1', 2, db => {
    db.createObjectStore('tasks', { keyPath: 'id' }).put(checkpoint)
    db.createObjectStore('autopilot-baseline').put(baseline, 'current')
  })
  storage.set('rev9-studio-autopilot-v1', JSON.stringify({ config: defaultConfig, run: firstRun }))
  await openWorkspace()
  const db = workspaceDatabase()
  assert.equal(useProjects.getState().active, FIRST_PROJECT)
  assert.deepEqual(useWorkspace.getState(), first)
  assert.equal(useAutopilot.getState().run.status, 'paused')
  assert.deepEqual(await prepareAutopilotCheckpoint('first-run', true), baseline)
  assert.equal(await retryCheckpoints(), true)
  assert.deepEqual(useCheckpoints.getState().tasks, [checkpoint])
  assert.deepEqual((await readLegacyCheckpoints()).tasks, [])

  openFile('a.js')
  editFile('a.js', 'unsaved editor draft')
  useRuntime.setState({ terminal: [{ id: 'a', kind: 'stdout', text: 'first output' }] })
  await changeProject({ kind: 'create', name: ' Second  Project ' })
  const second = useProjects.getState().active
  assert.deepEqual(useWorkspace.getState(), emptyWorkspace)
  assert.equal(useEditor.getState().tabs.length, 0)
  assert.deepEqual(useRuntime.getState().terminal, [])
  assert.deepEqual(useCheckpoints.getState().tasks, [])
  assert.equal(useAutopilot.getState().run, null)

  const finish = startCheckpoint('second-task')
  useWorkspace.setState({ files: { 'a.js': 'from second' }, active: 'a.js', memory: 'Second context' })
  const savedCheckpoint = finish('completed')
  const secondRun = { ...firstRun, id: 'second-run', status: 'paused' }
  assert.equal(saveAutopilot({ run: secondRun }), true)
  await changeProject({ kind: 'rename', id: second, name: 'Renamed second' })
  assert.equal((await db.project()).directory.projects.at(-1).name, 'Renamed second')
  assert.equal(await retryCheckpoints(), true)
  assert.deepEqual((await db.history(second)).tasks, [savedCheckpoint])

  await changeProject({ kind: 'open', id: FIRST_PROJECT })
  assert.deepEqual(useWorkspace.getState(), first)
  assert.equal(useEditor.getState().tabs[0].text, 'unsaved editor draft')
  assert.equal(useRuntime.getState().terminal[0].text, 'first output')
  assert.equal(useAutopilot.getState().run.id, 'first-run')
  await retryCheckpoints()
  assert.deepEqual(useCheckpoints.getState().tasks, [checkpoint])

  await changeProject({ kind: 'duplicate', id: FIRST_PROJECT, name: 'Copy' })
  const copy = useProjects.getState().active
  assert.deepEqual(useWorkspace.getState(), first)
  assert.equal(useEditor.getState().tabs.length, 0)
  assert.equal(useAutopilot.getState().run, null)
  assert.deepEqual(await db.history(copy), { tasks: [checkpoint] })
  useWorkspace.setState({ memory: 'Copied context edited' })
  assert.equal(await flushWorkspace(), true)
  assert.equal((await db.read(FIRST_PROJECT)).workspace.memory, 'Original context')

  const stub = t.mock.method(IDBObjectStore.prototype, 'put', function () { throw new DOMException('Full', 'QuotaExceededError') })
  await assert.rejects(changeProject({ kind: 'delete', id: copy }), /quota/)
  assert.equal(useProjects.getState().active, copy)
  assert.equal((await db.read(copy)).workspace.memory, 'Copied context edited')
  assert.deepEqual((await db.history(copy)).tasks, [checkpoint])
  stub.mock.restore()

  await changeProject({ kind: 'delete', id: copy })
  assert.equal(useProjects.getState().active, FIRST_PROJECT)
  assert.equal(await db.read(copy), undefined)
  await assert.rejects(db.history(copy, previous => previous), /deleted/)
  await changeProject({ kind: 'delete', id: FIRST_PROJECT })
  assert.equal(useProjects.getState().active, second)
  assert.deepEqual(useAutopilot.getState().run, secondRun)
  assert.equal((await db.project()).record.workspace.memory, 'Second context')
  await assert.rejects(db.save(first, 'legacy', FIRST_PROJECT), WorkspaceConflict)
  await changeProject({ kind: 'delete', id: second })
  const reopened = await workspaceDatabase().project()
  assert.equal(reopened.directory.projects.length, 1)
  assert.deepEqual(reopened.record.workspace, emptyWorkspace)
})

test('a stale revision cannot write another project or overwrite newer saved work', async () => {
  const db = workspaceDatabase('concurrent-project-test')
  await db.change(() => ({ revision: 'initial', workspace: emptyWorkspace, verified: true, legacyDigest: null }))
  await db.initializeProjects({ tasks: [] })
  const { directory, record } = await db.project()
  const left = directory.active
  const { directory: withNew, record: rightRecord } = await db.changeProject({ kind: 'create', name: 'Other' }, left, record.revision)
  const right = withNew.active
  await db.save({ ...emptyWorkspace, memory: 'Left notes' }, record.revision, left)
  await assert.rejects(db.changeProject({ kind: 'open', id: right }, left, record.revision), WorkspaceConflict)
  await db.save({ ...emptyWorkspace, memory: 'Right notes' }, rightRecord.revision, right)
  assert.equal((await db.read(left)).workspace.memory, 'Left notes')
  assert.equal((await db.read(right)).workspace.memory, 'Right notes')
})

test('a reviewed ZIP can start a new project without changing the current files', async () => {
  const { strToU8, zipSync } = await import('fflate')
  const { approvedTree, pickedFiles, prepareImport } = await import('../src/workspace/imports.ts')
  const current = useWorkspace.getState()
  const before = useProjects.getState().active
  const zip = new File([zipSync({ 'src/index.html': strToU8('<h1>Imported</h1>') })], 'example.zip')
  const plan = await prepareImport(pickedFiles([zip]), emptyWorkspace)
  const tree = approvedTree(plan, emptyWorkspace, false)
  await changeProject({ kind: 'create', name: 'Imported from ZIP', workspace: { ...emptyWorkspace, ...tree } })
  const imported = useProjects.getState().active
  assert.notEqual(imported, before)
  assert.equal(useWorkspace.getState().files['src/index.html'], '<h1>Imported</h1>')
  assert.deepEqual(useWorkspace.getState().chat, [])
  assert.deepEqual((await workspaceDatabase().history(imported)).tasks, [])
  assert.deepEqual((await workspaceDatabase().read(before)).workspace, current)
})
