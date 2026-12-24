import { FilePlus2, FolderOpen, Upload } from 'lucide-react'
import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { messageOf } from '../shared'
import { useWorkspace } from '../store/state'
import { emptyWorkspace, PROJECT_NAME_LIMIT } from '../store/projectTypes'
import { changeProject, flushWorkspace } from '../store/workspaceStorage'
import { approvedTree, droppedFiles, pickedFiles, prepareImport, type ImportPlan, type Source } from '../workspace/imports'
import { Modal } from './common'

const quantity = (n: number, noun: string) => n + ' ' + noun + (n === 1 ? '' : 's')

function Review({ plan }: { plan: ImportPlan }) {
  const { added, overwrite, folders, skipped } = plan
  const sections: [string, string[]][] = [['Existing files', overwrite], ['New files', added], ['New folders', folders]]
  return <div className="import-review">
    {sections.map(([title, paths]) =>
      paths.length > 0 && <details key={title} open={paths === overwrite || (paths === added && !overwrite.length)}>
        <summary>{title} · {paths.length}</summary>
        {paths.map(path => <div key={path}><bdi>{path}</bdi></div>)}
      </details>)}
    {skipped.length > 0 && <details open>
      <summary>Skipped · {skipped.length}</summary>
      {skipped.map(({ path, reason }, i) => <div key={i}><bdi>{path || '(empty path)'}</bdi><span>{reason}</span></div>)}
    </details>}
  </div>
}

