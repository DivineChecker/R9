import { X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Navigate } from 'react-router-dom'
import { IconButton } from '../components/common'
import { useAction, useApi, useSession } from './api'
import { Shell, useProjectList } from './Shell'

type User = { user_id: string; email: string; role: string; status: string; projects: number; limits: Record<string, number | null>; usage: { minutes: number; tokens: number; cost_usd: number } }
type Overview = { settings: Record<string, number | string>; invites: string[]; cost_usd: number; active_runs: number; computers: { cloud: boolean; server: boolean }; apps: { project_id: string; slug: string; url: string; status: string; owner: string }[] }
const LIMITS: [string, string][] = [['max_projects', 'Projects'], ['max_active_runs', 'Builds at once'], ['max_published', 'Published apps'], ['monthly_minutes', 'Running minutes a month']]
const SERVICE: [string, string][] = [['service_ceiling_usd', 'Monthly cost ceiling, USD'], ['vm_hour_usd', 'Estimated cost per computer hour, USD'], ['run_token_limit', 'AI tokens before a build pauses']]

function UserRow({ user, roles, act, busy, reload }: { user: User; roles: string[]; busy: string; act: (name: string, work: () => Promise<unknown>) => Promise<boolean>; reload: () => Promise<void> }) {
  const api = useApi()
  const { me, notify } = useSession()
  const [open, setOpen] = useState(false)
  const [limits, setLimits] = useState(user.limits ?? {})
  const path = '/users/' + user.user_id
  const save = (body: unknown, where = path) => act(user.user_id, async () => {
    const result = await api.send<{ warnings?: string[] }>('PATCH', where, body)
    if (result.warnings?.length) notify(result.warnings.join(' '))
    await reload()
  })
  const self = user.user_id === me.user_id
  return <div className="st-connection" data-testid={'user-row-' + user.user_id}>
    <div className="st-row"><b>{user.email || 'No verified email'} <small className={'st-tag ' + user.status}>{user.status}</small></b>
      <span className="st-actions">
        <select aria-label={'Role of ' + user.email} data-testid={'user-role-' + user.user_id} value={user.role} disabled={!!busy || self} onChange={event => void save({ role: event.target.value }, path + '/role')}>{roles.map(r => <option key={r}>{r}</option>)}</select>
        <button className="secondary-button" data-testid={'user-limits-' + user.user_id} onClick={() => setOpen(!open)}>Limits</button>
        {!self && <button className="secondary-button" data-testid={'user-status-' + user.user_id} disabled={!!busy} onClick={() => void save({ status: user.status === 'active' ? 'suspended' : 'active' })}>{user.status === 'active' ? 'Suspend' : user.status === 'waiting' ? 'Let in' : 'Restore'}</button>}
      </span></div>
    <p className="st-hint">{user.projects} projects, {user.usage.minutes} min this month, {user.usage.tokens.toLocaleString()} tokens, about ${user.usage.cost_usd}</p>
    {open && <form className="st-grid" onSubmit={event => { event.preventDefault(); void save({ limits }) }}>
      {LIMITS.map(([key, label]) => <label className="form-label" key={key}>{label}<input type="number" min={0} placeholder="Default" data-testid={`user-${key}-${user.user_id}`} value={limits[key] ?? ''} onChange={event => setLimits({ ...limits, [key]: event.target.value === '' ? null : Number(event.target.value) })} /></label>)}
      <button className="primary-button" data-testid={'user-limits-save-' + user.user_id} disabled={!!busy}>Save limits</button>
    </form>}
  </div>
}

