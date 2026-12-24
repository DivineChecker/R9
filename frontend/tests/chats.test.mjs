import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith('.') && !/\.\w+$/.test(name) ? name + '.ts' : name, context)
  },
})
const values = new Map()
Object.defineProperty(globalThis, 'localStorage', {
  value: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) },
})

const { deleteThread, log, renameThread, switchThread, useRuntime, useWorkspace } = await import('../src/store/state.ts')
const { workspaceDatabase } = await import('../src/store/workspaceDb.ts')
const { openWorkspace, flushWorkspace } = await import('../src/store/workspaceStorage.ts')
const { chatTitle, reviseChat, selectVersion } = await import('../src/chat/threads.ts')
const { highlightCode } = await import('../src/chat/highlight.ts')
await openWorkspace()
const db = workspaceDatabase()

const current = { chat: [{ id: 'current', role: 'user', text: 'Current conversation' }], memory: 'current summary', summarized: 1 }
const archived = { chat: [{ id: 'archived', role: 'user', text: 'Archived conversation' }], memory: 'archive summary', summarized: 1 }
const files = { 'notes.txt': 'saved content' }

test('deleting an archived chat leaves the current conversation and files intact', async () => {
  useWorkspace.setState({ ...current, threads: [archived], files })
  log('Current activity')

  assert.equal(deleteThread('archived'), true)
  assert.equal(deleteThread('archived'), false)
  assert.equal(await flushWorkspace(), true)
  const { workspace: persisted } = await db.read()
  assert.deepEqual(persisted.threads, [])
  assert.deepEqual(persisted.chat, current.chat)
  assert.equal(persisted.memory, current.memory)
  assert.deepEqual(persisted.files, files)
  assert.equal(useRuntime.getState().log.at(-1).text, 'Current activity')
})

test('deleting the active chat clears its context and keeps other chats selectable', async () => {
  useWorkspace.setState({ ...current, threads: [archived], files })
  log('Current activity')

  assert.equal(deleteThread('current'), true)
  assert.equal(await flushWorkspace(), true)
  const { workspace: persisted } = await db.read()
  assert.deepEqual(persisted.chat, [])
  assert.equal(persisted.memory, '')
  assert.equal(persisted.summarized, 0)
  assert.deepEqual(persisted.threads.filter(item => !item.fileId), [archived])
  assert.deepEqual(persisted.threads.find(item => item.fileId).tree.files, files)
  assert.deepEqual(persisted.files, {})
  assert.deepEqual(useRuntime.getState().log, [])

  switchThread('archived')
  switchThread('current')
  assert.deepEqual(useWorkspace.getState().chat, archived.chat)
  assert.equal(useWorkspace.getState().memory, archived.memory)
})

test('confirmed names survive persistence and switching, and deletion removes only the selected title', async () => {
  useWorkspace.setState({ ...current, threads: [archived], files, titles: {} })
  assert.equal(renameThread('missing', 'Missing'), false)
  assert.equal(renameThread('current', '  '), false)
  assert.equal(renameThread('current', 'x'.repeat(121)), false)
  assert.equal(renameThread('current', '  My   current chat  '), true)
  assert.equal(renameThread('archived', 'Past work'), true)
  assert.equal(await flushWorkspace(), true)
  const { workspace: persisted } = await db.read()
  assert.deepEqual(persisted.titles, { current: 'My current chat', archived: 'Past work' })
  assert.deepEqual(persisted.chat, current.chat)
  assert.deepEqual(persisted.threads, [archived])
  switchThread('archived')
  assert.equal(chatTitle(useWorkspace.getState().chat, useWorkspace.getState().titles), 'Past work')
  assert.equal(deleteThread('current'), true)
  assert.equal(await flushWorkspace(), true)
  const { workspace: after } = await db.read()
  assert.deepEqual(after.titles, { archived: 'Past work' })
  assert.deepEqual(after.files, {})
  const saved = after.threads.find(item => item.fileId)
  assert.deepEqual(saved.tree.files, files)
  switchThread(saved.fileId)
  assert.deepEqual(useWorkspace.getState().files, files)
  assert.deepEqual(useWorkspace.getState().chat, [])
})

