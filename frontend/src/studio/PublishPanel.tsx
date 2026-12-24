import { ExternalLink } from 'lucide-react'
import { useState } from 'react'
import { Modal } from '../components/common'
import { ACTIVE, ago, useAction, useApi } from './api'
import type { ProjectContext } from './ProjectPage'

export function PublishPanel({ state, reload }: ProjectContext) {
  const api = useApi()
  const { busy, act } = useAction()
  const [confirm, setConfirm] = useState<'publish' | 'offline' | ''>('')
  const { publication: pub, versions, project } = state
  const latest = versions[0]
  const working = pub?.status === 'deploying'
  const locked = !!busy || working || ACTIVE.includes(state.run?.status ?? '')
  const call = (path: string, body?: unknown) => { setConfirm(''); void act(path, async () => { await api.send('POST', `/projects/${project.id}/publish${path}`, body); await reload() }) }
  const online = pub?.status === 'live'
  const newer = latest && latest.sha !== pub?.current
  return <div className="st-panel" data-testid="publish-panel">
    <h2>{working ? 'Publishing' : online ? 'Your app is online' : pub?.status === 'taken_down' ? 'Taken down by the service owner' : 'Put this app online'}</h2>
    {online && <p><a href={pub.url} target="_blank" rel="noreferrer" data-testid="live-app-link">{new URL(pub.url, location.href).href} <ExternalLink size={13} /></a></p>}
    {!online && !working && pub?.status !== 'taken_down' && <p>Anyone with the link will be able to open it. The online copy has its own data and changes only when you update it.</p>}
    {working && <p role="status">Installing and starting the app. This can take a few minutes.</p>}
    {pub?.error && <pre className="st-error" data-testid="publish-error">{pub.error}</pre>}
    {project.driver === 'local' && <p className="st-hint">This project runs on the Rev9 server, so its page opens inside an isolated frame: sign-in cookies and saved browser data do not work there.</p>}
    <div className="st-actions">
      {pub?.status !== 'taken_down' && <button className="primary-button" data-testid="publish-button" disabled={locked || !latest || (online && !newer)} onClick={() => setConfirm('publish')}>{online ? newer ? `Update to version ${latest.number}` : 'Up to date' : 'Publish'}</button>}
      {online && <button className="secondary-button" data-testid="offline-button" disabled={locked} onClick={() => setConfirm('offline')}>Take offline</button>}
    </div>
    {!latest && <p className="st-hint">Build something first.</p>}
    {online && pub.releases.length > 1 && <><h3>Published versions</h3>{pub.releases.map(r => <div className="st-row st-line" key={r.sha}><span>Version {r.number}<small>{r.label} · {ago(r.at)}</small></span>
      {r.sha === pub.current ? <em className="st-tag live">Online now</em> : <button className="secondary-button" data-testid={'rollback-' + r.number} disabled={locked} onClick={() => call('/rollback', { sha: r.sha })}>Go back to this</button>}</div>)}</>}
    {confirm && <Modal title={confirm === 'publish' ? 'Publish to the internet?' : 'Take the app offline?'} close={() => setConfirm('')}>
      <p className="modal-copy">{confirm === 'offline' ? 'The link stops working. Its data is kept, and you can publish again.' : latest?.status === 'passed' ? `Version ${latest.number} passed its browser tests.` : `Version ${latest?.number} has not passed browser tests. It may not work correctly.`}</p>
      <div className="modal-actions"><button className="secondary-button" onClick={() => setConfirm('')}>Cancel</button><button className="primary-button" data-testid="confirm-publish-button" onClick={() => call(confirm === 'publish' ? '' : '/offline')}>{confirm === 'publish' ? 'Publish' : 'Take offline'}</button></div>
    </Modal>}
  </div>
}
