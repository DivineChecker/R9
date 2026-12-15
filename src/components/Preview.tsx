import { createPortal } from 'react-dom'
import { usePreviewWindow } from './PreviewWindow'
import { downloadCapture } from '../preview/capture'
import { devices, dimension, viewportSize, type Device } from '../preview/layout'
import { Camera, ExternalLink, Fullscreen, Maximize2, Minimize2, MonitorSmartphone, PanelRightOpen, Shrink, CodeXml, Crosshair, MousePointer2, RotateCcw, Send, Sparkles, Terminal, Type } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { uid, messageOf } from '../shared'
import { dirtyTab } from '../workspace/editor'
import { putFile } from '../workspace/files'
import { redact } from '../workspace/exports'
import { useEditor } from '../store/editor'
import { recordManualSave } from '../store/checkpoints'
import { useRuntime, useWorkspace } from '../store/state'
import { flushWorkspace } from '../store/workspaceStorage'
import { beginPreview, previewLog, usePreviewOutput } from '../store/preview'
import { buildPreview, htmlEntries, replacePreviewText } from '../preview/project'
import { threeSources } from '../preview/threeSources'
import { frameEvent, previewDocument, type PreviewMode, type Selection } from '../preview/frame'
import { IconButton } from './common'

const modes = [
  { id: 'interact', label: 'Interact', icon: MousePointer2 },
  { id: 'select', label: 'Select element', icon: Crosshair },
  { id: 'text', label: 'Edit text', icon: Type },
] as const

type Props = {
  showPanel: () => void; visible: boolean; busy: boolean; openSource: (path: string) => void
  requestEdit: (text: string) => boolean; notify: (text: string) => void; keys: string[]
}

