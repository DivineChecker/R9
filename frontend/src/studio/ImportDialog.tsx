import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Modal } from '../components/common'
import { FIRST_PROJECT } from '../store/projectTypes'
import { workspaceDatabase } from '../store/workspaceDb'
import type { FilesMap } from '../store/types'
import { useAction, useApi } from './api'

type Local = { name: string; files: FilesMap }

async function readBrowserProjects(): Promise<Local[]> {
  const db = workspaceDatabase()
  const list = (await db.directory())?.projects ?? [{ id: FIRST_PROJECT, name: 'Workspace' }]
  const found: Local[] = []
  for (const project of list) {
    const files = (await db.read(project.id))?.workspace.files
    if (files && Object.keys(files).length) found.push({ name: project.name, files })
  }
  return found
}

export function ImportDialog({ close }: { close: () => void }) {
  const api = useApi()
  const navigate = useNavigate()
  const { busy, act } = useAction()
  const [items, setItems] = useState<Local[] | null>(null)
  useEffect(() => { readBrowserProjects().then(setItems, () => setItems([])) }, [])
  return <Modal title="Copy a project into your account" close={close}>
    <p className="modal-copy">These projects are saved in this browser by the classic workspace. Copying leaves the originals in place.</p>
    {items?.map((item, i) => <div className="st-row st-line" key={i}><span>{item.name}<small>{Object.keys(item.files).length} files</small></span>
      <button className="secondary-button" data-testid={`import-project-${i}`} disabled={!!busy} onClick={() => void act('copy', async () => {
        const { id } = await api.send<{ id: string }>('POST', '/projects', { name: item.name.slice(0, 80), files: item.files })
        navigate('/p/' + id)
      })}>Copy</button></div>)}
    {items && !items.length && <p className="st-empty" data-testid="import-empty">No projects were found in this browser. Projects made on another address can be moved by exporting a ZIP there and importing it in the classic workspace here.</p>}
  </Modal>
}
