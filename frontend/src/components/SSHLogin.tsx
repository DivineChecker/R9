import { useEffect, useRef, useState, type FormEvent } from 'react'
import { LockKeyhole, Server as ServerIcon } from 'lucide-react'
import { remoteRequest, serverName, sshRequest, useAccess, type Server } from '../access/session'
import { Modal } from './common'

type Challenge = { fingerprint: string; algorithm: string; challenge: string }

export function SSHLogin({ resolve }: { resolve: (connected: boolean) => void }) {
  const [host, setHost] = useState('')
  const [port, setPort] = useState('22')
  const [user, setUser] = useState('')
  const [key, setKey] = useState<Challenge>()
  const [verified, setVerified] = useState(false)
  const [profiles, setProfiles] = useState<Server[]>([])
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const password = useRef<HTMLInputElement>(null)
  const pending = useRef<AbortController | null>(null)

  function cancel() {
    pending.current?.abort()
    if (password.current) password.current.value = ''
    resolve(false)
  }
  function attach(ssh: Server) {
    useAccess.setState({ ssh })
    resolve(true)
  }
  useEffect(() => {
    const controller = new AbortController()
    pending.current = controller
    const { signal } = controller
    async function load() {
      if (!window.isSecureContext || location.protocol !== 'https:') throw Error('Open the private HTTPS deployment to sign in.')
      const session = await remoteRequest<{ ssh: boolean }>('/session', {}, signal)
      if (!session.ssh) throw Error('SSH access requires the private deployment owner.')
      if (signal.aborted) return
      setReady(true)
      const data = await sshRequest<{ targets: Server[] }>('list', {}, signal)
      if (!signal.aborted) setProfiles(data.targets)
    }
    void load().catch(e => { if (!signal.aborted) setError(e.message) })
    return () => controller.abort()
  }, [])

  async function submit(event: FormEvent) {
    event.preventDefault()
    const signal = pending.current?.signal
    if (!ready || busy || !signal || signal.aborted || location.protocol !== 'https:' || !window.isSecureContext) return
    setBusy(true)
    setError('')
    try {
      if (!key) {
        const result = await sshRequest<Challenge>('probe', { host: host.trim(), user: user.trim(), port: Number(port) }, signal)
        if (!signal.aborted) setKey(result)
      } else if (verified && password.current) {
        const request = sshRequest<Server>('connect', { challenge: key.challenge, password: password.current.value }, signal)
        password.current.value = ''
        const server = await request
        if (!signal.aborted) attach(server)
        else void sshRequest('disconnect', { id: server.id }).catch(() => {})
      }
    } catch (e) {
      if (!signal.aborted) {
        setError(e instanceof Error ? e.message : 'SSH connection failed.')
        setKey(undefined)
        setVerified(false)
      }
    } finally { if (!signal.aborted) setBusy(false) }
  }

  return <Modal title={key ? 'Verify server identity' : 'Connect SSH server'} close={cancel}>
    <form className="provider-form ssh-login" onSubmit={submit} autoComplete="off" onKeyDown={e => e.stopPropagation()}>
      <p className="ssh-privacy"><LockKeyhole size={17} />Your private relay handles sign-in. Rev9 keeps these fields out of chat and model requests.</p>
      {!key ? <>
        {profiles.length > 0 && <details><summary>Use a saved SSH key</summary>
          {profiles.map(s => <button key={s.id} type="button" className="secondary-button" disabled={busy} onClick={() => attach(s)}>
            <ServerIcon size={15} /> {serverName(s)}
          </button>)}
        </details>}
        <div className="ssh-address">
          <label className="form-label">Host or IP address
            <input required autoCapitalize="none" spellCheck={false} maxLength={253} placeholder="vps.example.com" disabled={busy} value={host} onChange={e => setHost(e.target.value)} />
          </label>
          <label className="form-label">Port<input type="number" required min={1} max={65535} disabled={busy} value={port} onChange={e => setPort(e.target.value)} /></label>
        </div>
        <label className="form-label">SSH username
          <input required autoCapitalize="none" spellCheck={false} maxLength={63} placeholder="deploy" disabled={busy} value={user} onChange={e => setUser(e.target.value)} />
        </label>
        <p className="model-hint">Use a non-root account on a public VPS you control. You’ll verify the server before entering your password.</p>
      </> : <>
        <div className="ssh-identity"><strong>{user.trim()}@{host.trim()} · {port}</strong>
          <span>{key.algorithm} fingerprint</span><code>{key.fingerprint}</code></div>
        <p className="model-hint">Compare this fingerprint with the SSH host key in your VPS provider’s trusted console. Cancel if it differs or you can’t verify it.</p>
        <label className="check-label"><input type="checkbox" required checked={verified} disabled={busy}
          onChange={e => { setVerified(e.target.checked); if (password.current) password.current.value = '' }} />I verified this fingerprint</label>
        <label className="form-label">SSH password
          <input type="password" ref={password} required autoComplete="off" maxLength={1024} disabled={busy || !verified} />
        </label>
        <p className="model-hint">Rev9 uses the password once over HTTPS. The connection closes after this task or 10 minutes idle. Each command needs your approval.</p>
      </>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-actions">
        {key && <button type="button" className="disconnect" disabled={busy} onClick={() => { setKey(undefined); setVerified(false) }}>Back</button>}
        <button type="button" className="secondary-button" onClick={cancel}>Cancel</button>
        <button type="submit" className="primary-button" disabled={!ready || busy || (!!key && !verified)}>
          {key ? busy ? 'Connecting…' : 'Connect for this task' : busy ? 'Checking…' : 'Check server'}
        </button>
      </div>
    </form>
  </Modal>
}