export function ImportWorkspace({ busy, notify, reveal, open, setOpen, asProject }: {
  open: boolean; asProject: boolean; setOpen: (value: boolean) => void; busy: boolean; notify: (text: string) => void; reveal: () => void
}) {
  const [dragging, setDragging] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [error, setError] = useState('')
  const [plan, setPlan] = useState<ImportPlan | null>(null)
  const [overwrite, setOverwrite] = useState(false)
  const [name, setName] = useState('Imported project')
  const [committing, setCommitting] = useState(false)
  const importing = useRef(false)
  const files = useRef<HTMLInputElement>(null)
  const directory = useRef<HTMLInputElement>(null)
  const controller = useRef<AbortController | null>(null)

  function close() {
    controller.current?.abort()
    controller.current = null
    setOpen(false)
    setScanning(false)
    setDragging(false)
    setError('')
    setPlan(null)
    setOverwrite(false)
    setName('Imported project')
  }

  async function start(sources: AsyncIterable<Source> | Source[]) {
    if (busy || controller.current || plan) return
    const scan = new AbortController()
    controller.current = scan
    setScanning(true)
    setError('')
    setOpen(true)
    try {
      const result = await prepareImport(sources, asProject ? emptyWorkspace : useWorkspace.getState(), scan.signal)
      if (!scan.signal.aborted) setPlan(result)
    } catch (e) {
      if (!scan.signal.aborted) setError(messageOf(e))
    } finally {
      if (controller.current === scan) {
        controller.current = null
        setScanning(false)
      }
    }
  }

  useEffect(() => () => controller.current?.abort(), [])
  useEffect(() => {
    const allowed = () => !busy && !plan && !scanning && (open || !document.querySelector('dialog[open]'))
    function over(event: DragEvent) {
      if (!event.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      const ready = allowed()
      event.dataTransfer.dropEffect = ready ? 'copy' : 'none'
      setDragging(ready)
    }
    function leave(event: DragEvent) {
      if (!event.relatedTarget) setDragging(false)
    }
    function drop(event: DragEvent) {
      setDragging(false)
      if (!event.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      if (allowed()) void start(droppedFiles(event.dataTransfer))
    }
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  }, [busy, plan, scanning, open, asProject])

  function picked(event: ChangeEvent<HTMLInputElement>) {
    if (event.target.files?.length) void start(pickedFiles(event.target.files))
    event.target.value = ''
  }
  const count = plan ? plan.added.length + (overwrite ? plan.overwrite.length : 0) : 0
  const canImport = plan && (count || plan.folders.length) && !busy && !committing && (!asProject || name.trim())
  async function commit() {
    if (!plan || !canImport || importing.current) return
    if (asProject) {
      importing.current = true
      setCommitting(true)
      setError('')
      try {
        const tree = approvedTree(plan, emptyWorkspace, false)
        await changeProject({ kind: 'create', name, workspace: { ...emptyWorkspace, ...tree } })
        close()
        notify('Imported ' + quantity(count, 'file') + ' and ' + quantity(plan.folders.length, 'folder') +
          (plan.skipped.length ? ' · ' + plan.skipped.length + ' skipped' : ''))
      } catch (error) { setError(messageOf(error)) }
      finally { importing.current = false; setCommitting(false) }
      return
    }
    try {
      useWorkspace.setState(approvedTree(plan, useWorkspace.getState(), overwrite))
    } catch (e) {
      setError(messageOf(e))
      setPlan(null)
      setOverwrite(false)
      return
    }
    const skipped = plan.skipped.length + (overwrite ? 0 : plan.overwrite.length)
    close()
    reveal()
    const saved = await flushWorkspace()
    notify('Imported ' + quantity(count, 'file') + ' and ' + quantity(plan.folders.length, 'folder') +
      (skipped ? ' · ' + skipped + ' skipped' : '') + (saved ? '' : ' · In this tab only'))
  }

  return <>
    {dragging && !open && <div className="import-overlay"><Upload size={28} />Drop to review files, folders and ZIPs</div>}
    {open && <Modal title={plan ? 'Review import' : asProject ? 'Import project' : 'Import to workspace'}
      close={() => { if (!importing.current) close() }}>
      <div className="import-body">
        {error && <p role="alert" className="import-error">{error}</p>}
        {asProject && <label className="form-label">Project name<input value={name} maxLength={PROJECT_NAME_LIMIT}
          disabled={committing} onChange={event => setName(event.target.value)} /></label>}
        {scanning ? <p role="status" className="modal-copy">Checking files and archive sizes…</p> : plan ? <>
          <p className="modal-copy">{plan.added.length} new · {plan.overwrite.length} existing · {quantity(plan.folders.length, 'new folder')} · {plan.skipped.length} skipped</p>
          <Review plan={plan} />
          {plan.overwrite.length > 0 && <label className="check-label">
            <input type="checkbox" checked={overwrite} onChange={e => setOverwrite(e.target.checked)} />
            Overwrite {quantity(plan.overwrite.length, 'existing file')} with imported content
          </label>}
          {!plan.added.length && !plan.overwrite.length && !plan.folders.length && <p className="modal-copy">Nothing new to import.</p>}
        </> : <>
          <div className={'import-zone' + (dragging ? ' dragging' : '')}>
            <Upload size={25} /><strong>Drop files, folders or ZIPs here</strong>
            <div>
              <button type="button" className="secondary-button" onClick={() => files.current?.click()}><FilePlus2 size={16} />Files or ZIPs</button>
              <button type="button" className="secondary-button" onClick={() => directory.current?.click()}><FolderOpen size={16} />Folder</button>
            </div>
          </div>
          <input hidden ref={files} type="file" multiple onChange={picked} />
          <input hidden ref={node => { directory.current = node; node?.setAttribute('webkitdirectory', '') }} type="file" multiple onChange={picked} />
          <p className="modal-copy">Up to 500 UTF-8 files and 8 MiB expanded. ZIP inputs can total 16 MiB. Review changes before importing.</p>
        </>}
        <div className="modal-actions">
          <button type="button" className="secondary-button" disabled={committing} onClick={close}>Cancel</button>
          {plan && <button type="button" className="primary-button" disabled={!canImport} onClick={commit}>
            {asProject ? (committing ? 'Importing…' : 'Import project') : overwrite ? 'Import & overwrite' : plan.overwrite.length ? 'Import new only' : 'Import'}
          </button>}
        </div>
      </div>
    </Modal>}
  </>
}
