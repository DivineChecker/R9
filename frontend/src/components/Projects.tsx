import { Check, Copy, FolderOpen, Github, Pencil, Plus, Trash2, Upload } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { messageOf } from '../shared'
import { changeProject, refreshProjects, useProjects, useWorkspaceStorage } from '../store/workspaceStorage'
import { PROJECT_NAME_LIMIT, type Project, type ProjectChange } from '../store/projectTypes'
import { IconButton, Modal } from './common'

type Form = { kind: 'create' | 'rename' | 'duplicate'; project?: Project; name: string } |
  { kind: 'delete'; project: Project }

export function Projects({ busy, close, importProject, importGitHub, notify }: {
  busy: boolean; close: () => void; importProject: () => void; importGitHub: () => void; notify: (text: string) => void
}) {
  const { projects, active, busy: changing } = useProjects()
  const temporary = useWorkspaceStorage(state => state.temporary)
  const [form, setForm] = useState<Form | null>(null)
  const [error, setError] = useState('')
  const nameField = useRef<HTMLInputElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const blocked = busy || changing || temporary

  useEffect(() => {
    void refreshProjects().catch(error => setError(messageOf(error)))
  }, [])
  useEffect(() => {
    if (form?.kind === 'delete') cancel.current?.focus()
    else if (form) { nameField.current?.focus(); nameField.current?.select() }
    else list.current?.querySelector<HTMLButtonElement>('button[aria-current="true"]')?.focus()
  }, [form?.kind])

  function edit(next: Form | null) {
    setError('')
    setForm(next)
  }

  function dismiss() {
    if (changing) return
    if (form) edit(null)
    else close()
  }

  async function apply(change: ProjectChange) {
    if (blocked) return
    setError('')
    try {
      await changeProject(change)
      const notice = change.kind === 'rename' ? 'Project renamed.' :
        change.kind === 'delete' ? 'Project deleted.' :
        change.kind === 'duplicate' ? 'Project duplicated.' : change.kind === 'create' ? 'Project created.' : ''
      if (notice) notify(notice)
      close()
    } catch (error) {
      setError(messageOf(error))
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!form) return
    if (form.kind === 'delete') void apply({ kind: 'delete', id: form.project.id })
    else if (form.kind === 'create') void apply({ kind: 'create', name: form.name })
    else if (form.project) void apply({ kind: form.kind, id: form.project.id, name: form.name })
  }

  const title = form?.kind === 'create' ? 'New project' : form?.kind === 'rename' ? 'Rename project' :
    form?.kind === 'duplicate' ? 'Duplicate project' : form?.kind === 'delete' ? 'Delete project?' : 'Projects'

  return <Modal title={title} close={dismiss}>
    <div className="project-dialog">
      {error && <p className="cp-warning" role="alert">{error}</p>}
      {changing && <p role="status" className="modal-copy">Saving project changes…</p>}
      {form ? <form onSubmit={submit}>
        {form.kind === 'delete' ? <p className="modal-copy">
          Permanently delete <strong><bdi>{form.project.name}</bdi></strong> and its files, chats, memory, and checkpoints?
        </p> : <>
          {form.kind === 'duplicate' && <p className="modal-copy">Copy the saved files, chats, memory, and checkpoints into a new project.</p>}
          <label className="form-label">Project name
            <input ref={nameField} required maxLength={PROJECT_NAME_LIMIT} value={form.name} disabled={blocked}
              onChange={event => setForm({ ...form, name: event.target.value })} />
          </label>
        </>}
        <div className="modal-actions">
          <button type="button" ref={cancel} className="secondary-button" disabled={changing} onClick={() => edit(null)}>Cancel</button>
          <button type="submit" className={'primary-button' + (form.kind === 'delete' ? ' danger-button' : '')}
            disabled={blocked || (form.kind !== 'delete' && !form.name.trim())}>{form.kind === 'delete' ? 'Delete project' :
              form.kind === 'rename' ? 'Rename' : form.kind === 'duplicate' ? 'Duplicate' : 'Create project'}</button>
        </div>
      </form> : <>
        {(busy || temporary) && <p className="modal-copy">{temporary ? 'Projects are available when IndexedDB is working.' : 'Finish or pause the task to change projects.'}</p>}
        <div className="project-list" ref={list}>
          {projects.map(project => <div key={project.id} className="listing-row">
            <button type="button" className="listing-main" title={'Open ' + project.name} aria-current={project.id === active}
              disabled={blocked} onClick={() => { if (project.id === active) close(); else void apply({ kind: 'open', id: project.id }) }}>
              <FolderOpen size={17} /><bdi>{project.name}</bdi>{project.id === active && <Check size={15} />}
            </button>
            <IconButton title={'Rename ' + project.name} disabled={blocked} onClick={() => edit({ kind: 'rename', project, name: project.name })}><Pencil size={15} /></IconButton>
            <IconButton title={'Duplicate ' + project.name} disabled={blocked} onClick={() => edit({ kind: 'duplicate', project,
              name: project.name.slice(0, PROJECT_NAME_LIMIT - ' copy'.length) + ' copy' })}><Copy size={15} /></IconButton>
            <IconButton title={'Delete ' + project.name} disabled={blocked} onClick={() => edit({ kind: 'delete', project })}><Trash2 size={16} /></IconButton>
          </div>)}
        </div>
        <div className="project-commands">
          <button type="button" className="secondary-button" disabled={blocked} onClick={importProject}><Upload size={16} />Import project</button>
          <button type="button" className="secondary-button" disabled={blocked} onClick={importGitHub}><Github size={16} />Import from GitHub</button>
          <button type="button" className="primary-button" disabled={blocked} onClick={() => edit({ kind: 'create', name: '' })}><Plus size={16} />New project</button>
        </div>
      </>}
    </div>
  </Modal>
}
