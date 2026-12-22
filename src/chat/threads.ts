import type { Chat, Workspace } from '../store/types'
import type { ChatOptions } from '../agent/types'

export const MAX_CHAT_TITLE = 120
export const MAX_CHAT_PROMPT = 18_000
export const CONTINUE_PROMPT = 'Continue the previous task from the progress saved in this chat and workspace.'
const legacyOutputLimit = 'The response reached its output limit. Ask the agent to continue.'

export function continuationOptions(item: Chat, fallback: ChatOptions): ChatOptions | undefined {
  if (item.role !== 'assistant') return
  if (item.pausedCode) return item.pausedCode.options
  if (item.text === 'Model round limit reached.') return { ...fallback, mode: 'Code' }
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

// The active transcript stays in the normal chat fields. Alternate versions
// retain their own summaries and messages without occupying sidebar entries.
function allVersions(state: Workspace) {
  const { chat, memory, summarized } = state
  const versions = state.chatVersions?.[chat[0].id]
  const snapshots = versions?.others.slice() ?? []
  snapshots.splice(versions?.index ?? 0, 0, { chat, memory, summarized })
  return snapshots
}

export function reviseChat(state: Workspace, revision: ChatRevision, text: string, goalId: string, replyId: string) {
  const prompt = revisionPrompt(state.chat, revision)
  if (!prompt || !text.trim() || text.length > MAX_CHAT_PROMPT) return
  const id = state.chat[0].id
  const others = allVersions(state)
  const prefix = state.chat.slice(0, prompt.index)
  const chat: Chat[] = [
    ...prefix,
    { id: prompt.index === 0 ? id : goalId, role: 'user', text },
    { id: replyId, role: 'assistant', text: '' },
  ]
  const retainContext = state.summarized <= prompt.index
  return {
    chat,
    chatVersions: { ...state.chatVersions, [id]: { index: others.length, others } },
    memory: retainContext ? state.memory : '',
    summarized: retainContext ? state.summarized : 0,
  }
}

export function selectVersion(state: Workspace, index: number) {
  const id = state.chat[0]?.id
  const versions = state.chatVersions?.[id]
  if (!versions || !Number.isInteger(index) || index === versions.index || index < 0 || index > versions.others.length) return
  const others = allVersions(state)
  const [selected] = others.splice(index, 1)
  return { ...selected, chatVersions: { ...state.chatVersions, [id]: { index, others } } }
}
