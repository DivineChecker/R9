import { AlertTriangle, ChevronRight, FileDiff, Folder, RotateCcw } from 'lucide-react'
import { messageOf } from '../shared'
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useCheckpoints } from '../store/checkpoints'
import { log, useRuntime, useWorkspace } from '../store/state'
import { assertWorkspaceCurrent, flushWorkspace } from '../store/workspaceStorage'
import type { Chat } from '../store/types'
import { compareTask, CHECKPOINT_LIMIT, type Checkpoint, type FileChange, contentAt, planRevert } from '../workspace/checkpoints'
import { lineDiff } from '../workspace/lineDiff'
import { binary } from '../workspace/content'
import { StorageWarning } from './WorkspaceStorage'
import { Modal } from './common'

const fileCount = (count: number) => count + (count === 1 ? ' file' : ' files')
const kind = (file: FileChange) => file.before === null ? 'Added' : file.after === null ? 'Deleted' : 'Changed'
const pageSize = 160

export function LineDiff({ file }: { file: FileChange }) {
  if (binary(file.before ?? '') || binary(file.after ?? '')) return <p className="cp-empty">Binary file · No text diff</p>
  return <TextDiff file={file} />
}

function TextDiff({ file }: { file: FileChange }) {
  const { blocks, total, plus, minus, simplified } = useMemo(() => lineDiff(file), [file])
  const [page, setPage] = useState(0)
  if (!total) return <p className="cp-empty">Empty file</p>
  const begin = page * pageSize
  const end = Math.min(total, begin + pageSize)
  const rows = []
  let lastOld = 0
  for (const block of blocks) {
    if (block.start >= end) break
    const from = Math.max(0, begin - block.start)
    const to = Math.min(block.lines.length, end - block.start)
    if (to <= from) continue
    const { kind, oldLine, newLine } = block
    if (oldLine + from > lastOld + 1 && rows.length) {
      rows.push(<div className="cp-gap" key={'gap-' + block.start}>···</div>)
    }
    for (let i = from; i < to; i++) {
      if (kind !== 'plus') lastOld = oldLine + i
      rows.push(<div key={block.start + i} className={'cp-line ' + kind}>
        <span>{kind !== 'plus' && oldLine + i}</span><span>{kind !== 'minus' && newLine + i}</span>
        <b>{kind === 'plus' ? '+' : kind === 'minus' ? '−' : ' '}</b>
        <code>{block.lines[i].replace(/\r$/, '␍')}</code>
      </div>)
    }
  }
  return <div className="cp-diff">
    <div className="cp-stats">
      <span className="plus">+{plus}</span><span className="minus">−{minus}</span>
      {simplified && <span>Full replacement</span>}
      {total > pageSize && <div>
        <button type="button" disabled={!page} onClick={() => setPage(page - 1)}>Previous</button>
        {page + 1} / {Math.ceil(total / pageSize)}
        <button type="button" disabled={end === total} onClick={() => setPage(page + 1)}>Next</button>
      </div>}
    </div>
    <div key={page} className="cp-lines" tabIndex={0} aria-label={'Line diff for ' + file.path}>{rows}</div>
  </div>
}

type Request = { task: Checkpoint; path?: string }
function RevertDialog({ task, path, close }: Request & { close: () => void }) {
  const current = useWorkspace()
  const busy = useRuntime(state => !!state.stage)
  const plan = planRevert(task, current, path)
  const [stale, setStale] = useState('')
  const warning = plan.conflicts.length > 0
  const [applying, setApplying] = useState(false)
  async function apply() {
    if (!plan.next || !plan.changed || applying) return
    setApplying(true)
    try {
      await assertWorkspaceCurrent()
      const latest = useWorkspace.getState()
      if (latest.files !== current.files || latest.folders !== current.folders || useRuntime.getState().stage) {
        setStale('The workspace changed. Reopen this confirmation to review it.')
        return
      }
      useWorkspace.setState(plan.next)
      const saved = await flushWorkspace()
      const label = path ? 'Reverted ' + path : 'Reverted task changes'
      log(saved ? label + '.' : label + ' in this tab only.', saved ? 'ok' : 'warn')
      close()
    } catch (error) { setStale(messageOf(error)) }
    finally { setApplying(false) }
  }
  return <Modal title={path ? 'Revert file?' : 'Revert task?'} close={close}>
    {!plan.next ? <p className="cp-warning">A file or folder is in the way. Move it before reverting to avoid losing other work.</p> :
      warning ? <p className="cp-warning" role="alert"><AlertTriangle size={18} />Later edits will be lost. These paths changed after the task and will be overwritten or removed.</p> :
      <p className="modal-copy">Restore the listed paths to their state before this task. Files added by the task will be removed.</p>}
    {warning && plan.next && <pre className="approval-detail">{plan.conflicts.join('\n')}</pre>}
    {warning && plan.next && <p className="modal-copy">All changes to revert</p>}
    <pre className="approval-detail">{plan.next ? [
      ...plan.pending.map(item => (item.before === null ? 'Remove  ' : 'Restore  ') + item.path),
      ...plan.removed.map(dir => 'Remove  ' + dir + '/'),
      ...plan.restored.map(dir => 'Restore  ' + dir + '/'),
    ].join('\n') : plan.blocked.join('\n')}</pre>
    {stale && <p className="cp-warning" role="alert">{stale}</p>}
    <div className="modal-actions">
      <button type="button" className="secondary-button" onClick={close}>Cancel</button>
      {plan.next && <button type="button" className="primary-button danger-button" disabled={busy || applying || !!stale || !plan.changed} onClick={apply}>
        {warning ? 'Discard later edits and revert' : path ? 'Revert file' : 'Revert task'}
      </button>}
    </div>
  </Modal>
}

