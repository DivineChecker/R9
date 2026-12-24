import { UserButton } from '@clerk/react'
import { Bot, Settings, ShieldCheck } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useApi, useSession, type Project } from './api'

const LABELS: Record<string, string> = { planning: 'Planning', running: 'Building', waiting_user: 'Needs you', awaiting_approval: 'Plan ready', paused: 'Paused' }
export const runLabel = (status?: string) => status ? LABELS[status] : undefined

export function useProjectList() {
  const api = useApi()
  const [projects, setProjects] = useState<Project[] | null>(null)
  const place = useLocation().pathname
  useEffect(() => {
    let stop = false
    const load = () => api.get<Project[]>('/projects').then(rows => { if (!stop) setProjects(rows) }, () => undefined)
    void load()
    const timer = setInterval(load, 10000)
    return () => { stop = true; clearInterval(timer) }
  }, [api, place])
  return projects
}

export const Shell = ({ children }: { children: ReactNode }) => <div className="st-main">{children}</div>

export function JobList({ open }: { open: (id: string) => void }) {
  const jobs = useProjectList()
  const place = useLocation().pathname
  if (!jobs?.length) return null
  return <><div className="chat-section-title"><button type="button">Autopilot jobs</button></div>
    <div className="thread-list st-jobs">{jobs.map(p => <div className="listing-row" key={p.id}>
      <button type="button" className="listing-main" title={p.name} aria-current={place.startsWith('/p/' + p.id)} data-testid={'job-link-' + p.id} onClick={() => open(p.id)}><Bot size={16} /><span>{p.name}</span></button>
      {(runLabel(p.run_status) ?? (p.live_url && 'Online')) && <small className={'st-tag ' + (p.run_status ?? 'live')}>{runLabel(p.run_status) ?? 'Online'}</small>}
    </div>)}</div></>
}

export function RailLinks() {
  const { me } = useSession()
  const place = useLocation().pathname
  return <>
    {me.role === 'admin' && <Link className={'icon-button' + (place === '/owner' ? ' rail-selected' : '')} to="/owner" title="Owner controls" aria-label="Owner controls" data-testid="owner-link"><ShieldCheck size={20} /></Link>}
    <Link className={'icon-button' + (place === '/settings' ? ' rail-selected' : '')} to="/settings" title="Settings" aria-label="Settings" data-testid="settings-link"><Settings size={20} /></Link>
    <span title={me.email}><UserButton /></span>
  </>
}
