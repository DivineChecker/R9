import { BrowserAccess } from './BrowserAccess'
import { ChartNoAxesColumnIncreasing, CodeXml, Database, Ellipsis, FileDiff, FlaskConical, Github, History, Play, Terminal as TerminalIcon, X } from 'lucide-react'
import React, { useEffect, useRef, useState } from 'react'
import { useRuntime } from '../store/state'
import { CheckpointHistory } from './Checkpoints'
import { PendingFiles } from './PendingFiles'
import { ProjectUsage } from './Usage'
import { StorageDetails } from './WorkspaceStorage'
import { WorkspaceDivider } from './WorkspaceDivider'
import { IconButton } from './common'

const Editor = React.lazy(() => import('./Editor'))
const Preview = React.lazy(() => import('./Preview'))
const TestsPanel = React.lazy(() => import('./TestsPanel').then(module => ({ default: module.TestsPanel })))
const RemoteTerminal = React.lazy(() => import('./RemoteTerminal'))

const allTabs = [
  { id: 'editor', label: 'Editor', icon: CodeXml },
  { id: 'preview', label: 'Preview', icon: Play },
  { id: 'tests', label: 'Tests', icon: FlaskConical },
  { id: 'terminal', label: 'Terminal', icon: TerminalIcon },
] as const
export type WorkspaceTab = typeof allTabs[number]['id']
export type TerminalView = 'output' | 'shell' | 'browser'

type Props = {
  showPreview: () => void; open: boolean; tab: WorkspaceTab; select: (tab: WorkspaceTab) => void; close: () => void
  hasFiles: boolean; hasHtml: boolean; editorPath: string; binaryFile: React.ReactNode
  unsaved: boolean; busy: boolean; fixBlocked: boolean; keys: string[]
  pushToGitHub?: () => void
  attach: (path: string) => void; notify: (message: string) => void
  openSource: (path: string) => void; requestEdit: (request: string) => boolean; requestFix: (request: string) => boolean
  terminalView: TerminalView; setTerminalView: (view: TerminalView) => void
}

function ExecutionOutput({ visible }: { visible: boolean }) {
  const output = useRuntime(state => state.terminal)
  const end = useRef<HTMLPreElement>(null)
  const follow = useRef(true)
  useEffect(() => {
    if (visible && end.current && follow.current) end.current.scrollTop = end.current.scrollHeight
  }, [visible, output])
  return output.length ? <pre className="workspace-console" ref={end} tabIndex={0} aria-label="Execution output" onScroll={() => {
    const node = end.current
    if (node) follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 30
  }}>
    {output.map(line => <span key={line.id} className={'preview-line ' + line.kind}>{line.text}{'\n'}</span>)}
  </pre> : <div className="workspace-empty">
    <div className="workspace-empty-icon"><TerminalIcon size={22} /></div>
    <h2>No execution output yet</h2>
    <p>Output from code runs and the web preview will appear here.</p>
  </div>
}

