import { Copy } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { RevMark } from '../components/common'
import { ago, useAction, useApi, useSession } from './api'
import { Composer } from './Composer'
import { ConnectDialog } from './Connections'
import { ImportDialog } from './ImportDialog'
import { DRAFT } from './Landing'
import { runLabel, Shell, useProjectList } from './Shell'

export function Home() {
  const { me, refresh } = useSession()
  const api = useApi()
  const navigate = useNavigate()
  const projects = useProjectList()
  const { busy, act } = useAction()
  const [text, setText] = useState(() => sessionStorage.getItem(DRAFT) ?? '')
  const [files, setFiles] = useState<File[]>([])
  const [server, setServer] = useState(false)
  const [dialog, setDialog] = useState<'connect' | 'import' | ''>('')
  const start = () => void act('start', async () => {
    const { id } = await api.send<{ id: string }>('POST', '/projects', { on_server: server })
    try {
      const file_ids: string[] = []
      for (const file of files) {
        const form = new FormData()
        form.append('file', file)
        file_ids.push((await api.send<{ id: string }>('POST', `/projects/${id}/uploads`, form)).id)
      }
      await api.send('POST', `/projects/${id}/messages`, { text, file_ids })
    } catch (error) {
      await api.send('DELETE', '/projects/' + id).catch(() => undefined)
      throw error
    }
    sessionStorage.removeItem(DRAFT)
    navigate('/p/' + id)
  })
  return <Shell projects={projects}>
    <div className="st-home">
      <h1><RevMark /> What should we build?</h1>
      {!me.computers.cloud && !me.computers.server && <p className="st-note" data-testid="no-computers-note">Building is paused until the service owner connects cloud computers.</p>}
      {!me.computers.cloud && me.role === 'admin' && <p className="st-note" data-testid="owner-cloud-note">Cloud computers are not connected. {me.computers.server ? 'Your own projects run on this server; customers cannot build yet.' : 'Nobody can build yet.'}</p>}
      <Composer text={text} setText={setText} files={files} setFiles={setFiles} busy={!!busy} placeholder="Describe the app, who uses it and what they need to do"
        submit={() => me.connections ? start() : setDialog('connect')} />
      <div className="st-home-tools">
        {me.computers.cloud && me.computers.server && <label className="check-label"><input type="checkbox" data-testid="run-on-server-checkbox" checked={server} onChange={event => setServer(event.target.checked)} />Run on this server instead of the cloud</label>}
        <button data-testid="open-import-button" onClick={() => setDialog('import')}><Copy size={15} /> Copy a project from this browser</button>
      </div>
      {!!projects?.length && <section aria-label="Your apps"><h2>Your apps</h2><div className="st-list">
        {projects.map(p => <Link key={p.id} to={'/p/' + p.id} data-testid={'home-project-' + p.id}><b>{p.name}</b>
          <span className={'st-tag ' + (p.run_status ?? (p.live_url ? 'live' : ''))}>{runLabel(p.run_status) ?? (p.live_url ? 'Online' : '')}</span><small>{ago(p.updated_at)}</small></Link>)}
      </div></section>}
    </div>
    {dialog === 'connect' && <ConnectDialog close={() => setDialog('')} done={() => { setDialog(''); void refresh().then(start) }} />}
    {dialog === 'import' && <ImportDialog close={() => setDialog('')} />}
  </Shell>
}