function ChangeRow({ file, restored, disabled, revert }: {
  file: FileChange; restored: boolean; disabled: boolean; revert: () => void
}) {
  const [open, setOpen] = useState(false)
  const entry = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (open) entry.current?.scrollIntoView({ block: 'nearest' })
  }, [open])
  return <div className="cp-entry" ref={entry}>
    <div className="cp-file">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} title={'View diff for ' + file.path}>
        <ChevronRight size={15} /><span className={'cp-kind ' + kind(file)}>{kind(file)}</span>
        <span className="cp-path">{file.path}</span>
      </button>
      {restored ? <span className="cp-restored">Reverted</span> :
        <button className="cp-action" type="button" onClick={revert} disabled={disabled} aria-label={'Revert ' + file.path}>Revert</button>}
    </div>
    {open && <LineDiff file={file} />}
  </div>
}

export function TaskChanges({ task, busy, expanded = false }: { task: Checkpoint; busy: boolean; expanded?: boolean }) {
  const [reviewing, setReviewing] = useState(expanded)
  const reviewId = useId()
  const files = useWorkspace(state => state.files)
  const folders = useWorkspace(state => state.folders)
  const [request, setRequest] = useState<Request | null>(null)
  const { changes, addedFolders, deletedFolders } = task
  const pending = changes.some(file => contentAt(files, file.path) !== file.before)
  const unsaved = useCheckpoints(state => state.unavailable && state.unsaved.includes(task.id))
  const status = task.status === 'completed' ? '' : task.status === 'failed' ? 'Failed · ' : 'Stopped · '
  const foldersChanged = addedFolders.length || deletedFolders.length
  const remaining = pending || Boolean(foldersChanged && planRevert(task, { files, folders, active: '' }).changed)
  if (!changes.length && !foldersChanged) return expanded ? <div className="cp-empty">{status}No workspace changes</div> : null
  return <section className="cp-card" aria-label="Task changes">
    <div className="cp-title">
      <div><FileDiff size={17} />{status}{fileCount(changes.length)} changed</div>
      <div className="cp-title-actions">
        {!expanded && <button type="button" className="cp-action" aria-controls={reviewId}
          aria-expanded={reviewing} onClick={() => setReviewing(!reviewing)}>Review changes</button>}
        {remaining ? <button type="button" className="cp-action" aria-label="Revert task changes" disabled={busy}
          onClick={() => setRequest({ task })}><RotateCcw size={14} />Revert</button> : <span className="cp-restored">Reverted</span>}
      </div>
    </div>
    {unsaved && <div className="cp-warning">This checkpoint is only available in this tab.</div>}
    <div id={reviewId} hidden={!reviewing}>
      {changes.map(file => <ChangeRow key={file.path} file={file} disabled={busy}
        restored={contentAt(files, file.path) === file.before} revert={() => setRequest({ task, path: file.path })} />)}
      {[...addedFolders, ...deletedFolders].map(dir => <div className="cp-folder" key={dir}>
        <Folder size={14} />{addedFolders.includes(dir) ? 'Added' : 'Deleted'} folder · {dir}/
      </div>)}
    </div>
    {request && <RevertDialog {...request} close={() => setRequest(null)} />}
  </section>
}

export function CheckpointHistory({ busy, close }: { busy: boolean; close: () => void }) {
  const { tasks: history, loading, unavailable } = useCheckpoints()
  const [selected, setSelected] = useState('')
  const chat = useWorkspace(state => state.chat)
  const versions = useWorkspace(state => state.chatVersions?.[state.chat[0]?.id])
  const titles = useMemo(() => {
    const labels = new Map<string, string>()
    function add(items: Chat[]) {
      items.forEach((item, index) => {
        if (item.role === 'assistant') labels.set(item.id, items[index - 1]?.text.slice(0, 120))
      })
    }
    add(chat)
    versions?.others.forEach(item => add(item.chat))
    return labels
  }, [chat, versions])
  const tasks = history.filter(item => titles.has(item.id))
  const workspace = useWorkspace()
  const passing = workspace.lastPassing
  const delta = useMemo(() => passing && compareTask('last-passing', passing.created, 'completed', passing, workspace),
    [passing, workspace.files, workspace.folders])
  const current = tasks.find(item => item.id === selected)
  return <Modal title="Task checkpoints" close={close}>
      <div className="cp-history-body">
        {unavailable && <StorageWarning />}
        {current ? <>
          <button className="cp-action" type="button" onClick={() => setSelected('')}>← All checkpoints</button>
          <h3>{titles.get(current.id) ?? 'Agent task'}</h3>
          <TaskChanges key={current.id} task={current} busy={busy} expanded />
        </> : <>
          {delta && <div>
            <h3>Last passing tests · {new Date(delta.created).toLocaleString()}</h3>
            <p className="modal-copy">Review changes since all discovered tests passed. Reverting restores that snapshot.</p>
            <TaskChanges key={delta.created} task={delta} busy={busy} expanded />
          </div>}
          <p className="modal-copy">Checkpoints for this chat from the last {CHECKPOINT_LIMIT} project tasks.</p>
          {!tasks.length && <p className="cp-empty">{loading ? 'Loading checkpoints…' : 'No checkpoints yet. Send a task to get started.'}</p>}
          {tasks.map(task => <button key={task.id} className="cp-history-item" type="button" onClick={() => setSelected(task.id)}>
            <span>{titles.get(task.id) ?? 'Agent task'}<small>{new Date(task.created).toLocaleString()} · {task.status}</small></span>
            <span>{fileCount(task.changes.length)}</span><ChevronRight size={16} />
          </button>)}
        </>}
      </div>
    </Modal>
}
