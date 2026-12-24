import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { ACTIVE, messageOf, useApi, useSession, type ProjectState } from './api'
import { Chat } from './Chat'
import { Shell, useProjectList } from './Shell'
import { Workspace } from './Workspace'

export type ProjectContext = { state: ProjectState; reload: () => Promise<void> }

function useProjectState(id: string) {
  const api = useApi()
  const [state, setState] = useState<ProjectState | null>(null)
  const [error, setError] = useState('')
  const seq = useRef(0)
  const current = useRef(id)
  const reload = useCallback(async () => {
    const asked = seq.current
    try {
      const next = await api.get<ProjectState>(`/projects/${id}/state?after=${asked}`)
      if (current.current !== id) return
      setState(old => {
        const last = old?.events.at(-1)?.seq ?? 0
        return { ...next, events: [...(old?.events ?? []), ...next.events.filter(e => e.seq > last)] }
      })
      seq.current = Math.max(seq.current, next.events.at(-1)?.seq ?? 0)
      setError('')
    } catch (failure) { setError(messageOf(failure)) }
  }, [api, id])
  useEffect(() => { current.current = id; seq.current = 0; setState(null); void reload() }, [id, reload])
  const quick = ACTIVE.includes(state?.run?.status ?? '') || state?.publication?.status === 'deploying'
  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) void reload() }, quick ? 1500 : 6000)
    return () => clearInterval(timer)
  }, [reload, quick])
  return { state, error, reload }
}

export function ProjectPage() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const { notify } = useSession()
  const projects = useProjectList()
  const { state, error, reload } = useProjectState(id)
  const [side, setSide] = useState<'chat' | 'app'>('chat')
  useEffect(() => { if (error === 'Project not found') { notify(error); navigate('/', { replace: true }) } }, [error, navigate, notify])
  return <Shell projects={projects}>
    {!state ? <p className="st-center" role="status">{error || 'Opening the project'}</p> : <div className="st-project" data-side={side}>
      <div className="st-sides st-switch" role="group" aria-label="View">
        <button aria-pressed={side === 'chat'} data-testid="show-chat-button" onClick={() => setSide('chat')}>Chat</button>
        <button aria-pressed={side === 'app'} data-testid="show-app-button" onClick={() => setSide('app')}>App</button>
      </div>
      <Chat key={'chat' + id} state={state} reload={reload} />
      <Workspace key={'work' + id} state={state} reload={reload} />
      {error && <p className="st-offline" role="status">{error}</p>}
    </div>}
  </Shell>
}
