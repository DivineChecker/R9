import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, foldGutter, foldKeymap, indentOnInput } from '@codemirror/language'
import { highlightSelectionMatches, openSearchPanel, search, searchKeymap } from '@codemirror/search'
import { Compartment, EditorState } from '@codemirror/state'
import { oneDark } from '@codemirror/theme-one-dark'
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view'
import { AtSign, Download, Save, Search, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { messageOf } from '../shared'
import { closeFile, editFile, openFile, reloadFile, useEditor } from '../store/editor'
import { recordManualSave } from '../store/checkpoints'
import { useWorkspace } from '../store/state'
import { flushWorkspace } from '../store/workspaceStorage'
import { contentAt } from '../workspace/checkpoints'
import { dirtyTab, type EditorTab } from '../workspace/editor'
import { putFile } from '../workspace/files'
import { cleanPath, languageOf, nameOf } from '../workspace/paths'
import { LineDiff } from './Checkpoints'
import { FileIcon, IconButton, Modal } from './common'
import { useDownloads } from './Downloads'

import { syntaxLanguage } from '../workspace/syntax'

const languageSlot = new Compartment()
const baseExtensions = [
  oneDark, lineNumbers(), highlightActiveLineGutter(), foldGutter(), drawSelection(), history(),
  highlightActiveLine(), highlightSelectionMatches(), bracketMatching(), indentOnInput(), search({ top: true }),
  keymap.of([...searchKeymap, ...historyKeymap, ...foldKeymap, ...defaultKeymap, indentWithTab]),
  EditorState.tabSize.of(4),
]

type Cached = { state: EditorState; text: string; top: number; left: number }
type Props = { notify: (message: string) => void; attach: (path: string) => void; focusOnOpen?: boolean }
type Prompt = { type: 'close' | 'overwrite'; tab: EditorTab; saved: string | null; closing: boolean }

export default function Editor({ notify, attach, focusOnOpen = true }: Props) {
  const { tabs, current, visible } = useEditor()
  const files = useWorkspace(state => state.files)
  const download = useDownloads()
  const host = useRef<HTMLDivElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const cache = useRef(new Map<string, Cached>())
  const displayed = useRef('')
  const [prompt, setPrompt] = useState<Prompt | null>(null)
  const [position, setPosition] = useState('')
  const [loadError, setLoadError] = useState(false)
  const active = tabs.find(tab => tab.path === current)!
  const dirty = dirtyTab(active)
  const saved = contentAt(files, current)
  const changed = active.base !== saved

  useLayoutEffect(() => {
    for (const path of cache.current.keys()) {
      if (!tabs.some(tab => tab.path === path)) cache.current.delete(path)
    }
  }, [tabs])

  // Each tab owns its undo stack, cursor and scroll position. Only the active
  // document needs a live DOM view. A clean external update resets its history.
  useLayoutEffect(() => {
    const tab = useEditor.getState().tabs.find(item => item.path === current)!
    const cached = cache.current.get(current)
    const restore = cached?.text === tab.text ? cached : null
    const eol = tab.text.includes('\r\n') ? '\r\n' : '\n'
    const showCursor = (state: EditorState) => {
      const offset = state.selection.main.head
      const line = state.doc.lineAt(offset)
      setPosition('Ln ' + line.number + ', Col ' + (offset - line.from + 1))
    }
    const state = restore?.state ?? EditorState.create({
      doc: tab.text, extensions: [
        baseExtensions, languageSlot.of([]),
        EditorView.contentAttributes.of({ 'aria-label': 'Edit ' + current, spellcheck: 'false' }),
        EditorView.updateListener.of(update => {
          if (update.docChanged) {
            const source = update.state.doc.toString()
            displayed.current = eol === '\n' ? source : source.replaceAll('\n', eol)
            editFile(current, displayed.current)
          }
          if (update.docChanged || update.selectionSet) showCursor(update.state)
        }),
      ],
    })
    const editor = new EditorView({ state, parent: host.current! })
    view.current = editor
    displayed.current = tab.text
    setLoadError(false)
    showCursor(state)
    if (restore) {
      editor.scrollDOM.scrollTop = restore.top
      editor.scrollDOM.scrollLeft = restore.left
    }
    void syntaxLanguage(languageOf(current), /\.[jt]sx$/i.test(current)).then(extension => {
      if (view.current === editor) editor.dispatch({ effects: languageSlot.reconfigure(extension ?? []) })
    }).catch(() => { if (view.current === editor) setLoadError(true) })
    return () => {
      cache.current.set(current, { state: editor.state, text: displayed.current,
        top: editor.scrollDOM.scrollTop, left: editor.scrollDOM.scrollLeft })
      view.current = null
      editor.destroy()
    }
  }, [current, active.version])

  useLayoutEffect(() => {
    if (!visible) return
    view.current?.requestMeasure()
    if (focusOnOpen && !document.querySelector('dialog[open]')) view.current?.focus()
    bar.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [visible, current, focusOnOpen])

  async function save(tab: EditorTab, closing = false, overwrite = false) {
    const workspace = useWorkspace.getState()
    const currentText = contentAt(workspace.files, tab.path)
    if (!overwrite && currentText !== tab.base && currentText !== tab.text) {
      setPrompt({ type: 'overwrite', saved: currentText, tab, closing })
      return
    }
    try {
      if (tab.text.includes('\0')) throw new Error('Text files cannot contain NUL bytes.')
      putFile(cleanPath(tab.path), tab.text)
      recordManualSave(tab.path, tab.text)
      if (!await flushWorkspace()) {
        notify('Saved in this tab only. See Workspace storage for details.')
        return
      }
      const latest = useEditor.getState().tabs.find(item => item.path === tab.path)
      if (closing && latest && !dirtyTab(latest)) closeFile(tab.path)
      notify('Saved ' + nameOf(tab.path))
    } catch (error) { notify(messageOf(error)) }
  }

  function close(tab: EditorTab) {
    if (!dirtyTab(tab)) closeFile(tab.path)
    else setPrompt({ type: 'close', tab, saved: contentAt(files, tab.path), closing: true })
  }

  useEffect(() => {
    function keyDown(event: KeyboardEvent) {
      if (!visible || (!event.ctrlKey && !event.metaKey) || event.altKey || event.shiftKey || document.querySelector('dialog[open]')) return
      const key = event.key.toLowerCase()
      if (key === 's') {
        event.preventDefault()
        if (dirty) save(active)
      } else if (key === 'f' || key === 'h') {
        event.preventDefault()
        if (view.current) openSearchPanel(view.current)
      }
    }
    window.addEventListener('keydown', keyDown, true)
    return () => window.removeEventListener('keydown', keyDown, true)
  })

  const unsaved = tabs.some(dirtyTab)
  useEffect(() => {
    if (!unsaved) return
    function warn(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = true }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved])

  return <section className="file-editor" aria-label="File editor" hidden={!visible}>
    <div className="editor-tabs" ref={bar} role="tablist" aria-label="Open files">
      {tabs.map(tab => <div className={'editor-tab' + (current === tab.path ? ' selected' : '')} key={tab.path}>
        <button type="button" role="tab" aria-selected={current === tab.path} title={tab.path}
          aria-label={tab.path + (dirtyTab(tab) ? ' (unsaved)' : '')} onClick={() => openFile(tab.path)}>
          <FileIcon path={tab.path} /><span>{nameOf(tab.path)}</span>
          {dirtyTab(tab) && <i className="dirty-dot" title="Unsaved changes" />}
        </button>
        <IconButton title={'Close ' + tab.path} onClick={() => close(tab)}><X size={14} /></IconButton>
      </div>)}
    </div>
    <div className="editor-tools">
      <span className="editor-path" title={current}>{current}</span>
      <IconButton title="Find and replace (Ctrl/Cmd+F)" onClick={() => { if (view.current) openSearchPanel(view.current) }}><Search size={16} /></IconButton>
      <IconButton title="Add saved file to prompt" disabled={saved === null} onClick={() => attach(current)}><AtSign size={16} /></IconButton>
      <IconButton title="Download file" onClick={() => download.file(current, active.text)}><Download size={16} /></IconButton>
      <button type="button" className="editor-save" disabled={!dirty} title="Save file (Ctrl/Cmd+S)" onClick={() => save(active)}><Save size={15} />Save</button>
    </div>
    {changed && <div className="cp-warning">The saved file changed. Review both versions when saving.</div>}
    <div ref={host} className="editor-host" />
    <div className="editor-status">
      <span>{dirty ? 'Unsaved changes' : 'Saved'}</span><span>{position}</span>
      <span>{loadError ? 'Highlighting unavailable' : languageOf(current)}</span>
    </div>
    {prompt && <Modal title={prompt.type === 'close' ? 'Save changes before closing?' : 'The workspace file changed'} close={() => setPrompt(null)}>
      <p className="modal-copy">{prompt.tab.path}</p>
      {prompt.type === 'overwrite' && <div className="editor-conflict">
        <p className="modal-copy">The diff shows the changes your draft will make to the latest workspace version.</p>
        <LineDiff file={{ path: prompt.tab.path, before: prompt.saved, after: prompt.tab.text }} />
      </div>}
      <div className="modal-actions">
        <button type="button" className="secondary-button" onClick={() => setPrompt(null)}>Cancel</button>
        <button type="button" className="secondary-button" onClick={() => {
          if (prompt.closing) closeFile(prompt.tab.path)
          else reloadFile(prompt.tab.path)
          setPrompt(null)
        }}>{prompt.closing ? 'Discard edits' : 'Use workspace version'}</button>
        <button type="button" className="primary-button" onClick={() => {
          const latest = contentAt(useWorkspace.getState().files, prompt.tab.path)
          setPrompt(null)
          if (useEditor.getState().tabs.find(item => item.path === prompt.tab.path) !== prompt.tab) {
            notify('This tab changed. Review it before saving.')
            return
          }
          save(prompt.tab, prompt.closing, prompt.type === 'overwrite' && prompt.saved === latest)
        }}>{prompt.type === 'overwrite' ? 'Save my version' : 'Save'}</button>
      </div>
    </Modal>}
  </section>
}
