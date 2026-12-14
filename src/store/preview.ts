import { create } from 'zustand'
import type { PreviewLevel } from '../preview/frame'
import type { FilesMap } from './types'
import { terminal } from './state'

type Entry = { level: PreviewLevel; text: string }
export const usePreviewOutput = create<{ token: string; path: string; entries: Entry[]; ready: boolean; files: FilesMap | null }>(() => ({
  token: '', path: '', entries: [], ready: false, files: null,
}))

export function beginPreview(token: string, path: string, files: FilesMap) {
  usePreviewOutput.setState({ token, path, entries: [], ready: false, files })
  terminal('Preview · ' + path, 'meta')
}

export function previewLog(token: string, level: PreviewLevel, value: string) {
  const { token: current, path, entries } = usePreviewOutput.getState()
  if (token !== current || entries.length >= 200) return
  const text = value.slice(0, 2000)
  usePreviewOutput.setState({ entries: [...entries, { level, text }] })
  terminal('[Preview ' + path + ' · ' + level + '] ' + text, level === 'error' || level === 'warn' ? 'stderr' : 'stdout')
}
