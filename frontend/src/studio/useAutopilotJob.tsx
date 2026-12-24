import { useCallback, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useProjects } from '../store/workspaceStorage'
import { useWorkspace } from '../store/state'
import { INITIAL_FILES } from '../workspace/starter'
import { useAction, useApi, useSession } from './api'
import { ConnectDialog } from './Connections'

/** Sends the open files and a goal to the server, where the job runs without this tab. */
export function useAutopilotJob(started: () => void) {
  const api = useApi()
  const navigate = useNavigate()
  const { me, refresh } = useSession()
  const { busy, act } = useAction()
  const [uploads, setUploads] = useState<File[]>([])
  const [waiting, setWaiting] = useState('')
  const launch = useCallback((text: string) => act('job', async () => {
    const { files } = useWorkspace.getState()
    const { active, projects } = useProjects.getState()
    const paths = Object.keys(files)
    const untouched = paths.every(path => files[path] === (INITIAL_FILES as Record<string, string>)[path])
    const full = paths.length > 0 && !untouched
    const project = projects.find(p => p.id === active)?.name ?? 'Workspace'
    const name = !full ? '' : project === 'Workspace' ? text.split('\n')[0].slice(0, 48) : project
    const { id } = await api.send<{ id: string }>('POST', '/projects', { name: name.slice(0, 80), files: full ? files : null })
    try {
      const file_ids: string[] = []
      for (const file of uploads) {
        const form = new FormData()
        form.append('file', file)
        file_ids.push((await api.send<{ id: string }>('POST', `/projects/${id}/uploads`, form)).id)
      }
      await api.send('POST', `/projects/${id}/messages`, { text, file_ids })
    } catch (error) {
      await api.send('DELETE', '/projects/' + id).catch(() => undefined)
      throw error
    }
    setUploads([])
    started()
    navigate('/p/' + id)
  }), [act, api, navigate, started, uploads])
  const start = (text: string) => { if (busy || !text.trim()) return; if (me.connections) void launch(text); else setWaiting(text) }
  const dialog = waiting && <ConnectDialog close={() => setWaiting('')} done={() => { const text = waiting; setWaiting(''); void refresh().then(() => launch(text)) }} />
  return { start, dialog, busy: !!busy, uploads, setUploads, ready: me.computers.cloud || me.computers.server }
}
