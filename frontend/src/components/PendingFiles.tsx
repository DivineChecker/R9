import { ChevronRight, Download, FileDiff } from 'lucide-react'
import { useState } from 'react'
import { acceptOutputs, type PendingRun } from '../sandbox/outputs'
import { messageOf } from '../shared'
import { useRuntime, useWorkspace } from '../store/state'
import { assertWorkspaceCurrent, flushWorkspace } from '../store/workspaceStorage'
import { contentAt } from '../workspace/checkpoints'
import { LineDiff } from './Checkpoints'
import { IconButton, Modal } from './common'
import { useDownloads } from './Downloads'

type Props = { busy: boolean; notify: (message: string) => void }

function ReviewRun({ run, busy, notify, close, taskId }: Props & { run: PendingRun; close: () => void; taskId?: string }) {
  const download = useDownloads()
  const files = useWorkspace(state => state.files)
  const [selected, setSelected] = useState(() => run.changes.map(item => item.path))
  const [view, setView] = useState('')
  const [error, setError] = useState('')
  const chosen = run.changes.filter(item => selected.includes(item.path))
  const conflicts = chosen.filter(item => {
    const current = contentAt(files, item.path)
    return current !== item.before && current !== item.after
  })
  const [applying, setApplying] = useState(false)
  async function resolve(accept: boolean) {
    if (!chosen.length || busy || applying) return
    let saved = true
    if (accept) {
      setApplying(true)
      try {
        await assertWorkspaceCurrent()
        const current = useWorkspace.getState()
        if (current.files !== files || useRuntime.getState().stage) {
          setError('Workspace changed. Review the new diff.')
          return
        }
        if (conflicts.length && !window.confirm('Replace newer workspace changes?\n\n' + conflicts.map(item => item.path).join('\n'))) return
        useWorkspace.setState(acceptOutputs(current, chosen, conflicts.length > 0))
        saved = await flushWorkspace()
      } catch (error) { setError(messageOf(error)); return }
      finally { setApplying(false) }
    } else if (!window.confirm('Discard the selected sandbox files? This cannot be undone.')) return
    const changes = run.changes.filter(item => !selected.includes(item.path))
    useRuntime.setState(state => ({ pending: state.pending.flatMap(item =>
      item.id !== run.id ? [item] : changes.length ? [{ ...item, changes }] : []) }))
    if (!changes.length && !useRuntime.getState().pending.some(item => taskId === undefined || item.taskId === taskId)) close()
    notify((accept ? 'Accepted ' : 'Discarded ') + chosen.length + (chosen.length === 1 ? ' file' : ' files') + (saved ? '' : ' in this tab only'))
  }
  return <>
    <p className="modal-copy">Review changes against your current project. Downloads leave files pending. Unaccepted files are lost on reload.</p>
    {run.failed && <p className="cp-warning">This run ended with an error. Its output may be incomplete.</p>}
    <label className="check-label">
      <input type="checkbox" checked={chosen.length === run.changes.length}
        onChange={e => setSelected(e.target.checked ? run.changes.map(file => file.path) : [])} />
      Select all ({run.changes.length})
    </label>
    <div className="cp-card pending-list">
      {run.changes.map(item => {
        const { path, after } = item
        const before = contentAt(files, path)
        const status = before === null ? 'Added' : before === after ? 'Same' : 'Changed'
        return <div className="cp-entry" key={path}>
          <div className="pending-row">
            <input type="checkbox" aria-label={'Select ' + path} checked={selected.includes(path)}
              onChange={e => setSelected(e.target.checked ? [...selected, path] : selected.filter(name => name !== path))} />
            <button type="button" className="cp-action" aria-expanded={view === path} onClick={() => setView(view === path ? '' : path)}>
              <ChevronRight size={15} /><span className={'cp-kind ' + status}>{status}</span>
              <span className="cp-path">{path}</span><small>{item.size.toLocaleString()} B</small>
            </button>
            <IconButton title={'Download ' + path} onClick={() => download.file(path, after)}><Download size={16} /></IconButton>
          </div>
          {view === path && (status === 'Same' ? <p className="cp-empty">Already in workspace</p> : <LineDiff file={{ path, before, after }} />)}
        </div>
      })}
    </div>
    {conflicts.length > 0 && <p className="cp-warning">Newer workspace edits will be replaced. Check the diff before accepting.</p>}
    {error && <p role="alert" className="cp-warning">{error}</p>}
    <div className="modal-actions">
      <button type="button" className="secondary-button" disabled={applying || busy || !chosen.length} onClick={() => resolve(false)}>Discard selected</button>
      <button type="button" className="secondary-button" disabled={!chosen.length}
        onClick={() => download.zip(Object.fromEntries(chosen.map(item => [item.path, item.after])))}>Download ZIP</button>
      <button type="button" className="primary-button" disabled={applying || busy || !chosen.length} onClick={() => resolve(true)}>Accept selected ({chosen.length})</button>
    </div>
  </>
}

export function PendingFiles(props: Props & { taskId?: string; closeDialog?: () => void; label?: string }) {
  const pending = useRuntime(state => state.pending).filter(run => props.taskId === undefined || run.taskId === props.taskId)
  const [open, setOpen] = useState(Boolean(props.closeDialog))
  function close() {
    setOpen(false)
    props.closeDialog?.()
  }
  const [id, setId] = useState('')
  const run = pending.find(item => item.id === id) ?? pending.at(-1)
  if (!run) return null
  const count = pending.reduce((sum, item) => sum + item.changes.length, 0)
  return <>
    {!props.closeDialog && <div className="pending-banner" role="status">
      <FileDiff size={17} />
      <span>{count} sandbox {count === 1 ? 'file' : 'files'} pending</span>
      <button className="cp-action" type="button" onClick={() => { setId(run.id); setOpen(true) }}>{props.label ?? 'Review changes'} <ChevronRight size={15} /></button>
    </div>}
    {open && <Modal title="Pending sandbox changes" close={close}>
      <div className="pending-body">
        <label>Run
          <select value={run.id} onChange={e => setId(e.target.value)}>
            {pending.map((item, i) => <option key={item.id} value={item.id}>{i + 1} · {item.label} ({item.changes.length})</option>)}
          </select>
        </label>
        <ReviewRun key={run.id + '-' + run.changes.length} run={run} close={close} {...props} />
      </div>
    </Modal>}
  </>
}
