import { createContext, useContext } from 'react'
import { strToU8 } from 'fflate'
import { messageOf } from '../shared'
import type { Chat, FilesMap } from '../store/types'
import { chatMarkdown, redact, singleFile, snippetName, zipFiles } from '../workspace/exports'
import { exportWorkspace } from '../workspace/files'

function save(name: string, bytes: Uint8Array, type = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type }))
  const anchor = Object.assign(document.createElement('a'), { href: url, download: name })
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}

export function downloads(providerKeys: string[], notify: (message: string) => void) {
  const keys = [...providerKeys, (import.meta.env.VITE_ANTHROPIC_API_KEY ?? '').trim()].filter(Boolean)
  const report = (message: string) => {
    if (document.querySelector('dialog[open]')) window.alert(message)
    else notify(message)
  }
  const protect = (action: () => void) => {
    try { action() } catch (error) { report(messageOf(error)) }
  }
  const warn = () => report('Sensitive content was redacted or excluded from this download.')
  return {
    file: (path: string, content: string) => protect(() => {
      const result = singleFile(path, content, keys)
      if (!result) { report('Download blocked for a sensitive file.'); return }
      save(result.name, result.bytes)
      if (result.redacted) warn()
    }),
    zip: (selection?: FilesMap) => protect(() => {
      const result = selection ? zipFiles(selection, [], keys) : exportWorkspace(keys)
      save(selection ? 'rev9-selection.zip' : 'rev9-workspace.zip', result.bytes, 'application/zip')
      if (result.filtered) warn()
    }),
    chat: (chat: Chat[]) => protect(() => {
      save('rev9-chat.md', strToU8(chatMarkdown(chat, keys)), 'text/markdown;charset=utf-8')
    }),
    code: (language: string, code: string) => protect(() => {
      const safe = redact(code, keys)
      save(snippetName(language), strToU8(safe))
      if (safe !== code) warn()
    }),
    artifact: (name: string, bytes: Uint8Array, format: 'pdf' | 'slides') => protect(() => {
      save(name, bytes, format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.presentationml.presentation')
    }),
    async copy(code: string) {
      const safe = redact(code, keys)
      try {
        await navigator.clipboard.writeText(safe)
        notify(safe === code ? 'Code copied' : 'Code copied with sensitive content redacted')
      } catch { notify('Clipboard unavailable. Select the code and copy it manually.') }
    },
  }
}

export const DownloadContext = createContext<ReturnType<typeof downloads> | null>(null)
export function useDownloads() {
  const api = useContext(DownloadContext)
  if (!api) throw new Error('Downloads are unavailable.')
  return api
}
