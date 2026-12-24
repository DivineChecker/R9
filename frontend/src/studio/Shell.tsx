import { UserButton } from '@clerk/react'
import { FolderClock, Menu, Plus, Settings2, ShieldCheck, X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Link, NavLink, useLocation } from 'react-router-dom'
import { RevMark } from '../components/common'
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

export function Shell({ children, projects }: { children: ReactNode; projects: Project[] | null }) {
  const { me } = useSession()
  const [open, setOpen] = useState(false)
  const place = useLocation().pathname
  useEffect(() => setOpen(false), [place])
  return <div className="st-shell">
    <button className="icon-button st-menu" aria-label={open ? 'Close menu' : 'Open menu'} data-testid="menu-toggle-button" onClick={() => setOpen(!open)}>{open ? <X size={20} /> : <Menu size={20} />}</button>
    <nav className={'st-side' + (open ? ' open' : '')} aria-label="Main">
      <Link to="/" className="st-brand" data-testid="brand-home-link"><RevMark /> Rev9 Studio</Link>
      <Link to="/" className="st-new" data-testid="new-app-link"><Plus size={17} /> New app</Link>
      <div className="st-projects">
        {projects?.map(p => <NavLink key={p.id} to={'/p/' + p.id} data-testid={'project-link-' + p.id}>
          <span>{p.name}</span>{(runLabel(p.run_status) ?? (p.live_url && 'Online')) && <small className={'st-tag ' + (p.run_status ?? 'live')}>{runLabel(p.run_status) ?? 'Online'}</small>}
        </NavLink>)}
      </div>
      <NavLink to="/classic" data-testid="classic-link"><FolderClock size={17} /> Classic workspace</NavLink>
      <NavLink to="/settings" data-testid="settings-link"><Settings2 size={17} /> Settings</NavLink>
      {me.role === 'admin' && <NavLink to="/owner" data-testid="owner-link"><ShieldCheck size={17} /> Owner controls</NavLink>}
      <div className="st-user"><UserButton /><span>{me.email}</span></div>
    </nav>
    <main className="st-main">{children}</main>
  </div>
}