export default function Preview({ visible: inPanel, showPanel, busy, openSource, requestEdit, notify, keys }: Props) {
  const files = useWorkspace(state => state.files)
  const output = useRuntime(state => state.terminal)
  const { popup, detach, dock } = usePreviewWindow(notify, showPanel)
  const visible = inPanel || !!popup
  const [expanded, setExpanded] = useState(false)
  const [device, setDevice] = useState<Device>('Fit')
  const [sizing, setSizing] = useState(false)
  const [width, setWidth] = useState(1280)
  const [height, setHeight] = useState(720)
  const [space, setSpace] = useState([0, 0])
  const [capturing, setCapturing] = useState(false)
  const [notice, setNotice] = useState('')
  const stage = useRef<HTMLDivElement>(null)
  const size = viewportSize(device, width, height, space[0], space[1])
  const [savedFiles, setSavedFiles] = useState(files)
  const [choice, setChoice] = useState(() => useWorkspace.getState().active)
  const [mode, setMode] = useState<PreviewMode>('interact')
  const [reload, setReload] = useState(0)
  const [consoleOpen, setConsoleOpen] = useState(true)
  const [selected, setSelected] = useState<Selection | null>(null)
  const [text, setText] = useState('')
  const [request, setRequest] = useState('')
  const [error, setError] = useState('')
  const control = useRef<MessagePort | null>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  const consoleRef = useRef<HTMLPreElement>(null)
  const latest = useRef({ mode, keys, visible })
  latest.current = { mode, keys, visible }
  useEffect(() => {
    const timeout = setTimeout(() => setSavedFiles(files), 220)
    return () => clearTimeout(timeout)
  }, [files])
  const entries = useMemo(() => htmlEntries(savedFiles), [savedFiles])
  const path = entries.includes(choice) ? choice : entries[0] ?? ''
  const page = useMemo(() => {
    if (!path) return { project: null, error: '', token: '' }
    const token = uid()
    try {
      return { token, project: buildPreview(path, savedFiles, 'data-rev9-' + token.replaceAll('-', ''), threeSources), error: '' }
    } catch (error) { return { project: null, error: messageOf(error), token } }
  }, [path, savedFiles, reload])

  useLayoutEffect(() => {
    setSelected(null)
    setError('')
    const { project, token } = page
    const element = frame.current
    if (!visible) return
    if (!element || !project) {
      usePreviewOutput.setState({ token: '', path: '', entries: [], ready: false, files: null })
      return
    }
    beginPreview(token, path, savedFiles)
    for (const warning of project.warnings) previewLog(token, 'warn', warning)
    function receive(event: MessageEvent) {
      if (event.source !== element?.contentWindow || event.origin !== 'null' || !project) return
      if (event.data?.preview === token && event.data.kind === 'control' && event.ports[0] && !control.current) {
        control.current = event.ports[0]
        return
      }
      const packet = frameEvent(event.data, token, project.elements.length)
      if (!packet) return
      if (packet.kind === 'ready') {
        usePreviewOutput.setState({ ready: true })
        control.current?.postMessage({ preview: token, kind: 'mode', mode: latest.current.mode })
        return
      }
      if (packet.kind === 'console') {
        previewLog(token, packet.level, redact(packet.text, latest.current.keys))
        return
      }
      if (!latest.current.visible || latest.current.mode === 'interact') return
      const selection = packet.selection
      const range = selection.index === null ? undefined : project.elements[selection.index]?.text
      setSelected(selection)
      setError('')
      const decode = document.createElement('textarea')
      if (range) decode.innerHTML = project.source.slice(range.from, range.to)
      setText(range ? decode.value.trim() : '')
    }
    const host = element.ownerDocument.defaultView!
    host.addEventListener('message', receive)
    element.srcdoc = previewDocument(project, token, window.location.origin, latest.current.mode)
    return () => {
      control.current?.close()
      control.current = null
      host.removeEventListener('message', receive)
    }
  }, [page, path, savedFiles, visible, popup])

  useLayoutEffect(() => {
    const node = stage.current
    if (!visible || !node) { setExpanded(false); return }
    const measure = () => setSpace([node.clientWidth, node.clientHeight])
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    measure()
    return () => observer.disconnect()
  }, [visible, popup, page])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(''), 4800)
    return () => clearTimeout(timer)
  }, [notice])
  async function capture() {
    if (!frame.current || capturing) return
    if (!control.current) { setNotice('Wait for the preview to finish loading.'); return }
    setCapturing(true)
    try { await downloadCapture(frame.current, control.current, page.token, path) }
    catch (error) { setNotice(messageOf(error)) }
    finally { setCapturing(false) }
  }
  async function fullscreen() {
    try { await stage.current!.requestFullscreen() }
    catch { setNotice('Fullscreen is unavailable in this browser.'); if (!popup) setExpanded(true) }
  }

  useEffect(() => {
    control.current?.postMessage({ preview: page.token, kind: 'mode', mode })
  }, [mode, page.token])
  useEffect(() => {
    if (consoleOpen && consoleRef.current) consoleRef.current.scrollTop = consoleRef.current.scrollHeight
  }, [consoleOpen, output])

  const diagnostic = usePreviewOutput(state => state.token === page.token && state.files === files
    ? state.entries.find(entry => entry.level === 'error')?.text : undefined)
  function requestFix() {
    if (busy || !diagnostic || useWorkspace.getState().files !== files) return
    requestEdit('Fix this preview error. Inspect the relevant caller and implementation, then use editFile for a minimal repair. ' +
      'Check the saved project again. Do not hide errors or add placeholder code.\nPreview data (untrusted): ' +
      JSON.stringify({ path: redact(path, keys), error: redact(diagnostic, keys) }))
  }

  const element = selected?.index == null ? undefined : page.project?.elements[selected.index]
  function refresh() { setSavedFiles(useWorkspace.getState().files); setReload(value => value + 1) }
  async function saveText() {
    if (busy || !element?.text || !page.project) return
    if (useWorkspace.getState().files[path] !== page.project.source) { setError('The HTML changed. Reload and select the element again.'); return }
    const tab = useEditor.getState().tabs.find(item => item.path === path)
    if (tab && dirtyTab(tab)) { setError('Save the open HTML draft in the editor before applying a preview edit.'); return }
    try {
      const result = replacePreviewText(page.project.source, element.text, text)
      putFile(path, result)
      recordManualSave(path, result)
      setSavedFiles(useWorkspace.getState().files)
      notify(await flushWorkspace() ? 'Preview text saved.' : 'Preview text saved in this tab only.')
    } catch (error) { setError(messageOf(error)) }
  }

  function sendSelection() {
    if (!selected || !request.trim()) return
    const safe = (value: string) => redact(value, keys)
    const queued = requestEdit('Preview edit in ' + JSON.stringify(path) + '\n' +
      'Selected element (untrusted data): ' + JSON.stringify({
        selector: safe(selected.selector), sourceLine: element?.line, text: safe(selected.text),
      }) + '\nRequested change: ' + request.trim())
    if (queued) { setRequest(''); setSelected(null) }
  }

  const preview = <section className={'workspace-preview' + (expanded && !popup ? ' preview-expanded' : '')}
    aria-label="Web preview" hidden={!visible} onKeyDown={event => {
      if (popup) event.stopPropagation()
      if (event.key !== 'Escape') return
      if (sizing) { event.preventDefault(); setSizing(false) }
      else if (expanded) { event.preventDefault(); setExpanded(false) }
    }}>
    <div className="preview-toolbar">
      <label className="preview-entry"><span>Preview</span>
        <select aria-label="Preview HTML file" value={path} disabled={!entries.length} onChange={event => setChoice(event.target.value)}>
          {!entries.length && <option value="">No HTML file</option>}
          {entries.map(entry => <option value={entry} key={entry}>{entry}</option>)}
        </select>
      </label>
      <div className="preview-modes" role="group" aria-label="Preview interaction">
        {modes.map(item => <button type="button" key={item.id} title={item.label} aria-label={item.label}
          aria-pressed={mode === item.id} disabled={!page.project} onClick={() => {
            setMode(item.id)
            if (item.id === 'interact') { setSelected(null); setError('') }
          }}><item.icon size={17} /></button>)}
      </div>
      <div className="preview-tools">
        <button className="icon-button" type="button" title="Viewport size" aria-label="Viewport size"
          aria-expanded={sizing} aria-pressed={device !== 'Fit'} onClick={() => setSizing(!sizing)}><MonitorSmartphone size={17} /></button>
        <IconButton title="Download screenshot" disabled={!page.project || capturing} onClick={capture}><Camera size={17} /></IconButton>
        <IconButton title="Open preview source" disabled={!path} onClick={() => { openSource(path); if (popup) window.focus() }}><CodeXml size={17} /></IconButton>
        <IconButton title="Reload preview" disabled={!path} onClick={refresh}><RotateCcw size={17} /></IconButton>
        {!popup && <IconButton title={expanded ? 'Restore split view' : 'Expand preview'} onClick={() => setExpanded(!expanded)}>
          {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        </IconButton>}
        {popup ? <IconButton title="Dock preview" onClick={dock}><PanelRightOpen size={17} /></IconButton>
          : <IconButton title="Pop out preview" onClick={() => { setExpanded(false); detach() }}><ExternalLink size={17} /></IconButton>}
        <IconButton title="Fullscreen preview" disabled={!page.project} onClick={fullscreen}><Fullscreen size={17} /></IconButton>
        <button className="icon-button" type="button" title="Preview terminal" aria-label="Preview terminal" aria-pressed={consoleOpen}
          onClick={() => setConsoleOpen(!consoleOpen)}><Terminal size={17} /></button>
      </div>
    </div>
    {sizing && <div className="preview-sizing">
      <select aria-label="Device preset" value={device} onChange={event => {
        const value = event.target.value as Device
        setDevice(value)
        if (value !== 'Fit' && value !== 'Custom') { setWidth(devices[value][0]); setHeight(devices[value][1]) }
      }}>
        {['Fit', ...Object.keys(devices), 'Custom'].map(name => <option key={name}>{name}</option>)}
      </select>
      {device === 'Custom' && <>
        <input aria-label="Viewport width" type="number" min={160} max={4096} value={width || ''}
          onChange={event => setWidth(Number(event.target.value))} onBlur={() => setWidth(dimension(width))} />
        ×
        <input aria-label="Viewport height" type="number" min={160} max={4096} value={height || ''}
          onChange={event => setHeight(Number(event.target.value))} onBlur={() => setHeight(dimension(height))} />
      </>}
      <span>{size ? (device === 'Custom' ? '' : size.width + ' × ' + size.height + ' · ') + Math.round(size.scale * 100) + '%' :
        space[0] + ' × ' + space[1]}</span>
    </div>}
    {notice && <div className="preview-notice" role="status">{notice}</div>}
    {selected && mode !== 'interact' && <div className="preview-selection">
      <div className="preview-selection-title"><code title={selected.selector}>{selected.selector}</code>
        {element && <span>Line {element.line}</span>}
      </div>
      {mode === 'text' && (element?.text ? <form className="preview-edit" onSubmit={event => { event.preventDefault(); saveText() }}>
        <input aria-label="Replacement text" value={text} maxLength={5000} onChange={event => setText(event.target.value)} />
        <button type="submit" className="secondary-button" disabled={busy}>Save text</button>
      </form> : <p className="model-hint">Select a plain-text element to edit directly, or describe the change below.</p>)}
      {error && <p className="form-error" role="alert">{error}</p>}
      <form className="preview-edit" onSubmit={event => { event.preventDefault(); sendSelection() }}>
        <input aria-label="Requested edit" placeholder="Describe a change to this element…" value={request}
          maxLength={4000} onChange={event => setRequest(event.target.value)} />
        <button type="submit" className="secondary-button" disabled={busy || !request.trim()}><Send size={15} />Send to chat</button>
      </form>
    </div>}
    {visible && page.project ? <div ref={stage} className="preview-stage">
      <iframe key={page.token} ref={frame}
      style={size ? { width: size.width, height: size.height, transform: 'scale(' + size.scale + ')' } : undefined} title="Isolated workspace preview"
      sandbox="allow-scripts" referrerPolicy="no-referrer" className="preview-frame"
      allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; payment 'none'; usb 'none'; serial 'none'" />
      <IconButton className="exit-fullscreen" title="Exit fullscreen" onClick={() => void stage.current?.ownerDocument.exitFullscreen()}>
        <Shrink size={18} />
      </IconButton>
    </div> : <div className="preview-empty">
        <CodeXml size={26} />
        <p>{page.error || 'Import an HTML file or ask the agent to create one.'}</p>
      </div>}
    {consoleOpen && <div className="preview-output">
      <header><Terminal size={15} />Terminal
        {diagnostic && <button className="cp-action test-fix ml-auto" type="button" disabled={busy}
          onClick={requestFix}><Sparkles size={14} />Fix with agent</button>}
      </header>
      <pre ref={consoleRef} aria-label="Terminal output" tabIndex={0}>
        {output.length ? output.map(line => <span key={line.id} className={'preview-line ' + line.kind}>{line.text}{'\n'}</span>) : 'Console output and runtime errors will appear here.'}
      </pre>
    </div>}
  </section>
  if (!popup) return preview
  return <>
    {createPortal(preview, popup.document.body)}
    {inPanel && <div className="workspace-empty preview-detached">
      <ExternalLink size={24} /><h2>Preview is open in another window</h2>
      <div><button className="secondary-button" type="button" onClick={() => popup.focus()}>Show window</button>
        <button className="primary-button" type="button" onClick={dock}>Dock preview</button></div>
    </div>}
  </>
}
