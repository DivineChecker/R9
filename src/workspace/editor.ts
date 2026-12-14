import type { FilesMap } from '../store/types'
import { binary } from './content.ts'
import { own } from '../shared.ts'

export type EditorTab = { path: string; text: string; base: string; version: number; stale?: boolean }
export type EditorSession = { tabs: EditorTab[]; current: string; visible: boolean }
export const emptyEditor: EditorSession = { tabs: [], current: '', visible: false }

export function dirtyTab(tab: EditorTab) {
  return !!tab.stale || tab.text !== tab.base
}

export function openTab(state: EditorSession, path: string, files: FilesMap): EditorSession {
  if (state.tabs.some(tab => tab.path === path)) return { ...state, visible: true, current: path }
  if (!own(files, path) || binary(files[path])) return state
  return { tabs: [...state.tabs, { path, base: files[path], text: files[path], version: 0 }], current: path, visible: true }
}

export function closeTab(state: EditorSession, path: string): EditorSession {
  const index = state.tabs.findIndex(tab => tab.path === path)
  if (index < 0) return state
  const tabs = state.tabs.filter(tab => tab.path !== path)
  if (!tabs.length) return emptyEditor
  const current = state.current === path ? tabs[Math.min(index, tabs.length - 1)].path : state.current
  return { ...state, tabs, current }
}

export function editTab(state: EditorSession, path: string, text: string): EditorSession {
  return { ...state, tabs: state.tabs.map(tab => tab.path === path ? { ...tab, text } : tab) }
}

// Saved files are authoritative for clean tabs. Imports, restores and accepted
// sandbox results must not silently replace drafts, including background tabs.
export function syncTabs(state: EditorSession, files: FilesMap, force?: string) {
  let next = state
  for (const tab of state.tabs) {
    const { path, base, text } = tab
    const saved = own(files, path) ? files[path] : null
    if (path !== force) {
      if (base === saved && !tab.stale) continue
      if (dirtyTab(tab) && text !== saved) {
        const stale = saved !== base
        if (stale !== !!tab.stale) next = { ...next, tabs: next.tabs.map(t => t.path === path ? { ...t, stale } : t) }
        continue
      }
    }
    if (saved === null || binary(saved)) next = closeTab(next, path)
    else next = { ...next, tabs: next.tabs.map(t => t.path === path ? { path, text: saved, base: saved, version: t.version + Number(text !== saved) } : t) }
  }
  return next
}

export function conflictingDraft(state: EditorSession, path: string, current: string | null, incoming: string | null) {
  const tab = state.tabs.find(item => item.path === path)
  if (!tab || current === incoming || tab.text === current || tab.text === incoming) return
  return { path, before: tab.text, after: incoming }
}
