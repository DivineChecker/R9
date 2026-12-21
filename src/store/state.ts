import type { TestRun } from '../testing/run'
import type { PendingRun } from '../sandbox/outputs'
import { create } from 'zustand'
import type { RunResult } from '../sandbox/types'
import { MAX_CHAT_TITLE, selectVersion } from '../chat/threads'
import { uid } from '../shared'
import { INITIAL_FILES } from '../workspace/starter'
import type { LogItem, PlanStep, TermItem, Thread, Workspace } from './types'

export const initialWorkspace: Workspace = {
  files: INITIAL_FILES, folders: ['src', 'tests'], active: 'src/main.py',
  threads: [], chat: [], memory: '', summarized: 0, tokens: { input: 0, output: 0 },
}

export const useWorkspace = create<Workspace>(() => initialWorkspace)

export const useRuntime = create<{
  contextUsage?: { used: number; limit: number }; chatEpoch: number; taskId: string | null; testRun: TestRun | null; execution: number; pending: PendingRun[]; terminal: TermItem[]; log: LogItem[]; plan: PlanStep[]; stage: string; lastResult: RunResult | null;
}>(() => ({
  chatEpoch: 0, taskId: null, testRun: null, execution: 0, pending: [], terminal: [],
  log: [], plan: [], stage: '', lastResult: null,
}))

export const log = (text: string, kind: LogItem['kind'] = 'info') => useRuntime.setState(state => ({
  log: [...state.log.slice(-199), { id: uid(), at: new Date().toLocaleTimeString([], { hour12: false }), text, kind }],
}))

export const startExecution = () => useRuntime.setState(state => ({ execution: state.execution + 1 }))

export const terminal = (text: string, kind: TermItem['kind'] = 'stdout') => useRuntime.setState(state => ({
  terminal: [...state.terminal.slice(-399), { id: uid(), kind, text }],
}))

function blankChat() {
  return { chat: [], memory: '', summarized: 0, files: {}, folders: [], active: '', github: undefined, lastPassing: undefined }
}

function archive(state: Workspace, filesOnly = false): Thread | undefined {
  const { files, folders, active, github, chat, memory, summarized, lastPassing } = state
  const tree = { files, folders, active, github, ...(lastPassing && { lastPassing }) }
  if (chat.length && !filesOnly) return { chat, memory, summarized, tree }
  if (Object.keys(files).length || folders.length || github)
    return { chat: [], memory: '', summarized: 0, tree, fileId: uid() }
}

// Older versions only stored one tree. Keep it with the open chat. If there
// was no active chat, park the files separately instead of assigning ownership.
export function isolateLegacyFiles(state: Workspace): Workspace {
  if (state.chat.length || !state.threads.some(thread => !thread.tree)) return state
  const loose = archive(state)
  const threads = state.threads.map(withTree)
  if (loose) threads.unshift(loose)
  return { ...state, ...blankChat(), threads }
}

function withTree(thread: Thread): Thread {
  return thread.tree ? thread : { ...thread, tree: { files: {}, folders: [], active: '' } }
}

// Switching the tree and transcript in one update keeps IndexedDB snapshots consistent.
export function changedThread(next: Workspace, previous: Workspace) {
  return next.threads !== previous.threads && next.chat !== previous.chat
}

function clearConversationActivity() {
  useRuntime.setState({ plan: [], log: [], terminal: [], lastResult: null })
}

export function switchVersion(index: number) {
  const next = selectVersion(useWorkspace.getState(), index)
  if (!next) return
  useWorkspace.setState(next)
  clearConversationActivity()
}

export function switchThread(id?: string) {
  const state = useWorkspace.getState()
  if (id && id === state.chat[0]?.id) return
  const target = id ? state.threads.find(item => (item.chat[0]?.id ?? item.fileId) === id) : undefined
  if (id && !target) return
  const threads = state.threads.filter(item => item !== target).map(withTree)
  const previous = archive(state)
  if (previous) threads.unshift(previous)
  const { files, folders, active, github } = target?.tree ?? blankChat()
  const { chat, memory, summarized } = target ?? blankChat()
  useWorkspace.setState({ files, folders, active, github, threads, chat, memory, summarized, lastPassing: target?.tree?.lastPassing })
  clearConversationActivity()
}

export function renameThread(id: string, name: string): boolean {
  const title = name.trim().replace(/\s+/g, ' ')
  const { chat, threads } = useWorkspace.getState()
  if (!title || title.length > MAX_CHAT_TITLE ||
    (chat[0]?.id !== id && !threads.some(thread => thread.chat[0]?.id === id))) return false
  useWorkspace.setState(state => ({ titles: { ...state.titles, [id]: title } }))
  return true
}

export function deleteThread(id: string): boolean {
  const { chat, threads, titles } = useWorkspace.getState()
  const nextTitles = { ...titles }
  const chatVersions = { ...useWorkspace.getState().chatVersions }
  delete chatVersions[id]
  delete nextTitles[id]
  if (chat[0]?.id === id) {
    const loose = archive(useWorkspace.getState(), true)
    useWorkspace.setState({ ...blankChat(), threads: loose ? [loose, ...threads] : threads.slice(), titles: nextTitles, chatVersions })
    clearConversationActivity()
    return true
  }

  const remaining = threads.filter(item => item.chat[0]?.id !== id)
  if (remaining.length === threads.length) return false
  const removed = threads.find(thread => thread.chat[0]?.id === id)
  if (removed?.tree && (Object.keys(removed.tree.files).length || removed.tree.folders.length || removed.tree.github))
    remaining.unshift({ fileId: uid(), chat: [], memory: '', summarized: 0, tree: removed.tree })
  useWorkspace.setState({ threads: remaining, titles: nextTitles, chatVersions })
  return true
}