export function WorkspacePanel(props: Props) {
  const { open, tab, select, close, hasFiles, hasHtml, editorPath, binaryFile, unsaved, busy, fixBlocked, keys, attach, notify,
    openSource, requestEdit, requestFix, pushToGitHub, terminalView, setTerminalView } = props
  const tabs = allTabs.filter(item => item.id === 'editor' ? hasFiles : item.id === 'preview' ? hasHtml : true)
  const [menu, setMenu] = useState(false)
  const [dialog, setDialog] = useState<'history' | 'storage' | 'usage' | 'pending' | null>(null)
  const [previewStarted, setPreviewStarted] = useState(false)
  const [shellStarted, setShellStarted] = useState(false)
  const options = useRef<HTMLDivElement>(null)
  const pending = useRuntime(state => state.pending.length)
  const panel = useRef<HTMLElement>(null)
  const editing = open && tab === 'editor' && !binaryFile
  const previewing = open && tab === 'preview'
  const tests = open && tab === 'tests'
  const terminal = open && tab === 'terminal'
  const shell = terminal && terminalView === 'shell'

  useEffect(() => {
    if (previewing) setPreviewStarted(true)
  }, [previewing])
  useEffect(() => {
    if (shell) setShellStarted(true)
  }, [shell])
  useEffect(() => {
    if (!open) { setMenu(false); setDialog(null) }
  }, [open])
  useEffect(() => {
    if (!menu) return
    options.current?.querySelector<HTMLButtonElement>('.workspace-menu button')?.focus()
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !options.current?.contains(event.target)) setMenu(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [menu])

  function closeDialog() {
    setDialog(null)
    requestAnimationFrame(() => options.current?.querySelector<HTMLButtonElement>('button')?.focus())
  }

  return <aside id="workspace-panel" ref={panel} className="workspace-panel" aria-label="Workspace panel" hidden={!open}
    onKeyDown={event => {
      if (event.key !== 'Escape' || event.defaultPrevented || (event.target instanceof Element && event.target.closest('dialog[open], .remote-xterm, .editor-host'))) return
      event.preventDefault()
      if (menu) { setMenu(false); options.current?.querySelector<HTMLButtonElement>('button')?.focus() }
      else close()
    }}>
    <WorkspaceDivider />
    <header className="workspace-panel-head">
      <div className="workspace-tabs" role="tablist" aria-label="Workspace tools" onKeyDown={event => {
        const index = tabs.findIndex(item => item.id === tab)
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
          : event.key === 'ArrowRight' ? (index + 1) % tabs.length
          : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : -1
        if (next < 0) return
        event.preventDefault()
        const destination = tabs[next].id
        select(destination)
        panel.current?.querySelector<HTMLButtonElement>('#workspace-tab-' + destination)?.focus()
      }}>
        {tabs.map(item => <button type="button" role="tab" id={'workspace-tab-' + item.id} key={item.id}
          aria-selected={tab === item.id} aria-controls={'workspace-content-' + item.id}
          tabIndex={tab === item.id ? 0 : -1} onClick={() => select(item.id)}>
          <item.icon size={15} />{item.label}{item.id === 'editor' && unsaved && <i className="dirty-dot" aria-label="Unsaved changes" />}
        </button>)}
      </div>
      <div className="workspace-panel-actions">
        <div className="workspace-menu-anchor" ref={options}>
          <button type="button" className="icon-button" aria-label="Workspace menu" title="Workspace menu"
            aria-expanded={menu} aria-controls="workspace-actions-menu" onClick={() => setMenu(!menu)}><Ellipsis size={19} /></button>
          {menu && <div className="workspace-menu" id="workspace-actions-menu">
            <button type="button" onClick={() => { setMenu(false); setDialog('history') }}><History size={16} />Checkpoint history</button>
            <button type="button" onClick={() => { setMenu(false); setDialog('storage') }}><Database size={16} />Workspace storage</button>
            <button type="button" onClick={() => { setMenu(false); setDialog('usage') }}><ChartNoAxesColumnIncreasing size={16} />Usage estimates</button>
            {pushToGitHub && <button type="button" onClick={() => { setMenu(false); pushToGitHub() }}><Github size={16} />Push to GitHub</button>}
            {pending > 0 && <button type="button" onClick={() => { setMenu(false); setDialog('pending') }}><FileDiff size={16} />Sandbox outputs</button>}
          </div>}
        </div>
        <IconButton title="Close workspace panel" onClick={close}><X size={18} /></IconButton>
      </div>
    </header>
    {hasFiles && <div id="workspace-content-editor" role="tabpanel" aria-labelledby="workspace-tab-editor"
      className="workspace-tabpanel" hidden={tab !== 'editor'}>
      {binaryFile}
      {editorPath && <React.Suspense fallback={editing ? <p className="editor-loading">Opening editor…</p> : null}>
        <Editor notify={notify} attach={attach} focusOnOpen={false} />
      </React.Suspense>}
      {!editorPath && !binaryFile && <div className="workspace-empty"><p>Choose a file from Projects.</p></div>}
    </div>}
    {hasHtml && <div id="workspace-content-preview" role="tabpanel" aria-labelledby="workspace-tab-preview"
      className="workspace-tabpanel" hidden={tab !== 'preview'}>
      {(previewStarted || previewing) && <React.Suspense fallback={previewing ? <p className="editor-loading">Opening preview…</p> : null}>
        <Preview showPanel={props.showPreview} visible={previewing} openSource={openSource} requestEdit={requestEdit} notify={notify} keys={keys} busy={busy} />
      </React.Suspense>}
    </div>}
    <div id="workspace-content-tests" role="tabpanel" aria-labelledby="workspace-tab-tests"
      className="workspace-tabpanel" hidden={tab !== 'tests'}>
      {tests && <React.Suspense fallback={<p className="editor-loading">Opening tests…</p>}>
        <TestsPanel busy={busy} fixBlocked={fixBlocked} keys={keys} openSource={openSource} requestFix={requestFix} />
      </React.Suspense>}
    </div>
    <div id="workspace-content-terminal" role="tabpanel" aria-labelledby="workspace-tab-terminal"
      className="workspace-tabpanel workspace-terminal" hidden={tab !== 'terminal'}>
      <div className="workspace-terminal-switch" role="group" aria-label="Terminal view">
        <button type="button" aria-pressed={terminalView === 'output'} onClick={() => setTerminalView('output')}>Output</button>
        <button type="button" aria-pressed={terminalView === 'shell'} onClick={() => setTerminalView('shell')}>Linux shell / SSH</button>
        <button type="button" aria-pressed={terminalView === 'browser'} onClick={() => setTerminalView('browser')}>Browser</button>
      </div>
      {terminalView === 'browser' && <BrowserAccess busy={busy} />}
      {terminalView === 'output' && <ExecutionOutput visible={terminal} />}
      {(shellStarted || shell) && <React.Suspense fallback={shell ? <p className="editor-loading">Opening Linux shell…</p> : null}>
        <RemoteTerminal busy={busy} visible={shell} close={() => setTerminalView('output')} keys={keys} />
      </React.Suspense>}
    </div>
    {dialog === 'history' && <CheckpointHistory busy={busy} close={closeDialog} />}
    {dialog === 'storage' && <StorageDetails close={closeDialog} />}
    {dialog === 'usage' && <ProjectUsage close={closeDialog} />}
    {dialog === 'pending' && <PendingFiles closeDialog={closeDialog} busy={busy} notify={notify} />}
  </aside>
}
