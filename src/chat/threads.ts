import type { Chat, Workspace } from '../store/types'
import type { ChatOptions } from '../agent/types'

export const MAX_CHAT_TITLE = 120
export const MAX_CHAT_PROMPT = 18_000
export const CONTINUE_PROMPT = 'Continue the previous task from the progress saved in this chat and workspace.'
const legacyOutputLimit = 'The response reached its output limit. Ask the agent to continue.'

export function continuationOptions(item: Chat, fallback: ChatOptions): ChatOptions | undefined {
  if (item.role !== 'assistant') return
  if (item.outputLimit && item.outputLimit.mode !== 'Autopilot') return item.outputLimit
  if (item.text === legacyOutputLimit || item.text.endsWith('\n\n' + legacyOutputLimit)) {
    return fallback.mode === 'Autopilot' ? { ...fallback, mode: 'Code' } : fallback
  }
}

export function chatTitle(chat: Chat[], titles?: Record<string, string>) {
  const first = chat[0]
  if (first && titles && Object.hasOwn(titles, first.id) && typeof titles[first.id] === 'string')
    return titles[first.id]
  return first?.text.trim().replace(/\s+/g, ' ').slice(0, MAX_CHAT_TITLE) || 'Untitled chat'
}

export type ChatRevision = { kind: 'edit' | 'regenerate'; messageId: string }

export function revisionPrompt(chat: Chat[], revision: ChatRevision) {
  const index = chat.findIndex(item => item.id === revision.messageId)
  if (index < 0) return
  if (revision.kind === 'edit') return chat[index].role === 'user' ? { index, message: chat[index] } : undefined
  if (chat[index].role !== 'assistant') return
  for (let i = index - 1; i >= 0; i--) {
    if (chat[i].role === 'user') return { index: i, message: chat[i] }
  }
}

export function forkChat(state: Workspace, revision: ChatRevision, text: string, goalId: string, replyId: string, branchId: string) {
  const prompt = revisionPrompt(state.chat, revision)
  if (!prompt || !text.trim() || text.length > MAX_CHAT_PROMPT) return
  const prefix = state.chat.slice(0, prompt.index)
  if (prefix.length) prefix[0] = { ...prefix[0], id: branchId }
  const chat = [...prefix, { id: goalId, role: 'user', text } as const, { id: replyId, role: 'assistant', text: '' } as const]
  const retainContext = state.summarized <= prompt.index
  const suffix = revision.kind === 'edit' ? ' (edited)' : ' (regenerated)'
  const title = chatTitle(state.chat, state.titles).slice(0, MAX_CHAT_TITLE - suffix.length) + suffix
  return {
    chat,
    threads: [{ chat: state.chat, memory: state.memory, summarized: state.summarized }, ...state.threads],
    titles: { ...state.titles, [chat[0].id]: title },
    memory: retainContext ? state.memory : '',
    summarized: retainContext ? state.summarized : 0,
  }
}
