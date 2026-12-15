import type { TestRun } from '../testing/run'
import type { PendingRun } from '../sandbox/outputs'
import { create } from 'zustand'
import type { RunResult } from '../sandbox/types'
import { MAX_CHAT_TITLE, selectVersion } from '../chat/threads'
import { uid } from '../shared'
import { INITIAL_FILES } from '../workspace/starter'
import type { LogItem, PlanStep, TermItem, Workspace } from './types'

export const initialWorkspace: Workspace = {
  files: INITIAL_FILES, folders: ['src', 'tests'], active: 'src/main.py',
  threads: [], chat: [], memory: '', summarized: 0, tokens: { input: 0, output: 0 },
}

export const useWorkspace = create<Workspace>(() => initialWorkspace)

export const useRuntime = create<{
  taskId: string | null; testRun: TestRun | null; execution: number; pending: PendingRun[]; terminal: TermItem[]; log: LogItem[]; plan: PlanStep[]; stage: string; lastResult: RunResult | null;
}>(() => ({
  taskId: null, testRun: null, execution: 0, pending: [], terminal: [],
  log: [], plan: [], stage: '', lastResult: null,
}))

export const log = (text: string, kind: LogItem['kind'] = 'info') => useRuntime.setState(state => ({
  log: [...state.log.slice(-199), { id: uid(), at: new Date().toLocaleTimeString([], { hour12: false }), text, kind }],
}))

export const startExecution = () => useRuntime.setState(state => ({ execution: state.execution + 1 }))

export const terminal = (text: string, kind: TermItem['kind'] = 'stdout') => useRuntime.setState(state => ({
  terminal: [...state.terminal.slice(-399), { id: uid(), kind, text }],
}))

const emptyConversation = { chat: [], memory: '', summarized: 0 }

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
  const target = id ? state.threads.find(item => item.chat[0]?.id === id) : undefined
  if (id && !target) return
  const threads = state.threads.filter(item => item !== target)
  const { chat, memory, summarized } = state
  if (chat.length) threads.unshift({ chat, memory, summarized })
  useWorkspace.setState({ threads, ...(target ?? emptyConversation) })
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
    useWorkspace.setState({ ...emptyConversation, titles: nextTitles, chatVersions })
    clearConversationActivity()
    return true
  }

  const remaining = threads.filter(item => item.chat[0]?.id !== id)
  if (remaining.length === threads.length) return false
  useWorkspace.setState({ threads: remaining, titles: nextTitles, chatVersions })
  return true
}