test('regenerating and editing keep a single chat with independent versions and summaries', async () => {
  const initial = [
    { id: 'first', role: 'user', text: 'First turn' },
    { id: 'checkpoint', role: 'assistant', text: 'First reply' },
    { id: 'second', role: 'user', text: 'Second turn' },
    { id: 'reply', role: 'assistant', text: 'Second reply' },
    { id: 'third', role: 'user', text: 'Later turn' },
  ]
  const state = { ...useWorkspace.getState(), chat: initial, threads: [archived], memory: 'First turn summary', summarized: 2, titles: { first: 'First project' } }
  const retry = reviseChat(state, { kind: 'regenerate', messageId: 'reply' }, 'Second turn', 'new-user', 'new-reply')
  assert.deepEqual(retry.chat.map(item => item.id), ['first', 'checkpoint', 'new-user', 'new-reply'])
  assert.equal(retry.chatVersions.first.others[0].chat, initial)
  assert.equal(retry.memory, state.memory)
  assert.equal(retry.summarized, 2)
  const edit = reviseChat({ ...state, ...retry }, { kind: 'edit', messageId: 'first' }, 'Edited turn', 'edit-user', 'edit-reply')
  assert.deepEqual(edit.chat.map(item => item.text), ['Edited turn', ''])
  assert.equal(edit.chat[0].id, 'first')
  assert.equal(edit.memory, '')
  assert.equal(edit.summarized, 0)
  assert.equal(reviseChat(state, { kind: 'regenerate', messageId: 'second' }, 'No reply', 'u', 'r'), undefined)
  useWorkspace.setState({ ...state, ...edit })
  assert.equal(await flushWorkspace(), true)
  const { workspace: saved } = await db.read()
  assert.deepEqual(saved.threads, [archived])
  assert.equal(chatTitle(saved.chat, saved.titles), 'First project')
  assert.equal(saved.chatVersions.first.index, 2)
  assert.equal(selectVersion(saved, 3), undefined)
  const original = selectVersion(saved, 0)
  assert.deepEqual(original.chat, initial)
  assert.equal(original.memory, state.memory)
  assert.deepEqual(selectVersion({ ...saved, ...original }, 1).chat, retry.chat)
  assert.deepEqual(selectVersion({ ...saved, ...original }, 2).chat, edit.chat)
  switchThread('archived')
  assert.equal(deleteThread('first'), true)
  assert.deepEqual(useWorkspace.getState().chatVersions, {})
  assert.deepEqual(useWorkspace.getState().files, {})
  assert.deepEqual(useWorkspace.getState().threads.find(thread => thread.fileId).tree.files, state.files)
})

test('chat code highlighting uses language aliases and returns spans of the original text', async () => {
  for (const [language, code, keyword] of [
    ['ts', 'const answer: number = 42', 'const'],
    ['py', 'def answer():\n    return 42\n', 'def'],
    ['bash', 'if true; then echo yes; fi\n', 'if'],
  ]) {
    const tokens = await highlightCode(language, code)
    assert.ok(tokens.some(({ from, to, style }) => code.slice(from, to) === keyword && style))
    assert.ok(tokens.every(({ from, to }, i) => from >= (tokens[i - 1]?.to ?? 0) && to <= code.length))
  }
  assert.deepEqual(await highlightCode('unrecognized', '<untrusted>'), [])
  assert.deepEqual(await highlightCode('js', 'a'.repeat(120_001)), [])
})

test('new chats isolate same-name files, tabs, pending output and preview state, including after IndexedDB reload', async () => {
  const { openFile, editFile, useEditor } = await import('../src/store/editor.ts')
  const { beginPreview, usePreviewOutput } = await import('../src/store/preview.ts')
  const first = { 'index.html': 'first' }
  useWorkspace.setState({ ...current, threads: [], files: first, folders: ['first'], active: 'index.html' })
  beginPreview('first', 'index.html', first)
  openFile('index.html')
  editFile('index.html', 'unsaved')
  useRuntime.setState({ pending: [{ id: 'private output' }], terminal: [{ text: 'private log' }] })
  switchThread()
  assert.deepEqual(useWorkspace.getState().files, {})
  assert.deepEqual(useWorkspace.getState().folders, [])
  assert.equal(useWorkspace.getState().active, '')
  assert.deepEqual(useEditor.getState().tabs, [])
  assert.deepEqual(useRuntime.getState().pending, [])
  assert.deepEqual(useRuntime.getState().terminal, [])
  assert.equal(usePreviewOutput.getState().files, null)
  useWorkspace.setState({ ...archived, files: { 'index.html': 'second' }, folders: ['second'], active: 'index.html' })
  openFile('index.html')
  assert.equal(useEditor.getState().tabs[0].text, 'second')
  switchThread('current')
  assert.deepEqual(useWorkspace.getState().files, first)
  assert.equal(useEditor.getState().tabs[0].text, 'unsaved')
  assert.equal(useRuntime.getState().pending[0].id, 'private output')
  assert.equal(await flushWorkspace(), true)
  const { workspace } = await db.read()
  assert.equal(workspace.threads[0].tree.files['index.html'], 'second')
  assert.ok(!JSON.stringify(workspace).includes('unsaved'))
  useWorkspace.setState(workspace, true)
  switchThread('archived')
  assert.deepEqual(useWorkspace.getState().folders, ['second'])
  assert.equal(useWorkspace.getState().files['index.html'], 'second')
  assert.deepEqual(useRuntime.getState().pending, [])
})

test('legacy loose files remain recoverable without leaking into older chats', async () => {
  const { isolateLegacyFiles } = await import('../src/store/state.ts')
  const previous = { ...useWorkspace.getState(), chat: [], threads: [archived], files, active: 'notes.txt' }
  const migrated = isolateLegacyFiles(previous)
  assert.deepEqual(migrated.files, {})
  const saved = migrated.threads.find(item => item.fileId)
  assert.deepEqual(saved.tree.files, files)
  assert.equal(isolateLegacyFiles(migrated), migrated)
  const imported = { ...migrated, files: { 'new.txt': 'new' } }
  assert.equal(isolateLegacyFiles(imported), imported)
  useWorkspace.setState(migrated, true)
  switchThread('archived')
  assert.deepEqual(useWorkspace.getState().files, {})
  switchThread(saved.fileId)
  assert.deepEqual(useWorkspace.getState().files, files)
  assert.equal(useWorkspace.getState().memory, '')
})
