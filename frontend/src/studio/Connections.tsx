import { Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { IconButton, Modal } from '../components/common'
import { saveTabKey, useAction, useApi, useSession, type Connection } from './api'

type Listing = { connections: Connection[]; providers: { id: string; name: string }[] }

export function useConnections() {
  const api = useApi()
  const { notify } = useSession()
  const [data, setData] = useState<Listing | null>(null)
  const load = useCallback(() => api.get<Listing>('/connections').then(setData, error => notify(error.message)), [api, notify])
  useEffect(() => { void load() }, [load])
  return { data, load }
}

export function ConnectForm({ done }: { done: () => void }) {
  const api = useApi()
  const { data } = useConnections()
  const { busy, act } = useAction()
  const [provider, setProvider] = useState('')
  const [key, setKey] = useState('')
  const [keep, setKeep] = useState(true)
  const chosen = provider || data?.providers[0]?.id || ''
  return <form onSubmit={event => { event.preventDefault(); void act('connect', async () => {
    const made = await api.send<Connection>('POST', '/connections', { provider: chosen, key, storage: keep ? 'server' : 'tab' })
    if (!keep) saveTabKey(made.id, key)
    setKey('')
    done()
  }) }}>
    <label className="form-label">AI provider<select data-testid="provider-select" value={chosen} onChange={event => setProvider(event.target.value)}>{data?.providers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    {chosen !== 'builtin' ? <>
      <label className="form-label">API key<input type="password" autoComplete="off" data-testid="provider-key-input" value={key} onChange={event => setKey(event.target.value)} /></label>
      <label className="check-label"><input type="checkbox" data-testid="store-key-checkbox" checked={keep} onChange={event => setKeep(event.target.checked)} />Store this key encrypted, so builds continue after I close the tab</label>
      {!keep && <p className="st-hint">Builds will pause whenever this tab is closed.</p>}
    </> : <p className="st-hint">Uses the credits of the account that owns this studio. Only you can see this option.</p>}
    <div className="modal-actions"><button className="primary-button" data-testid="connect-provider-button" disabled={!!busy || (chosen !== 'builtin' && key.trim().length < 8)}>{busy ? 'Checking the key' : 'Connect'}</button></div>
  </form>
}

export function ConnectDialog({ close, done }: { close: () => void; done: () => void }) {
  return <Modal title="Connect your AI" close={close}>
    <p className="modal-copy">Rev9 works with your own account at an AI provider, and they bill you directly. Your key never enters the computer that runs your app.</p>
    <ConnectForm done={done} />
  </Modal>
}

export function ConnectionList() {
  const api = useApi()
  const { refresh } = useSession()
  const { data, load } = useConnections()
  const { busy, act } = useAction()
  const [adding, setAdding] = useState(false)
  const change = (id: string, body: unknown) => act(id, async () => { await api.send('PATCH', '/connections/' + id, body); await load() })
  return <>
    {data?.connections.map((c, i) => <div key={c.id} className="st-connection" data-testid={'connection-' + c.id}>
      <div className="st-row"><b>{c.name}{i === 0 ? <small className="st-tag live">Used first</small> : <small className="st-tag">Backup {i}</small>}</b>
        <span className="st-actions">{i > 0 && <button className="secondary-button" data-testid={'connection-first-' + c.id} disabled={!!busy} onClick={() => void change(c.id, { first: true })}>Use first</button>}
          <IconButton title={'Remove ' + c.name} disabled={!!busy} onClick={() => void act(c.id, async () => { await api.send('DELETE', '/connections/' + c.id); await load(); await refresh() })}><Trash2 size={16} /></IconButton></span></div>
      <label className="form-label">Model<input list={'models-' + c.id} data-testid={'connection-model-' + c.id} defaultValue={c.model} onBlur={event => { if (event.target.value.trim() && event.target.value !== c.model) void change(c.id, { model: event.target.value.trim() }) }} />
        <datalist id={'models-' + c.id}>{c.models.map(m => <option key={m} value={m} />)}</datalist></label>
      <label className="check-label"><input type="checkbox" data-testid={'connection-vision-' + c.id} checked={c.vision} onChange={event => void change(c.id, { vision: event.target.checked })} />This model can look at images and screenshots</label>
      {c.storage === 'tab' && <p className="st-hint">The key stays in this tab. Builds pause when it closes.</p>}
    </div>)}
    {data && !data.connections.length && <p className="st-empty">Connect a provider to start building.</p>}
    <button className="secondary-button" data-testid="add-connection-button" onClick={() => setAdding(true)}>Add a connection</button>
    {adding && <ConnectDialog close={() => setAdding(false)} done={() => { setAdding(false); void load(); void refresh() }} />}
  </>
}