export function Owner() {
  const { me, notify } = useSession()
  const api = useApi()
  const projects = useProjectList()
  const { busy, act } = useAction()
  const [view, setView] = useState<Overview | null>(null)
  const [users, setUsers] = useState<{ users: User[]; roles: string[] } | null>(null)
  const [settings, setSettings] = useState<Record<string, number | string>>({})
  const [email, setEmail] = useState('')
  const load = useCallback(async () => {
    const [overview, people] = await Promise.all([api.get<Overview>('/admin/overview'), api.get<{ users: User[]; roles: string[] }>('/users')])
    setView(overview); setSettings(overview.settings); setUsers(people)
  }, [api])
  useEffect(() => { if (me.role === 'admin') void act('load', load) }, [act, load, me.role])
  if (me.role !== 'admin') return <Navigate to="/" replace />
  return <Shell projects={projects}><div className="st-page">
    <h1>Owner controls</h1>
    {view && <>
      {!view.computers.cloud && <p className="st-note" data-testid="owner-setup-note">Customers cannot build yet: no Freestyle key is saved. Until then, only your own projects run, on this server.</p>}
      <dl className="st-stats">
        <div><dt>Build computers this month</dt><dd data-testid="service-cost">${view.cost_usd} of ${String(view.settings.service_ceiling_usd)}</dd></div>
        <div><dt>Running now</dt><dd>{view.active_runs}</dd></div>
        <div><dt>Customers</dt><dd>{users?.users.length ?? 0}</dd></div>
      </dl>
      <p className="st-hint">Cost is an estimate from build time. It leaves out published apps, idle time and storage, so check your Freestyle bill too.</p>
      <section><h2>Who can join</h2>
        <div className="st-switch" role="group" aria-label="Sign-up mode">{[['invite', 'Invited people'], ['open', 'Everyone'], ['closed', 'Nobody new']].map(([mode, label]) =>
          <button key={mode} data-testid={'signup-' + mode + '-button'} aria-pressed={settings.signup_mode === mode} disabled={!!busy} onClick={() => void act('mode', async () => { await api.send('PUT', '/admin/settings', { ...view.settings, signup_mode: mode }); await load() })}>{label}</button>)}</div>
        <form className="st-row st-invite" onSubmit={event => { event.preventDefault(); void act('invite', async () => { await api.send('POST', '/admin/invites', { email: email.trim() }); setEmail(''); await load() }) }}>
          <input type="email" required aria-label="Email to invite" placeholder="name@example.com" data-testid="invite-email-input" value={email} onChange={event => setEmail(event.target.value)} /><button className="primary-button" data-testid="invite-button" disabled={!!busy}>Invite</button></form>
        <p className="st-hint">No email is sent. Tell people to sign up with the invited address.</p>
        <div className="st-files">{view.invites.map(item => <span key={item}>{item}<button aria-label={'Remove invite for ' + item} onClick={() => void act('invite', async () => { await api.send('DELETE', '/admin/invites/' + encodeURIComponent(item)); await load() })}><X size={13} /></button></span>)}</div>
      </section>
      <section><h2>Customers</h2>{users?.users.map(u => <UserRow key={u.user_id} user={u} roles={users.roles} act={act} busy={busy} reload={load} />)}</section>
      <section><h2>Published apps</h2>{view.apps.map(a => <div className="st-row st-line" key={a.project_id}><span>{a.url ? <a href={a.url} target="_blank" rel="noreferrer">{a.slug}</a> : a.slug}<small>{a.owner} · {a.status.replace('_', ' ')}</small></span>
        <button className="secondary-button" data-testid={'moderate-' + a.project_id} disabled={!!busy} onClick={() => void act('app', async () => {
          const result = await api.send<{ warnings: string[] }>('POST', `/admin/apps/${a.project_id}/${a.status === 'taken_down' ? 'allow' : 'take-down'}`)
          if (result.warnings.length) notify(result.warnings.join(' '))
          await load()
        })}>{a.status === 'taken_down' ? 'Allow again' : 'Take down'}</button></div>)}{!view.apps.length && <p className="st-empty">No apps are published.</p>}</section>
      <section><h2>Limits for every customer</h2>
        <form className="st-grid" onSubmit={event => { event.preventDefault(); void act('settings', async () => { await api.send('PUT', '/admin/settings', settings); await load(); notify('Limits saved') }) }}>
          {[...LIMITS, ...SERVICE].map(([key, label]) => <label className="form-label" key={key}>{label}<input type="number" min={0} step="any" data-testid={'setting-' + key} value={settings[key] ?? ''} onChange={event => setSettings({ ...settings, [key]: event.target.value === '' ? '' : Number(event.target.value) })} /></label>)}
          <button className="primary-button" data-testid="save-settings-button" disabled={!!busy}>Save limits</button>
        </form></section>
    </>}
  </div></Shell>
}
