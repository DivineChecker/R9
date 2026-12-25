import type { Profile } from '../providers/types'
import { ProjectMemory } from './ProjectMemory'
import { Jobs } from './Jobs'
import { account } from '../store/storage'
import { SSHLogin } from './SSHLogin'
import { useAccess } from '../access/session'
import {
  Activity,
  ArrowUp,
  Bot,
  BookOpen,
  Bug,
  Check,
  Minimize2,
  ChevronDown,
  ChevronRight,
  Download,
  FileDown,
  FlaskConical,
  FolderCode,
  Globe,
  Server,
  ListChecks,
  MessageCircle,
  MessageSquare,
  MessageSquareDashed,
  MessagesSquare,
  PanelLeft,
  PanelRight,
  Paperclip,
  Pencil,
  Plus,
  ScanText,
  Search,
  Settings,
  SlidersHorizontal,
  Square,
  SquarePen,
  Terminal,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { lazy, Suspense, type FormEvent, type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from 'react'
import { chatTitle, MAX_CHAT_PROMPT, MAX_CHAT_TITLE } from '../chat/threads'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import { JobList, RailLinks } from '../studio/Shell'
import type { useAutopilotJob } from '../studio/useAutopilotJob'
import { EffortPicker } from './EffortPicker'
import { detailInstructions } from '../agent/prompts'
import type { ChatOptions } from '../agent/types'
import { own } from '../shared'
import { deleteThread, renameThread, switchThread, useRuntime, useWorkspace } from '../store/state'
import { openFile, useEditor } from '../store/editor'
import { dirtyTab } from '../workspace/editor'
import { binary } from '../workspace/content'
import { useDownloads } from './Downloads'
import { Skills } from './Skills'
import { ImportWorkspace } from './ImportWorkspace'
import { Projects } from './Projects'
import { StorageWarning } from './WorkspaceStorage'
import { flushWorkspace, useProjects } from '../store/workspaceStorage'
import { FileIcon, IconButton, Modal, RevMark } from './common'

import { WorkspacePanel, type TerminalView, type WorkspaceTab } from './WorkspacePanel'
import { htmlEntries } from '../preview/entries'

const GitHubImportDialog = lazy(() => import('./GitHubImportDialog').then(module => ({ default: module.GitHubImportDialog })))
const GitHubPushDialog = lazy(() => import('./GitHubPushDialog').then(module => ({ default: module.GitHubPushDialog })))

const modes = [
  { title: 'Autopilot', icon: Bot, info: 'Works alone for hours, even with this tab closed' },
  { title: 'Code', icon: Terminal, info: 'Edit files and run code in this tab' },
  { title: 'Ask', icon: MessageCircle, info: 'Get a read-only answer' },
  { title: 'Plan', icon: ListChecks, info: 'Outline steps before editing' },
] as const

const shortcuts = [
  { title: 'Review code', icon: ScanText, mode: 'Ask', draft: 'Review my code for bugs, edge cases, and opportunities to simplify it.' },
  { title: 'Fix a bug', icon: Bug, mode: 'Code', draft: 'Help me diagnose and fix this bug: ' },
  { title: 'Write tests', icon: FlaskConical, mode: 'Code', draft: 'Write and run tests for the active file. Cover edge cases and report any failures.' },
  { title: 'Plan a feature', icon: ListChecks, mode: 'Plan', draft: 'Create an implementation plan for this feature: ' },
] as const

export function ChatHome({ autopilotJob, profile, options, setOptions, selector, effortModel, chooseModel, connectionPrompt, draft, setDraft, send, compact, stop, job, showSettings, composer, transcript, notify, runPanel, pausedThread, openLimits, openWebSettings, previewKeys }: {
  autopilotJob?: ReturnType<typeof useAutopilotJob>; profile: Profile; options: ChatOptions; setOptions: (value: ChatOptions) => void; selector: ReactNode; effortModel: string; chooseModel: () => void; draft: string
  setDraft: (value: string) => void; send: (event: FormEvent) => void; compact: () => void; stop: () => void; job: string
  showSettings: () => void; composer: RefObject<HTMLTextAreaElement | null>
  connectionPrompt: ReactNode; openWebSettings: () => void
  previewKeys: string[]; runPanel: ReactNode; pausedThread: string | undefined; openLimits: () => void
  transcript: ReactNode; notify: (message: string) => void
}) {
  const download = useDownloads()
  const navigate = useNavigate()
  const away = useLocation().pathname !== '/'
  const auto = options.mode === 'Autopilot' && autopilotJob
  const jobFiles = useRef<HTMLInputElement>(null)
  const access = useAccess()
  const { chat, summarized, threads, files, titles, github } = useWorkspace()
  const { chatEpoch, log, terminal: output } = useRuntime()
  const editing = useEditor(state => state.visible)
  const editorPath = useEditor(state => state.current)
  const unsaved = useEditor(state => state.tabs.some(dirtyTab))
  const [workspaceOpen, setWorkspaceOpen] = useState(false)
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>('editor')
  const [terminalView, setTerminalView] = useState<TerminalView>('output')
  const [binaryPath, setBinaryPath] = useState('')
  const [importOpen, setImportOpen] = useState<'files' | 'project' | null>(null)
  const [projectsDialog, setProjectsDialog] = useState(false)
  const [githubDialog, setGitHubDialog] = useState<'import' | 'push' | null>(null)
  const { active: activeProject, projects } = useProjects()
  const project = projects.find(item => item.id === activeProject)
  const trigger = useRef<HTMLButtonElement>(null)
  const addAnchor = useRef<HTMLDivElement>(null)
  const testing = useRuntime(state => !!state.testRun?.running)
  const execution = useRuntime(state => state.execution)
  const lastExecution = useRef(execution)
  const paths = useMemo(() => Object.keys(files).sort(), [files])
  const hasFiles = paths.length > 0
  const hasHtml = useMemo(() => htmlEntries(files).length > 0, [files])
  const tab = workspaceTab === 'preview' && !hasHtml ? (hasFiles ? 'editor' : 'terminal') :
    workspaceTab === 'editor' && !hasFiles ? 'terminal' : workspaceTab
  const binaryFile = binaryPath && own(files, binaryPath) && binary(files[binaryPath]) ? binaryPath : ''
  const [deleteId, setDeleteId] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null)
  const [sidebar, setSidebar] = useState(() => window.innerWidth > 800)
  useEffect(() => {
    const narrow = window.matchMedia('(max-width: 800px)')
    const resize = () => setSidebar(!narrow.matches)
    narrow.addEventListener('change', resize)
    return () => narrow.removeEventListener('change', resize)
  }, [])
  const [projectsOpen, setProjectsOpen] = useState(false)
  const [chatsOpen, setChatsOpen] = useState(true)
  const [search, setSearch] = useState<string | null>(null)
  const [popup, setPopup] = useState<'memory' | 'jobs' | 'ssh' | 'add' | 'files' | 'mode' | 'activity' | 'skills' | 'preferences' | null>(null)
  const [fileFilter, setFileFilter] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const mode = modes.find(choice => choice.title === options.mode)!
  const savedFiles = threads.filter(thread => thread.fileId && thread.tree)
  const history = [chat, ...threads.map(item => item.chat)].filter(messages => messages.length)
  const deleting = history.find(messages => messages[0].id === deleteId)
  const query = search?.trim().toLowerCase()
  const matchesSearch = history.filter(messages => !query || chatTitle(messages, titles).toLowerCase().includes(query) ||
    messages.some(msg => msg.text.toLowerCase().includes(query)))
  const pendingFiles = selected.filter(path => own(files, path))
  const availableFiles = Object.keys(files).filter(path => path.toLowerCase().includes(fileFilter.toLowerCase()))
  useEffect(() => {
    if (!popup) return
    if (popup === 'add') addAnchor.current?.querySelector<HTMLButtonElement>('.workspace-menu button')?.focus()
    function dismiss(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      setPopup(null)
      if (popup === 'add') addAnchor.current?.querySelector<HTMLButtonElement>('button')?.focus()
    }
    function closeOutside(event: PointerEvent) {
      if (!(event.target instanceof Element)) return
      if (popup === 'mode' && !event.target.closest('.mode-anchor')) setPopup(null)
      if (popup === 'add' && !addAnchor.current?.contains(event.target)) setPopup(null)
    }
    window.addEventListener('keydown', dismiss)
    window.addEventListener('pointerdown', closeOutside)
    return () => {
      window.removeEventListener('keydown', dismiss)
      window.removeEventListener('pointerdown', closeOutside)
    }
  }, [popup])
  useEffect(() => {
    if (lastExecution.current === execution) return
    lastExecution.current = execution
    setTerminalView('output')
    setWorkspaceTab('terminal')
    setWorkspaceOpen(true)
    if (window.innerWidth <= 800) setSidebar(false)
  }, [execution])
  useEffect(() => {
    const visible = workspaceOpen && tab === 'editor' && !binaryFile && Boolean(editorPath)
    if (useEditor.getState().visible !== visible) useEditor.setState({ visible })
  }, [workspaceOpen, tab, binaryFile, editorPath])

  function closeWorkspace() {
    setWorkspaceOpen(false)
    requestAnimationFrame(() => trigger.current?.focus())
  }
  function showChat() {
    navigate('/')
    setWorkspaceOpen(false)
    if (window.innerWidth <= 800) setSidebar(false)
    requestAnimationFrame(() => composer.current?.focus())
  }
  function showFile(path: string) {
    if (!own(files, path)) return
    navigate('/')
    if (binary(files[path])) {
      useWorkspace.setState({ active: path })
      setBinaryPath(path)
    } else {
      setBinaryPath('')
      openFile(path)
    }
    setWorkspaceTab('editor')
    setWorkspaceOpen(true)
    setProjectsOpen(true)
    setPopup(null)
    if (window.innerWidth <= 800) setSidebar(false)
    requestAnimationFrame(() => document.getElementById('workspace-tab-editor')?.focus())
  }
  function selectWorkspaceTab(next: WorkspaceTab) {
    setWorkspaceTab(next)
    if (next !== 'editor' || binaryFile || useEditor.getState().current) return
    const active = useWorkspace.getState().active
    const path = own(files, active) && !binary(files[active]) ? active : paths.find(name => !binary(files[name]))
    if (path) openFile(path)
  }
  function openWorkspace() {
    if (workspaceOpen) { closeWorkspace(); return }
    selectWorkspaceTab(tab)
    setWorkspaceOpen(true)
    if (window.innerWidth <= 800) setSidebar(false)
    requestAnimationFrame(() => document.getElementById('workspace-tab-' + tab)?.focus())
  }
  function requestEdit(text: string, fixTest = false) {
    if (job || pausedThread || testing) { notify('Finish or stop the current run before queuing an edit.'); return false }
    const next = [draft.trim(), text].filter(Boolean).join('\n\n')
    if (next.length > MAX_CHAT_PROMPT) { notify('Shorten the draft before adding this edit request.'); return false }
    if (fixTest || options.mode === 'Ask' || options.mode === 'Plan') setOptions({ ...options, mode: 'Code' })
    setDraft(next)
    showChat()
    return true
  }
  useEffect(() => {
    useAccess.setState({}, true)
    setBinaryPath('')
    setSelected([])
    setWorkspaceTab('terminal')
    setTerminalView('output')
    setWorkspaceOpen(false)
  }, [chatEpoch])
  function chooseChat(id?: string) {
    if (job || testing) { notify('Finish or stop the current run before switching chats.'); return }
    showChat()
    if (!id || id !== chat[0]?.id) {
      switchThread(id)
      setDraft('')
      setSelected([])
    }
    setPopup(null)
    setSearch(null)
    setChatsOpen(true)
    if (window.innerWidth <= 800) setSidebar(false)
    requestAnimationFrame(() => composer.current?.focus())
  }
  async function confirmDelete() {
    if (job || testing || !deleteId || deleteId === pausedThread || !deleteThread(deleteId)) { setDeleteId(null); return }
    if (deleting === chat) {
      setDraft('')
      setSelected([])
    }
    setDeleteId(null)
    notify(await flushWorkspace() ? 'Chat deleted.' : 'Chat removed from this tab. Browser storage could not save the deletion.')
  }
  async function confirmRename(event: FormEvent) {
    event.preventDefault()
    if (!renaming || job || !renameThread(renaming.id, renaming.title)) return
    setRenaming(null)
    notify(await flushWorkspace() ? 'Chat renamed.' : 'Chat renamed in this tab. Browser storage could not save the change.')
  }
  function fileDownload(path: string) {
    return <IconButton className="row-action" title={'Download ' + path} onClick={() => download.file(path, files[path])}>
      <Download size={16} />
    </IconButton>
  }
  function toggleAttachment(path: string) {
    setSelected(current => current.includes(path) ? current.filter(item => item !== path) : [...current, path])
  }
  function addReferences() {
    if (pendingFiles.length) {
      const references = pendingFiles.map(path => '@' + path).join(' ')
      if (draft.length + references.length + 2 > MAX_CHAT_PROMPT) { notify('Shorten the draft to add these files.'); return }
      setDraft((draft ? draft + '\n' : '') + references + ' ')
      setSelected([])
    }
    setPopup(null)
    composer.current?.focus()
  }
  function attachPath(path: string) {
    if (draft.length + path.length + 3 > MAX_CHAT_PROMPT) { notify('Shorten the draft to add this file.'); return }
    setDraft(draft + (draft ? ' ' : '') + '@' + path + ' ')
    showChat()
  }
  const hasChat = chat.length > 0
  const connecting = Boolean(connectionPrompt)
  useEffect(() => {
    if (connecting && window.innerWidth <= 800) { setWorkspaceOpen(false); setSidebar(false) }
  }, [connecting])
  const input = connectionPrompt || <form className="chat-box" onSubmit={send}>
    {(access.ssh || access.tab || access.freestyle) && <div className="access-chips">
      {access.freestyle && <button type="button" onClick={() => useAccess.setState({ freestyle: undefined })} title="Detach Freestyle sandbox"><Server size={14} />Freestyle ×</button>}
      {access.ssh && <button type="button" onClick={() => useAccess.setState({ ssh: undefined })} title="Detach server"><Server size={14} />{access.ssh.alias} ×</button>}
      {access.tab && <button type="button" onClick={() => useAccess.setState({ tab: undefined })} title="Detach tab from agent"><Globe size={14} />{access.tab.origin} ×</button>}
    </div>}
    {auto && !!auto.uploads.length && <div className="st-files">{auto.uploads.map((file, i) => <span key={i}>{file.name}<button type="button" aria-label={'Remove ' + file.name} onClick={() => auto.setUploads(auto.uploads.filter((_, n) => n !== i))}><X size={13} /></button></span>)}</div>}
    <textarea ref={composer} data-testid="goal-input" aria-label="Message the coding agent" maxLength={MAX_CHAT_PROMPT} rows={2}
      placeholder={auto ? 'Describe the goal. Autopilot plans, builds, tests and fixes it on its own.' : options.mode === 'Autopilot' ? 'What goal should Autopilot verify?' : options.mode === 'Plan' ? 'What would you like to plan?' : options.mode === 'Ask' ? 'What would you like to know?' : 'How can I help?'}
      value={draft} onChange={event => setDraft(event.target.value)}
      onKeyDown={event => {
        if (event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.nativeEvent.isComposing) {
          event.preventDefault()
          event.currentTarget.form?.requestSubmit()
        }
      }} />
    <div className="chat-controls">
      <div className="chat-controls-start">
        <div className="composer-add" ref={addAnchor}>
          <button type="button" className="icon-button" title="Add to workspace" aria-label="Add to workspace"
            aria-expanded={popup === 'add'} aria-controls="composer-add-menu" onClick={() => setPopup(popup === 'add' ? null : 'add')}>
            <Plus size={21} />
          </button>
          {popup === 'add' && <div id="composer-add-menu" className="workspace-menu">
            <button type="button" disabled={!!job || !!pausedThread || testing || summarized >= chat.length}
              title="Summarize this chat for future requests (/compact)" onClick={() => { setPopup(null); compact() }}>
              <Minimize2 size={16} />Compact context
            </button>
            <button type="button" disabled={!!job} onClick={() => setPopup('memory')}><BookOpen size={16} />Project memory</button>
            {account && <button type="button" onClick={() => setPopup('jobs')}><Server size={16} />Background jobs</button>}
            {github && <button type="button" disabled={!!job || testing} onClick={() => { setPopup(null); setGitHubDialog('push') }}><Upload size={16} />Review and push</button>}
            <button type="button" disabled={Boolean(job)} onClick={() => setPopup('skills')}><BookOpen size={16} />Skills</button>
            {(['shell', 'browser'] as const).map(view => <button type="button" key={view} disabled={view === 'shell' && account === 'owner' && !!job} onClick={() => {
              if (view === 'shell' && account === 'owner') { setPopup('ssh'); return }
              setPopup(null); setWorkspaceTab('terminal'); setTerminalView(view); setWorkspaceOpen(true)
              if (window.innerWidth <= 800) setSidebar(false)
            }}>{view === 'shell' ? <><Server size={16} />{account && account !== 'owner' ? 'Open Linux terminal' : 'Connect SSH server'}</> : <><Globe size={16} />Connect browser tab</>}</button>)}
            {auto && <button type="button" onClick={() => { setPopup(null); jobFiles.current?.click() }}><Upload size={16} />Attach images, PDFs or spreadsheets</button>}
            <button type="button" onClick={() => { setFileFilter(''); setSelected([]); setPopup('files') }}><Paperclip size={16} />Attach workspace files</button>
            <button type="button" disabled={Boolean(job)} onClick={() => { setPopup(null); setImportOpen('files') }}><Upload size={16} />Import files, folders or ZIP</button>
          </div>}
        </div>
        <input ref={jobFiles} type="file" multiple hidden data-testid="goal-attachment-input" accept="image/png,image/jpeg,image/webp,image/gif,.pdf,.xlsx,.csv,.txt,.md,.json" onChange={event => { autopilotJob?.setUploads([...autopilotJob.uploads, ...event.target.files ?? []].slice(0, 10)); event.target.value = '' }} />
        <div className="mode-anchor">
          <button data-testid="mode-button" className="mode-button" type="button" onClick={() => setPopup(popup === 'mode' ? null : 'mode')} aria-expanded={popup === 'mode'} disabled={Boolean(job) || !!pausedThread}><mode.icon size={17} />{options.mode}<ChevronDown size={13} /></button>
          {popup === 'mode' && <div className="mode-list">{modes.map(choice => <button type="button" key={choice.title} onClick={() => { setOptions({ ...options, mode: choice.title }); setPopup(null) }}>
            <choice.icon size={18} /><span>{choice.title}<small>{choice.title === 'Autopilot' && !autopilotJob ? 'Plan, edit and verify a goal' : choice.info}</small></span>{options.mode === choice.title && <Check size={15} />}
          </button>)}{!auto && <button type="button" onClick={() => { setPopup(null); openLimits() }}><Settings size={17} />Run limits</button>}</div>}
        </div>
        {!auto && <EffortPicker value={options.effort} model={effortModel} chooseModel={chooseModel}
          disabled={Boolean(job) || !!pausedThread} change={effort => setOptions({ ...options, effort })} />}
      </div>
      <div className="chat-controls-end">
        {!auto && <>{selector}
        <span className="control-divider" />
        <IconButton title="Response preferences" onClick={() => setPopup('preferences')}><SlidersHorizontal size={17} /></IconButton></>}
        {job === 'agent' || job === 'compact'
          ? <button type="button" className="chat-submit" aria-label="Stop agent" onClick={stop}><Square size={14} fill="currentColor" /></button>
          : <button className="chat-submit" type="submit" data-testid="goal-send-button" disabled={!draft.trim() || !!(auto && (auto.busy || !auto.ready)) || Boolean(job) || !!pausedThread || testing} aria-label="Send message" title="Send message"><ArrowUp size={19} strokeWidth={2.1} /></button>}
      </div>
    </div>
  </form>
  return <main className={'chat-home' + (sidebar ? ' with-sidebar' : '')}>
    <nav className="chat-rail" aria-label="Studio navigation">
      <IconButton title="Toggle sidebar" onClick={() => setSidebar(!sidebar)}><PanelLeft size={20} /></IconButton>
      <IconButton title="New chat" onClick={() => chooseChat()} disabled={Boolean(job)}><SquarePen size={20} /></IconButton>
      <IconButton title="Chats" className={workspaceOpen || away ? '' : 'rail-selected'} onClick={() => { showChat(); setSidebar(true); setChatsOpen(true); setSearch(null) }}><MessagesSquare size={21} /></IconButton>
      <IconButton title="Project files" onClick={() => { setSidebar(true); setProjectsOpen(true) }}><FolderCode size={21} /></IconButton>
      <IconButton title="Skills" disabled={Boolean(job)} onClick={() => setPopup('skills')}><BookOpen size={20} /></IconButton>
      <IconButton title="Agent activity" onClick={() => setPopup('activity')}><Activity size={20} /></IconButton>
      <div className="rail-spacer" />
      <IconButton title="Chat model connections" onClick={showSettings}><SlidersHorizontal size={20} /></IconButton>
      {autopilotJob ? <RailLinks /> : <button type="button" className="rail-avatar" aria-label="Rev9 Studio settings" onClick={showSettings}>R9</button>}
    </nav>
    {sidebar && <>
      <button type="button" className="drawer-scrim" aria-label="Close sidebar" onClick={() => setSidebar(false)} />
      <aside className="chat-sidebar" aria-label="Projects and chats">
        <button type="button" className="project-switcher" aria-label={'Manage projects · ' + (project?.name ?? 'Workspace')}
          aria-haspopup="dialog" onClick={() => setProjectsDialog(true)}><FolderCode size={17} /><bdi>{project?.name ?? 'Workspace'}</bdi><ChevronDown size={15} /></button>
        {autopilotJob && <JobList open={id => { navigate('/p/' + id); if (window.innerWidth <= 800) setSidebar(false) }} />}
        <div className="chat-section-title">
          <button type="button" aria-expanded={projectsOpen} onClick={() => setProjectsOpen(!projectsOpen)}>Files{projectsOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button>
          <div className="project-actions">
            <IconButton title="Select files to download" onClick={() => { setFileFilter(''); setSelected([]); setPopup('files') }}><ListChecks size={18} /></IconButton>
            <IconButton title="Download project ZIP" onClick={() => download.zip()}><Download size={18} /></IconButton>
          </div>
        </div>
        {savedFiles.length > 0 && <details className="saved-file-sets">
          <summary>Saved files without a chat ({savedFiles.length})</summary>
          {savedFiles.map(({ fileId, tree }) => <button type="button" disabled={!!job || testing} key={fileId}
            onClick={() => { chooseChat(fileId); setProjectsOpen(true) }}>
            <FolderCode size={15} /><span>{tree!.active || Object.keys(tree!.files)[0] || tree!.folders[0] || 'Files'}</span>
            <small>{Object.keys(tree!.files).length} files</small>
          </button>)}
        </details>}
        {projectsOpen && <div className="home-files">
          {paths.map(path => <div className="listing-row" key={path}>
            <button type="button" className="listing-main" title={path} aria-current={workspaceOpen && tab === 'editor' && path === (binaryFile || editorPath)} onClick={() => showFile(path)}>
              <FileIcon path={path} /><span>{path}</span>
            </button>
            {fileDownload(path)}
          </div>)}
        </div>}
        <div className="chat-section-title">
          <button type="button" aria-expanded={chatsOpen} onClick={() => setChatsOpen(!chatsOpen)}>Chats{chatsOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button>
          <div className="project-actions">
            {hasChat && <IconButton title="Export current chat as Markdown" onClick={() => download.chat(chat)}><FileDown size={18} /></IconButton>}
            <IconButton title="Search chats" onClick={() => { setChatsOpen(true); setSearch(search === null ? '' : null) }}><Search size={17} /></IconButton>
          </div>
        </div>
        {chatsOpen && <>
          {search !== null && <div className="history-filter"><Search size={15} /><input autoFocus placeholder="Search chats" aria-label="Search chat history" value={search} onChange={event => setSearch(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') setSearch(null) }} /><IconButton title="Close search" onClick={() => setSearch(null)}><X size={14} /></IconButton></div>}
          {matchesSearch.length ? <div className="thread-list">{matchesSearch.map(messages => {
            const { id } = messages[0]
            const title = chatTitle(messages, titles)
            const legacy = / (\((?:edited|regenerated)\))$/.exec(title)
            return <div className="listing-row" key={id}>
              <button type="button" className="listing-main" title={title} aria-current={messages === chat} onClick={() => chooseChat(id)}>
                <MessageSquare size={16} /><span>{legacy ? title.slice(0, legacy.index) : title}</span>
                {legacy && <small className="legacy-revision">{legacy[1] === '(edited)' ? 'Edited' : 'Retry'}</small>}
              </button>
              <IconButton className="row-action" title={'Rename chat · ' + title} disabled={Boolean(job)}
                onClick={() => setRenaming({ id, title })}><Pencil size={14} /></IconButton>
              <IconButton className="row-action delete-chat" title={'Delete chat · ' + title} disabled={Boolean(job) || testing || pausedThread === id}
                onClick={() => setDeleteId(id)}><Trash2 size={16} /></IconButton>
            </div>
          })}</div> : <div className="no-history"><MessageSquareDashed size={24} strokeWidth={1.55} /><span>{search ? 'No matching chats' : 'No chats yet'}</span></div>}
        </>}
      </aside>
    </>}
    {away && <div className="st-pane"><Outlet /></div>}
    <div className="studio-main" style={away ? { display: 'none' } : undefined}>
      <header className="chat-head">
        <span className="home-brand"><RevMark />Rev9 <b>Studio</b></span>
        <button ref={trigger} type="button" className="workspace-toggle" aria-expanded={workspaceOpen} aria-controls="workspace-panel"
          title="Workspace" onClick={openWorkspace}><PanelRight size={17} />Workspace</button>
      </header>
      <div className={'studio-workarea' + (workspaceOpen ? ' workspace-open' : '')}>
      <section className={'conversation' + (hasChat ? ' in-progress' : '')} aria-label="Coding agent">
      {runPanel}
      <StorageWarning />
      {hasChat ? <>
        {transcript}
        <div className="follow-up">{input}</div>
      </> : <div className="home-center">
        <div className="home-intro">
          <h1><RevMark />What are we building?</h1>
          {input}
          {auto && !auto.ready && <p className="st-note" data-testid="no-computers-note">Autopilot is off until the service owner connects cloud computers. The other modes work in this tab.</p>}
          <div className="task-starters">{shortcuts.map(item => <button type="button" key={item.title}
            onClick={() => { setOptions({ ...options, mode: item.mode }); setDraft(item.draft); composer.current?.focus() }}>
            <item.icon size={16} />{item.title}
          </button>)}</div>
        </div>
      </div>}
      </section>
      <WorkspacePanel key={chatEpoch} showPreview={() => { selectWorkspaceTab('preview'); setWorkspaceOpen(true) }} open={workspaceOpen} tab={tab} select={selectWorkspaceTab} close={closeWorkspace} hasFiles={hasFiles}
        hasHtml={hasHtml} editorPath={editorPath} unsaved={unsaved} busy={Boolean(job)} fixBlocked={!!pausedThread} keys={previewKeys}
        terminalView={terminalView} setTerminalView={setTerminalView} notify={notify} openSource={showFile} requestEdit={requestEdit} requestFix={text => requestEdit(text, true)}
        attach={attachPath}
        pushToGitHub={github ? () => setGitHubDialog('push') : undefined}
        binaryFile={binaryFile ? <div className="workspace-empty">
          <FileIcon path={binaryFile} size={25} /><h2>{binaryFile}</h2>
          <p>Binary file · Download to view</p>
          <div className="workspace-binary-actions">
            <button type="button" className="secondary-button" onClick={() => download.file(binaryFile, files[binaryFile])}>Download file</button>
            <button type="button" className="secondary-button" onClick={() => attachPath(binaryFile)}>Add to prompt</button>
          </div>
        </div> : null} />
      </div>
    </div>
    {projectsDialog && <Projects busy={Boolean(job) || testing} close={() => setProjectsDialog(false)} notify={notify}
      importProject={() => { setProjectsDialog(false); setImportOpen('project') }}
      importGitHub={() => { setProjectsDialog(false); setGitHubDialog('import') }} />}
    {githubDialog && <Suspense fallback={<p className="toast" role="status">Opening GitHub…</p>}>
      {githubDialog === 'import' ? <GitHubImportDialog close={() => setGitHubDialog(null)} notify={notify}
        keys={[...previewKeys, import.meta.env.VITE_ANTHROPIC_API_KEY ?? '']} /> :
        github && <GitHubPushDialog source={github} close={() => setGitHubDialog(null)} busy={Boolean(job) || testing}
          keys={[...previewKeys, import.meta.env.VITE_ANTHROPIC_API_KEY ?? '']} />}
    </Suspense>}
    <ImportWorkspace open={!!importOpen} asProject={importOpen === 'project'}
      setOpen={value => setImportOpen(current => value ? current ?? 'files' : null)} busy={Boolean(job)} notify={notify}
      reveal={() => { setProjectsOpen(true); if (window.innerWidth > 800) setSidebar(true) }} />
    {popup === 'ssh' && <SSHLogin resolve={() => setPopup(null)} />}
    {renaming && <Modal title="Rename chat" close={() => setRenaming(null)}>
      <form onSubmit={confirmRename}>
        <label className="form-label">Chat name
          <input autoFocus required maxLength={MAX_CHAT_TITLE} value={renaming.title} onFocus={event => event.currentTarget.select()}
            onChange={event => setRenaming({ ...renaming, title: event.target.value })} />
        </label>
        <div className="modal-actions">
          <button type="button" className="secondary-button" onClick={() => setRenaming(null)}>Cancel</button>
          <button type="submit" className="primary-button" disabled={Boolean(job) || !renaming.title.trim()}>Rename chat</button>
        </div>
      </form>
    </Modal>}
    {deleting && <Modal title="Delete chat?" close={() => setDeleteId(null)}>
      <p className="modal-copy">This permanently deletes the conversation. Its saved files remain available under Files.</p>
      <p className="chat-delete-preview">{chatTitle(deleting, titles)}</p>
      {deleting === chat && draft.trim() && <p className="modal-copy">Your unsent draft will also be cleared.</p>}
      <div className="modal-actions">
        <button type="button" autoFocus className="secondary-button" onClick={() => setDeleteId(null)}>Cancel</button>
        <button type="button" className="primary-button danger-button" disabled={Boolean(job)} onClick={confirmDelete}>Delete chat</button>
      </div>
    </Modal>}
    {popup === 'memory' && <ProjectMemory keys={previewKeys} close={() => setPopup(null)} />}
    {popup === 'jobs' && <Jobs profile={profile} keys={previewKeys} close={() => setPopup(null)} />}
    {popup === 'skills' && <Skills keys={previewKeys} close={() => setPopup(null)} insert={name => {
      const next = '/' + name + ' ' + draft.replace(/^\/[a-z][a-z0-9-]*\s+/, '')
      if (next.length > MAX_CHAT_PROMPT) { notify('Shorten the draft to add a skill.'); return }
      setDraft(next)
      setPopup(null)
      showChat()
    }} />}
    {popup === 'files' && <Modal title="Workspace files" close={() => setPopup(null)}>
      <label className="form-label">Find files<input type="search" value={fileFilter} placeholder="Search by name or path" onChange={event => setFileFilter(event.target.value)} /></label>
      <div className="search-results">{availableFiles.map(path => <div className="listing-row" key={path}>
        <button type="button" className="listing-main" title={path} aria-pressed={selected.includes(path)} onClick={() => toggleAttachment(path)}>
          <FileIcon path={path} /><span>{path}</span>{selected.includes(path) && <Check size={16} />}
        </button>
        {fileDownload(path)}
      </div>)}{!availableFiles.length && <p>No matching files.</p>}</div>
      <div className="modal-actions file-actions">
        <button type="button" className="secondary-button" disabled={!pendingFiles.length} onClick={() => download.zip(Object.fromEntries(pendingFiles.map(path => [path, files[path]])))}>Download ZIP{pendingFiles.length ? ' (' + pendingFiles.length + ')' : ''}</button>
        {pendingFiles.length === 1 && <button type="button" className="secondary-button" onClick={() => download.file(pendingFiles[0], files[pendingFiles[0]])}>Download file</button>}
        <button type="button" disabled={!pendingFiles.length} className="primary-button" onClick={addReferences}>Add to prompt</button>
      </div>
    </Modal>}
    {popup === 'preferences' && <Modal title="Response preferences" close={() => setPopup(null)}>
      <p className="modal-copy">Choose how much detail to include in replies. The effort slider sets thinking effort separately. Models without effort controls receive prompt guidance.</p>
      <div className="preference-list">{(['Quick', 'Standard', 'Deep'] as const).map(detail =>
        <button type="button" key={detail} aria-pressed={options.detail === detail} onClick={() => setOptions({ ...options, detail })}>
          <span>{detail}<small>{detailInstructions[detail]}</small></span>{options.detail === detail && <Check size={18} />}
        </button>)}</div>
      <div className="modal-actions">
        <button type="button" className="secondary-button" onClick={() => { setPopup(null); openWebSettings() }}>Web access settings</button>
        <button type="button" className="primary-button" onClick={() => setPopup(null)}>Done</button>
      </div>
    </Modal>}
    {popup === 'activity' && <Modal title="Agent activity" close={() => setPopup(null)}>
      <div className="activity-stream">{log.length ? log.map(item => <div key={item.id} className={'activity-item ' + item.kind}><span>{item.at}</span>{item.text}</div>) : <p>No actions in this session yet.</p>}</div>
      {output.length > 0 && <details><summary>Execution output</summary><pre className="file-preview">{output.map(line => line.text).join('\n')}</pre></details>}
    </Modal>}
  </main>
}
