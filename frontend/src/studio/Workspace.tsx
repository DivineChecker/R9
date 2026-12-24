import { ExternalLink, Monitor, RotateCw, Smartphone } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { IconButton, Modal } from '../components/common'
import { ACTIVE, ago, useAction, useApi, type Check } from './api'
import { AppSettings } from './AppSettings'
import { CodePanel, TerminalPanel } from './CodePanel'
import type { ProjectContext } from './ProjectPage'
import { PublishPanel } from './PublishPanel'

const TABS = ['Preview', 'Tests', 'Code', 'Terminal', 'Versions', 'Publish', 'Settings'] as const

function Preview({ state, reload }: ProjectContext) {
  const api = useApi()
  const { busy, act } = useAction()
  const [phone, setPhone] = useState(false)
  const [load, setLoad] = useState(0)
  const woken = useRef(false)
  const { project, run, versions } = state
  const active = ACTIVE.includes(run?.status ?? '')
  const wake = (restart: boolean) => void act('wake', async () => { await api.send('POST', `/projects/${project.id}/wake?restart=${restart}`); await reload(); setLoad(n => n + 1) })
  useEffect(() => { if (!woken.current && project.preview_url && !active) { woken.current = true; wake(false) } }, [])
  const started = state.events.findLast(e => e.text === 'The app is running')?.seq ?? 0
  return <div className="st-preview">
    <div className="st-bar"><IconButton title="Reload the preview" onClick={() => setLoad(n => n + 1)}><RotateCw size={15} /></IconButton>
      <IconButton title={phone ? 'Desktop size' : 'Phone size'} onClick={() => setPhone(!phone)}>{phone ? <Monitor size={16} /> : <Smartphone size={16} />}</IconButton>
      <span className="st-hint">{busy ? 'Waking the app' : project.app_running ? 'Working copy' : ''}</span>
      {!!versions.length && <button className="secondary-button" data-testid="restart-app-button" disabled={!!busy || active} onClick={() => wake(true)}>Restart app</button>}
      {project.preview_url && <a className="icon-button" href={project.preview_url} target="_blank" rel="noreferrer" aria-label="Open the preview in a new tab" data-testid="open-preview-link"><ExternalLink size={16} /></a>}</div>
    {project.preview_url && (project.app_running || !active) ? <div className={'st-frame' + (phone ? ' phone' : '')}><iframe key={load + '-' + started} title="App preview" data-testid="preview-frame" src={project.preview_url}
      sandbox={'allow-scripts allow-forms allow-modals allow-popups allow-downloads' + (project.driver === 'cloud' ? ' allow-same-origin' : '')} /></div>
      : <p className="st-empty st-blank" data-testid="preview-empty">{active ? 'The app appears here as soon as it starts.' : 'Nothing is running yet.'}</p>}
  </div>
}

function Shot({ project, check }: { project: string; check: Check }) {
  const api = useApi()
  const [url, setUrl] = useState('')
  const [open, setOpen] = useState(false)
  useEffect(() => {
    let made = ''
    let gone = false
    api.blob(`/projects/${project}/files/${check.shot_id}`).then(blob => { made = URL.createObjectURL(blob); if (gone) URL.revokeObjectURL(made); else setUrl(made) }, () => undefined)
    return () => { gone = true; if (made) URL.revokeObjectURL(made) }
  }, [api, project, check.shot_id])
  return <figure className={'st-shot ' + check.viewport} data-testid={'test-shot-' + check.shot_id}>
    <button aria-label={`Enlarge ${check.name} on ${check.viewport}`} onClick={() => setOpen(true)}>{url && <img src={url} alt={`${check.name} on ${check.viewport}`} />}</button>
    <figcaption><b className={check.ok ? 'good' : 'bad'}>{check.ok ? 'Passed' : 'Failed'}</b> {check.name}<small>{check.viewport}, {ago(check.at)}</small></figcaption>
    {open && <Modal title={check.name} close={() => setOpen(false)}><img src={url} alt="" /></Modal>}
  </figure>
}

function Versions({ state, reload }: ProjectContext) {
  const api = useApi()
  const { busy, act } = useAction()
  const active = ACTIVE.includes(state.run?.status ?? '')
  return <div className="st-panel">{state.versions.map((v, i) => <div className="st-row st-line" key={v.id}><span><b>Version {v.number}</b> <em className={'st-tag ' + (v.status === 'passed' ? 'live' : '')}>{v.status === 'passed' ? 'Tests passed' : v.status === 'edited' ? 'Edited' : 'Unfinished'}</em><small>{v.label} · {ago(v.created_at)}</small></span>
    <span className="st-actions">{v.status === 'passed' && v.run_id && <Link className="secondary-button" to={`/p/${state.project.id}/replay/${v.run_id}`} data-testid={'version-replay-' + v.number}>Replay</Link>}
    {i > 0 && <button className="secondary-button" data-testid={'restore-version-' + v.number} disabled={!!busy || active} onClick={() => void act(v.id, async () => { await api.send('POST', `/projects/${state.project.id}/versions/${v.id}/restore`); await reload() })}>{busy === v.id ? 'Restoring' : 'Restore'}</button>}</span></div>)}
    {!state.versions.length && <p className="st-empty">Each build saves a version you can return to.</p>}</div>
}

export function Workspace({ state, reload }: ProjectContext) {
  const [tab, setTab] = useState<typeof TABS[number]>('Preview')
  const checks = [...(state.run?.checks ?? [])].reverse()
  return <section className="st-work" aria-label="Workspace">
    <div className="st-tabs" role="tablist">{TABS.map(t => <button role="tab" key={t} aria-selected={t === tab} data-testid={`tab-${t.toLowerCase()}`} onClick={() => setTab(t)}>{t}{t === 'Publish' && state.publication?.status === 'live' && <i aria-label="Online" />}</button>)}</div>
    <div className="st-tab" role="tabpanel">
      {tab === 'Preview' && <Preview state={state} reload={reload} />}
      {tab === 'Tests' && <div className="st-panel"><div className="st-shots">{checks.map(c => <Shot key={c.shot_id} project={state.project.id} check={c} />)}</div>{!checks.length && <p className="st-empty">Screenshots from the latest build's browser tests appear here.</p>}</div>}
      {tab === 'Code' && <CodePanel state={state} reload={reload} />}
      {tab === 'Terminal' && <TerminalPanel state={state} reload={reload} />}
      {tab === 'Versions' && <Versions state={state} reload={reload} />}
      {tab === 'Publish' && <PublishPanel state={state} reload={reload} />}
      {tab === 'Settings' && <AppSettings state={state} reload={reload} />}
    </div>
  </section>
}
