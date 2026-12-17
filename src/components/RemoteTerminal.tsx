import { serverName, sshRequest, useAccess, type Server } from '../access/session'
import { ExternalLink, FolderUp, Lock, Terminal as TerminalIcon, X } from 'lucide-react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { type FormEvent, useEffect, useRef, useState } from 'react'
import { useWorkspace } from '../store/state'
import { getSaved, setSaved } from '../store/storage'
import { messageOf } from '../shared'
import { prepareWorkspaceCopy, terminalBase, terminalUrlStorage, weenyOrigin } from '../terminal/workspace'
import { IconButton, Modal } from './common'

type Availability = 'checking' | 'unavailable' | 'disabled' | 'locked' | 'ready'
type Connection = 'closed' | 'connecting' | 'open'

async function terminalRequest(path: string, body?: object, signal?: AbortSignal) {
  const response = await fetch(terminalBase + path, {
    method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
  })
  if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('The terminal service is unavailable.')
  const result = await response.json()
  if (!response.ok) throw new Error(typeof result?.error === 'string' ? result.error : 'The terminal request failed.')
  return result
}

export default function RemoteTerminal({ visible, close, keys, busy }: { busy: boolean; visible: boolean; close: () => void; keys: string[] }) {
  const [availability, setAvailability] = useState<Availability>('checking')
  const [connection, setConnection] = useState<Connection>('closed')
  const freestyle = useAccess(state => state.freestyle)
  const [cloudEnabled, setCloudEnabled] = useState(false)
  const attached = useAccess(state => state.ssh)
  const [servers, setServers] = useState<Server[]>([])
  const [selected, select] = useState(attached?.id ?? '')
  const server = servers.find(s => s.id === selected)
  const [address, setAddress] = useState(() => getSaved(terminalUrlStorage, ''))
  const [savedAddress, setSavedAddress] = useState(() => {
    try { return weenyOrigin(getSaved(terminalUrlStorage, '')) } catch { return '' }
  })
  const [password, setPassword] = useState('')
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [copy, setCopy] = useState<ReturnType<typeof prepareWorkspaceCopy> | null>(null)
  const host = useRef<HTMLDivElement>(null)
  const shellControls = useRef<HTMLDivElement>(null)
  const socket = useRef<WebSocket | null>(null)
  const term = useRef<Terminal | null>(null)
  const fit = useRef<FitAddon | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    terminalRequest('/status', undefined, controller.signal).then(result => {
      if (controller.signal.aborted) return
      setCloudEnabled(!!result.freestyle)
      setAvailability(result.enabled ? result.authenticated ? 'ready' : 'locked' : 'disabled')
    }).catch(() => { if (!controller.signal.aborted) setAvailability('unavailable') })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (availability !== 'ready') return
    const controller = new AbortController()
    sshRequest<{ targets: Server[] }>('list', {}, controller.signal).then(data => {
      if (!controller.signal.aborted) setServers(data.targets)
    }).catch(e => { if (!controller.signal.aborted) setError(messageOf(e)) })
    return () => controller.abort()
  }, [availability])

  useEffect(() => {
    if (availability === 'locked') {
      useAccess.setState({ ssh: undefined, freestyle: undefined })
      setCloudEnabled(false)
      setServers([])
      select('')
    }
  }, [availability])

  useEffect(() => {
    if (availability !== 'ready' || !host.current) return
    const terminal = new Terminal({
      fontFamily: '"JetBrains Mono", monospace', fontSize: 13, lineHeight: 1.16, scrollback: 4000,
      cursorBlink: true, theme: { background: '#1d1d1c', foreground: '#e2ddd5', cursor: '#f0a889', selectionBackground: '#525e72' },
      allowProposedApi: false, convertEol: false,
    })
    const addon = new FitAddon()
    terminal.loadAddon(addon)
    terminal.open(host.current)
    terminal.attachCustomKeyEventHandler(event => {
      if (event.type !== 'keydown' || event.key !== 'Escape' || !event.shiftKey) return true
      event.preventDefault()
      shellControls.current?.querySelector<HTMLButtonElement>('button')?.focus()
      return false
    })
    term.current = terminal
    fit.current = addon
    terminal.writeln('Start a shell to open the Linux workspace.')
    const input = terminal.onData(data => {
      const current = socket.current
      if (current?.readyState !== WebSocket.OPEN) return
      if (current.bufferedAmount > 256_000) {
        current.close(4000, 'Input queue full')
        return
      }
      const characters = Array.from(data)
      for (let i = 0; i < characters.length; i += 2048) {
        current.send(JSON.stringify({ type: 'input', data: characters.slice(i, i + 2048).join('') }))
      }
    })
    const onResize = terminal.onResize(({ cols, rows }) => sendSize(cols, rows))
    const observer = new ResizeObserver(() => {
      if (host.current?.clientWidth && host.current.clientHeight) addon.fit()
    })
    observer.observe(host.current)
    return () => {
      const active = socket.current
      socket.current = null
      active?.close()
      observer.disconnect()
      input.dispose()
      onResize.dispose()
      terminal.dispose()
      term.current = null
      fit.current = null
    }
  }, [availability])

  useEffect(() => {
    if (visible && host.current?.clientWidth) fit.current?.fit()
    if (!visible) setPassword('')
  }, [visible, availability])

  function sendSize(cols: number, rows: number) {
    const current = socket.current
    if (current?.readyState === WebSocket.OPEN)
      current.send(JSON.stringify({ type: 'resize', cols: Math.max(20, Math.min(400, cols)), rows: Math.max(4, Math.min(200, rows)) }))
  }

  async function unlock(event: FormEvent) {
    event.preventDefault()
    if (pending) return
    setError('')
    setPending(true)
    try {
      const result = await terminalRequest('/login', { password })
      setCloudEnabled(!!result.freestyle)
      if (result.authenticated) setAvailability('ready')
    } catch (error) { setError(messageOf(error)) }
    finally { setPassword(''); setPending(false) }
  }

  function connect() {
    if (socket.current || !term.current) return
    setError('')
    setNotice('')
    if (selected && !server) { setError('Choose a configured server.'); return }
    term.current.reset()
    const url = new URL(terminalBase + (server ? '/ssh/' + server.id : '/socket'), window.location.href)
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const client = new WebSocket(url)
    client.binaryType = 'arraybuffer'
    socket.current = client
    setConnection('connecting')
    client.onopen = () => {
      if (socket.current !== client) return
      setConnection('open')
      fit.current?.fit()
      const terminal = term.current
      if (terminal) { sendSize(terminal.cols, terminal.rows); terminal.focus() }
    }
    client.onmessage = event => {
      const terminal = term.current
      if (!terminal || socket.current !== client) return
      if (event.data instanceof ArrayBuffer) terminal.write(new Uint8Array(event.data))
      else if (typeof event.data === 'string') {
        try {
          const response = JSON.parse(event.data)
          if (['exit', 'status'].includes(response?.type) && typeof response.message === 'string')
            terminal.writeln('\r\n' + response.message.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 200))
        } catch { /* Ignore invalid control messages. */ }
      }
    }
    client.onerror = () => {
      if (socket.current === client) setError('Could not connect. Check the private Weeny link and close any shell open in another tab.')
    }
    client.onclose = event => {
      if (socket.current !== client) return
      socket.current = null
      setConnection('closed')
      if (event.code === 4001) { setAvailability('locked'); return }
      if (event.code === 1006) void terminalRequest('/status').then(status => {
        if (status.enabled && !status.authenticated && !socket.current) setAvailability('locked')
      }).catch(() => {})
      if (event.reason) setNotice(event.reason.slice(0, 150))
    }
  }

  async function lock() {
    socket.current?.close()
    setError('')
    try {
      await terminalRequest('/logout', {})
      setAvailability('locked')
    } catch (error) { setError(messageOf(error)) }
  }

  function saveAddress(event: FormEvent) {
    event.preventDefault()
    setError('')
    try {
      const url = weenyOrigin(address)
      setAddress(url)
      setSavedAddress(url)
      setSaved(terminalUrlStorage, url)
    } catch (error) { setError(messageOf(error)) }
  }

  function openCopy() {
    setError('')
    try { setCopy(prepareWorkspaceCopy(useWorkspace.getState().files, [...keys, import.meta.env.VITE_ANTHROPIC_API_KEY ?? ''])) }
    catch (error) { setError(messageOf(error)) }
  }

  async function sendCopy() {
    if (!copy || pending) return
    setPending(true)
    setCopy(null)
    setError('')
    try {
      const result = await terminalRequest('/workspace', { files: copy.files })
      if (typeof result.directory === 'string' && /^\/workspace\/rev9-import-[a-z0-9-]+$/.test(result.directory))
        setNotice('Saved in ' + result.directory)
    } catch (error) { setError(messageOf(error)) }
    finally { setPending(false) }
  }

  return <section className="remote-terminal" aria-label="Weeny Linux terminal" hidden={!visible}>
    <header className="remote-terminal-toolbar">
      <IconButton title="Back to execution output" onClick={close}><X size={17} /></IconButton>
      <strong><TerminalIcon size={17} />{server ? server.alias : 'Linux terminal'}</strong>
      {availability === 'ready' && <div className="remote-terminal-controls" ref={shellControls}>
        {!server && <button type="button" className="cp-action" disabled={pending} onClick={openCopy}><FolderUp size={16} />Copy workspace</button>}
        {connection === 'closed'
          ? <button type="button" className="cp-action" onClick={connect}>Start shell</button>
          : <button type="button" className="cp-action" onClick={() => socket.current?.close()}>Disconnect</button>}
        <IconButton title="Lock terminal" onClick={() => void lock()}><Lock size={16} /></IconButton>
      </div>}
    </header>
    {availability === 'checking' && <p className="remote-terminal-status">Checking terminal availability…</p>}
    {availability === 'unavailable' && <div className="remote-terminal-empty">
      <h2>Open your Weeny workspace</h2>
      <p>The Linux terminal runs from your private Rev9 deployment on Weeny.</p>
      <form onSubmit={saveAddress} className="remote-terminal-form">
        <label className="form-label">Private deployment URL<input type="url" required value={address}
          onChange={event => setAddress(event.target.value)} placeholder="https://your-rev9.onweeny.com" /></label>
        <button type="submit" className="secondary-button">Save URL</button>
      </form>
      {savedAddress && <a className="secondary-button" href={savedAddress} target="_blank" rel="noopener noreferrer">
        Open on Weeny <ExternalLink size={15} />
      </a>}
    </div>}
    {availability === 'disabled' && <div className="remote-terminal-empty">
      <h2>Finish terminal setup</h2>
      <p>Set the HTTPS origin and passphrase file on the Weeny server, then restart the app.</p>
    </div>}
    {availability === 'locked' && <form className="remote-terminal-empty" onSubmit={unlock}>
      <h2>Unlock your shell</h2>
      <p>Use the terminal passphrase from your Weeny deployment.</p>
      <label className="form-label">Terminal passphrase<input type="password" value={password} required maxLength={500}
        autoComplete="off" onChange={event => setPassword(event.target.value)} /></label>
      <button type="submit" className="primary-button" disabled={pending}>Unlock terminal</button>
    </form>}
    {error && <p className="remote-terminal-status form-error" role="alert">{error}</p>}
    {availability === 'ready' && <>
      <div className="access-ssh">
        <select aria-label="Shell destination" value={selected} disabled={connection !== 'closed' || busy}
          onChange={event => {
            useAccess.setState({ ssh: undefined })
            select(event.target.value)
            term.current?.reset()
            setNotice('')
            setError('')
          }}>
          <option value="">Weeny · Linux shell</option>
          {servers.map(s => <option key={s.id} value={s.id}>{serverName(s)}</option>)}
        </select>
        {server ? <>
          <button type="button" className="cp-action" disabled={!attached && busy}
            onClick={() => useAccess.setState({ ssh: attached ? undefined : server })}>
            {attached ? 'Detach from agent' : 'Attach to agent'}
          </button>
          <details><summary>SSH access</summary>
            <p>Install this public key on the target account. Agent commands use separate noninteractive sessions and always require approval. Stop closes the connection. Remote processes may continue.</p>
            <code>{server.publicKey}</code>
          </details>
        </> : <details><summary>Add an SSH system</summary>
          <p>On the relay, run this from the Rev9 checkout using the target’s verified public SSH host key. Add the printed client public key to the remote user’s authorized_keys and refresh Studio.</p>
          <code>weeny exec rev9-studio-terminal -- node server/terminal/ssh.mjs /data/rev9-studio-terminal/ssh-servers my-server HOST USER 22 "ssh-ed25519 HOST_PUBLIC_KEY"</code>
        </details>}
        {cloudEnabled && <div className="access-buttons">
          <button type="button" className="cp-action" aria-pressed={!!freestyle} disabled={!freestyle && busy}
            onClick={() => useAccess.setState({ freestyle: freestyle ? undefined : crypto.randomUUID() })}>
            {freestyle ? 'Detach Freestyle' : 'Attach Freestyle to agent'}
          </button>
          <span>Offline VM · 1 min idle shutdown</span>
        </div>}
      </div>
      <div ref={host} className="remote-xterm" aria-label="Interactive Linux shell" />
      <p className="remote-terminal-status" role="status">{connection === 'open' ? 'Connected' : connection === 'connecting' ? 'Connecting…' : 'Disconnected'}
        {notice && ' · ' + notice}{connection === 'open' && ' · Shift+Esc for controls'}</p>
    </>}
    {copy && visible && <Modal title="Copy saved files to Weeny?" close={() => setCopy(null)}>
      <p className="modal-copy">{copy.files.length} files will be copied to a new directory in the terminal workspace.
        {copy.filtered > 0 && ' ' + copy.filtered + ' entries were filtered or redacted.'}</p>
      <div className="modal-actions">
        <button type="button" className="secondary-button" onClick={() => setCopy(null)}>Cancel</button>
        <button type="button" className="primary-button" onClick={() => void sendCopy()}>Copy files</button>
      </div>
    </Modal>}
  </section>
}
