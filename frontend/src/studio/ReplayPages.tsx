import { ArrowLeft, Check, Link2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { Modal, RevMark } from '../components/common'
import { BASE, messageOf, useAction, useApi, useSession } from './api'
import { ReplayPlayer, type Replay } from './ReplayPlayer'
import { Shell, useProjectList } from './Shell'

export function PublicReplay() {
  const { slug = '' } = useParams()
  const [replay, setReplay] = useState<Replay | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    fetch(`${BASE}/replays/${encodeURIComponent(slug)}`).then(async r => {
      if (!r.ok) throw new Error(r.status === 404 ? 'This replay is not available. It may have been unshared.' : 'The replay could not be loaded.')
      setReplay(await r.json())
    }).catch(failure => setError(messageOf(failure)))
  }, [slug])
  const load = useCallback(async (id: string) => `${BASE}/replays/${encodeURIComponent(slug)}/shots/${id}`, [slug])
  useEffect(() => { if (replay) document.title = replay.title + ' · Rev9 Studio' }, [replay])
  return <div className="home-shell rp-page">
    <header className="st-top"><Link to="/" className="st-brand" data-testid="replay-home-link"><RevMark /> Rev9 Studio</Link><Link to="/" className="secondary-button" data-testid="replay-build-own-link">Build your own</Link></header>
    {error ? <p className="st-center" role="alert" data-testid="replay-error">{error}</p> : replay && <main><h1>{replay.title}</h1><ReplayPlayer replay={replay} load={load} /></main>}
  </div>
}

function ShareDialog({ link, busy, share, stop, close }: { link: string; busy: boolean; share: () => void; stop: () => void; close: () => void }) {
  const { notify } = useSession()
  const [copied, setCopied] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const copy = () => navigator.clipboard.writeText(link).then(() => setCopied(true), () => { field.current?.select(); notify('Copy the selected link.') })
  return <Modal title="Share this replay" close={close}>
    <p className="modal-copy">Anyone with the link can see your request, the plan, the steps, the screenshots and the summary. If the app is online, they can use it too.</p>
    {link ? <><div className="st-row st-invite"><input ref={field} readOnly aria-label="Replay link" data-testid="replay-link-input" value={link} onFocus={event => event.target.select()} />
      <button className="primary-button" data-testid="copy-replay-link-button" onClick={() => void copy()}>{copied ? <><Check size={14} /> Copied</> : 'Copy'}</button></div>
      <div className="modal-actions"><button className="secondary-button" data-testid="unshare-replay-button" disabled={busy} onClick={stop}>Stop sharing</button></div></>
      : <div className="modal-actions"><button className="secondary-button" onClick={close}>Cancel</button><button className="primary-button" data-testid="create-replay-link-button" disabled={busy} onClick={share}>Create link</button></div>}
  </Modal>
}

export function PrivateReplay() {
  const { id = '', runId = '' } = useParams()
  const api = useApi()
  const projects = useProjectList()
  const { busy, act } = useAction()
  const [data, setData] = useState<{ replay: Replay; slug: string | null } | null>(null)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const path = `/projects/${id}/runs/${runId}/replay`
  const shots = useRef(new Map<string, Promise<string>>())
  useEffect(() => { api.get<{ replay: Replay; slug: string | null }>(path).then(setData, failure => setError(messageOf(failure))) }, [api, path])
  useEffect(() => { const held = shots.current; return () => { for (const url of held.values()) url.then(URL.revokeObjectURL, () => undefined); held.clear() } }, [])
  const load = useCallback((shot: string) => {
    const known = shots.current.get(shot)
    if (known) return known
    const made = api.blob(`/projects/${id}/files/${shot}`).then(blob => URL.createObjectURL(blob))
    shots.current.set(shot, made)
    return made
  }, [api, id])
  return <Shell projects={projects}><div className="rp-private">
    <div className="st-row"><Link to={'/p/' + id} className="secondary-button" data-testid="replay-back-link"><ArrowLeft size={14} /> Project</Link>
      {data && <button className="primary-button" data-testid="share-replay-button" onClick={() => setOpen(true)}><Link2 size={15} /> {data.slug ? 'Shared' : 'Share'}</button>}</div>
    {error && <p className="st-empty" role="alert">{error}</p>}
    {data && <><h1>{data.replay.title}</h1><ReplayPlayer replay={data.replay} load={load} /></>}
    {data && open && <ShareDialog link={data.slug ? `${location.origin}/replay/${data.slug}` : ''} busy={!!busy} close={() => setOpen(false)}
      share={() => void act('share', async () => { const { slug } = await api.send<{ slug: string }>('POST', path); setData({ ...data, slug }) })}
      stop={() => void act('share', async () => { await api.send('DELETE', path); setData({ ...data, slug: null }); setOpen(false) })} />}
  </div></Shell>
}
