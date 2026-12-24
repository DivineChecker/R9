import { UserButton } from '@clerk/react'
import { useState } from 'react'
import { RevMark } from '../components/common'
import { useAction, useApi, useSession } from './api'

export function Gate() {
  const { me, refresh } = useSession()
  const api = useApi()
  const { busy, act } = useAction()
  const [code, setCode] = useState('')
  return <div className="st-center">
    <div className="st-gate" data-testid="account-gate">
      <div className="st-row"><span className="st-brand"><RevMark /> Rev9 Studio</span><UserButton /></div>
      {me.status === 'suspended' ? <><h1>This account is suspended</h1><p>Contact the service owner if you think this is a mistake.</p></>
        : me.needs_owner ? <form onSubmit={event => { event.preventDefault(); void act('claim', async () => { await api.send('POST', '/claim-owner', { code }); await refresh() }) }}>
          <h1>Set up this studio</h1>
          <p>No owner exists yet. If this is your service, enter the setup code you received to take ownership with <b>{me.email}</b>.</p>
          <label className="form-label">Setup code<input data-testid="setup-code-input" value={code} autoComplete="off" onChange={event => setCode(event.target.value)} /></label>
          <button className="primary-button" data-testid="claim-owner-button" disabled={!code.trim() || !!busy}>Become the owner</button>
        </form> : <><h1>You're on the waiting list</h1><p>Rev9 Studio is open by invitation. Once the owner invites <b>{me.email || 'your email'}</b>, this page will let you in.</p>
          <button className="secondary-button" data-testid="gate-refresh-button" onClick={() => void refresh()}>Check again</button></>}
    </div>
  </div>
}
