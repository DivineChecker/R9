import { create } from 'zustand'
import { closeTab, editTab, emptyEditor, openTab, syncTabs, type EditorSession } from '../workspace/editor'
import { cleanPath } from '../workspace/paths'
import { changedThread, useWorkspace } from './state'

// Drafts are local to this tab. The agent, sandbox, ZIP export and persistence
// all continue to read only the saved workspace.
export const useEditor = create<EditorSession>(() => emptyEditor)

export function openFile(raw: string) {
  const path = cleanPath(raw)
  const workspace = useWorkspace.getState()
  useEditor.setState(state => openTab(state, path, workspace.files))
  if (useEditor.getState().current === path && workspace.active !== path && Object.hasOwn(workspace.files, path))
    useWorkspace.setState({ active: path })
}

export function editFile(path: string, text: string) {
  useEditor.setState(state => {
    const next = editTab(state, path, text)
    return state.tabs.some(tab => tab.path === path && tab.stale) ? syncTabs(next, useWorkspace.getState().files) : next
  })
}

export function closeFile(path: string) {
  useEditor.setState(state => closeTab(state, path))
  const current = useEditor.getState().current
  if (current && Object.hasOwn(useWorkspace.getState().files, current)) useWorkspace.setState({ active: current })
}

export function reloadFile(path: string) {
  useEditor.setState(state => syncTabs(state, useWorkspace.getState().files, path))
  const { current, visible } = useEditor.getState()
  if (visible && current && !useWorkspace.getState().active) openFile(current)
}

useWorkspace.subscribe((workspace, previous) => {
  if (workspace.files === previous.files || changedThread(workspace, previous)) return
  useEditor.setState(state => syncTabs(state, workspace.files))
  const { current, visible } = useEditor.getState()
  if (visible && current && !workspace.active && Object.hasOwn(workspace.files, current)) useWorkspace.setState({ active: current })
})
