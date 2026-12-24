import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { EditorState } from '@codemirror/state'
import { oneDark } from '@codemirror/theme-one-dark'
import { EditorView, keymap, lineNumbers } from '@codemirror/view'
import { useCallback, useEffect, useRef, useState } from 'react'
import { FileIcon } from '../components/common'
import { languageOf } from '../workspace/paths'
import { syntaxLanguage } from '../workspace/syntax'
import { ACTIVE, useAction, useApi } from './api'
import type { ProjectContext } from './ProjectPage'

function CodeEditor({ path, text, locked, change }: { path: string; text: string; locked: boolean; change: (text: string) => void }) {
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let view: EditorView | undefined
    let gone = false
    void syntaxLanguage(languageOf(path), /\.[jt]sx$/.test(path)).then(language => {
      if (gone || !host.current) return
      view = new EditorView({ parent: host.current, state: EditorState.create({ doc: text, extensions: [lineNumbers(), history(), keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]), oneDark, EditorState.readOnly.of(locked),
        EditorView.contentAttributes.of({ 'aria-label': path }), ...(language ? [language] : []), EditorView.updateListener.of(u => { if (u.docChanged) change(u.state.doc.toString()) })] }) })
    })
    return () => { gone = true; view?.destroy() }
  }, [path, text, locked, change])
  return <div className="st-editor" ref={host} data-testid="code-editor" />
}

export function CodePanel({ state, reload }: ProjectContext) {
  const api = useApi()
  const { busy, act } = useAction()
  const [files, setFiles] = useState<string[] | null>(null)
  const [path, setPath] = useState('')
  const [text, setText] = useState<string | null>(null)
  const [draft, setDraft] = useState<string | null>(null)
  const base = `/projects/${state.project.id}/code`
  const active = ACTIVE.includes(state.run?.status ?? '')
  useEffect(() => { void act('list', async () => setFiles((await api.get<{ files: string[] }>(base)).files)) }, [act, api, base, state.run?.status])
  const open = (next: string) => void act('open', async () => { const file = await api.get<{ text: string | null }>(base + '/file?path=' + encodeURIComponent(next)); setPath(next); setText(file.text); setDraft(null) })
  const change = useCallback((value: string) => setDraft(value), [])
  return <div className="st-code">
    <div className="st-tree">{files?.map(f => <button key={f} aria-current={f === path} title={f} data-testid={'code-file-' + f} onClick={() => open(f)}><FileIcon path={f} size={14} /><span>{f}</span></button>)}
      {files && !files.length && <p className="st-empty">No files yet.</p>}{!files && <p className="st-empty">{busy ? 'Waking the computer' : 'Files are unavailable.'}</p>}</div>
    <div className="st-source">
      {path && <div className="st-bar"><span className="st-hint">{path}</span>{active ? <span className="st-hint">Read only while the agent works</span> : <button className="primary-button" data-testid="save-file-button" disabled={draft === null || !!busy} onClick={() => void act('save', async () => { await api.send('PUT', base + '/file', { path, text: draft }); setText(draft); setDraft(null); await reload() })}>Save</button>}</div>}
      {path && (text === null ? <p className="st-empty">This file cannot be shown as text.</p> : <CodeEditor path={path} text={text} locked={active} change={change} />)}
      {!path && <p className="st-empty st-blank">Choose a file.</p>}
    </div>
  </div>
}

export function TerminalPanel({ state }: ProjectContext) {
  const api = useApi()
  const { busy, act } = useAction()
  const [lines, setLines] = useState<string[]>([])
  const [command, setCommand] = useState('')
  const end = useRef<HTMLDivElement>(null)
  const base = '/projects/' + state.project.id
  useEffect(() => { void end.current?.scrollIntoView({ block: 'end' }) }, [lines])
  const run = () => void act('run', async () => {
    const result = await api.send<{ code: number; output: string }>('POST', base + '/terminal', { command })
    setLines(old => [...old, '$ ' + command, result.output + (result.code ? `\n[exit ${result.code}]` : '')])
    setCommand('')
  })
  return <div className="st-terminal">
    <div className="st-bar"><span className="st-hint">Runs in this project's own computer</span><button className="secondary-button" data-testid="show-logs-button" disabled={!!busy} onClick={() => void act('logs', async () => { const { output } = await api.get<{ output: string }>(base + '/logs'); setLines(old => [...old, '# App logs', output || '(empty)']) })}>Show app logs</button></div>
    <div className="st-terminal-out" data-testid="terminal-output">{lines.map((line, i) => <pre key={i}>{line}</pre>)}<div ref={end} /></div>
    <form onSubmit={event => { event.preventDefault(); if (command.trim() && !busy) run() }}><span>$</span><input aria-label="Command" data-testid="terminal-input" autoCapitalize="off" autoComplete="off" spellCheck={false} value={command} onChange={event => setCommand(event.target.value)} placeholder={busy ? 'Running' : 'ls -la'} /></form>
  </div>
}
