import { zipFiles } from './exports'
import { draftTree, writeFile } from './writes'
import { useWorkspace } from '../store/state'
import { matches } from './paths'

export function putFile(path: string, content: string, createOnly = false) {
  const draft = draftTree(useWorkspace.getState())
  writeFile(draft, path, content, createOnly)
  useWorkspace.setState(draft)
}

export function removePath(path: string) {
  const state = useWorkspace.getState()
  useWorkspace.setState({
    files: Object.fromEntries(Object.entries(state.files).filter(([item]) => !matches(item, path))),
    folders: state.folders.filter(item => !matches(item, path)),
    active: matches(state.active, path) ? '' : state.active,
  })
}

export function exportWorkspace(keys: string[]) {
  const { files, folders } = useWorkspace.getState()
  return zipFiles(files, folders, keys)
}
