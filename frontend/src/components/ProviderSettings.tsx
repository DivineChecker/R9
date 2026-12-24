import { ArrowDown, ArrowUp, Check, ChevronDown, CircleDollarSign, Eye, EyeOff, KeyRound, ListChecks, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import { type FormEvent, useState } from 'react'
import { agentRoles } from '../agent/team/types'
import { type Format, providers } from '../../server/providers.mjs'
import { apiBase, HAS_REV9_ROUTE } from '../providers/connection'
import { checkedProfile, displayName, enabled, newProfile, targetKey } from '../providers/directory'
import { connectionDraft, keyTransfer, updateDraft, type ConnectionDraft, type ConnectionEdits } from '../providers/draft'
import type { Connections } from '../providers/useConnections'
import type { Profile, Role, Target } from '../providers/types'
import { messageOf } from '../shared'
import { Pricing } from './Pricing'
import { IconButton, Modal } from './common'

type Props = { manager: Connections; close: () => void; manage: (id: string) => void }

function Routing({ manager }: { manager: Connections }) {
  const { profiles, roles, fallbacks, agentRoles: delegated } = manager.directory
  const [extra, setExtra] = useState('')
  const groups = profiles.map(p => ({ profile: p, models: enabled(p) }))
  const choices = (selected: Target | undefined, empty: string, excluded: Target[] = []) => <>
    <option value="">{empty}</option>
    {selected && !groups.some(g => g.profile.id === selected.id && g.models.some(m => m.id === selected.model)) &&
      <option value={targetKey(selected)} disabled>Unavailable · {selected.model}</option>}
    {groups.map(({ profile, models }) => models.length > 0 &&
      <optgroup key={profile.id} label={displayName(profile) + (profile.key ? '' : ' · key needed')}>
        {models.map(m => {
          const value = targetKey({ id: profile.id, model: m.id })
          return <option value={value} key={value} disabled={excluded.some(t => targetKey(t) === value)}>{displayName(profile)} / {m.id}</option>
        })}
      </optgroup>)}
  </>
  function changeRole(role: Role, value: string) {
    const next = { ...roles }
    if (value) next[role] = JSON.parse(value)
    else delete next[role]
    manager.route({ roles: next, fallbacks })
  }
  function move(i: number, direction: number) {
    const next = [...fallbacks]
    const [item] = next.splice(i, 1)
    if (direction) next.splice(i + direction, 0, item)
    manager.route({ roles, fallbacks: next })
  }
  return <div className="route-form">
    <h3>Model roles</h3>
    <p className="model-hint">Plan mode and optional pre-coding plans use the planner. Code uses the coder. Long chats use the summarizer. Ask uses the model in the composer.</p>
    {(['planner', 'coder', 'summarizer'] as const).map(role =>
      <label className="form-label" key={role}>{role.charAt(0).toUpperCase() + role.slice(1)}
        <select value={roles[role] ? targetKey(roles[role]) : ''} onChange={e => changeRole(role, e.target.value)}>
          {choices(roles[role], 'Use selected model' + (role === 'planner' ? ' · no separate planning call' : ''))}
        </select>
      </label>)}
    <h3>Autopilot subagent models</h3>
    <p className="model-hint">Choose a connection and model for each role.</p>
    {agentRoles.map(role => {
      const target = delegated?.[role]
      return <label className="form-label" key={role}>{role[0].toUpperCase() + role.slice(1)} subagent
        <select value={target ? targetKey(target) : ''} onChange={event => {
          const next = { ...delegated }
          if (event.target.value) next[role] = JSON.parse(event.target.value)
          else delete next[role]
          manager.route({ roles, fallbacks, agentRoles: next })
        }}>{choices(target, 'Use main coder model')}</select>
      </label>
    })}
    <h3>Fallback order</h3>
    <p className="model-hint">Optional for every role. Rate limits and server errors trigger a delay, then the next model. Authentication errors stop the task. Each connection needs consent before its first request with project data.</p>
    {fallbacks.map((target, i) => <div className="fallback-row" key={targetKey(target)}>
      <span>{i + 1}</span>
      <select aria-label={'Fallback ' + (i + 1)} value={targetKey(target)} onChange={e => {
        if (!e.target.value) return move(i, 0)
        manager.route({ roles, fallbacks: fallbacks.map((item, index) => index === i ? JSON.parse(e.target.value) : item) })
      }}>{choices(target, 'Remove fallback', fallbacks.filter((_, index) => index !== i))}</select>
      <IconButton title="Move up" disabled={!i} onClick={() => move(i, -1)}><ArrowUp size={15} /></IconButton>
      <IconButton title="Move down" disabled={i === fallbacks.length - 1} onClick={() => move(i, 1)}><ArrowDown size={15} /></IconButton>
      <IconButton title="Remove fallback" onClick={() => move(i, 0)}><X size={15} /></IconButton>
    </div>)}
    <div className="fallback-row">
      <select aria-label="New fallback" value={extra} onChange={e => setExtra(e.target.value)}>{choices(undefined, 'Select fallback model', fallbacks)}</select>
      <button type="button" className="secondary-button" disabled={!extra} onClick={() => {
        manager.route({ roles, fallbacks: [...fallbacks, JSON.parse(extra)] })
        setExtra('')
      }}>Add fallback</button>
    </div>
  </div>
}

export function ProviderSettings({ manager, close, manage }: Props) {
  const { profiles } = manager.directory
  const [draft, setDraft] = useState<ConnectionDraft | null>(null)
  const config = draft?.profile
  const transfer = draft && keyTransfer(draft, profiles)
  const [confirmed, setConfirmed] = useState('')
  const [pricing, setPricing] = useState('')
  const pricingProfile = profiles.find(profile => profile.id === pricing)
  const [routing, setRouting] = useState(false)
  const [error, setError] = useState('')
  const [visible, setVisible] = useState(false)
  const [remove, setRemove] = useState('')
  function edit(profile: Profile | null) {
    setDraft(profile && connectionDraft(profile))
    setConfirmed('')
    setError('')
    setVisible(false)
    setRemove('')
  }
  function change(edits: ConnectionEdits) {
    if (!draft) return
    setDraft(updateDraft(draft, edits))
    setError('')
    if ('provider' in edits || 'endpoint' in edits || 'key' in edits) setConfirmed('')
  }
  function submit(event: FormEvent) {
    event.preventDefault()
    if (!config) return
    try {
      const profile = checkedProfile(config, profiles)
      if (transfer && confirmed !== profile.endpoint) throw new Error('Confirm the new destination before sending this API key.')
      manager.upsert(profile)
      edit(null)
    } catch (e) { setError(messageOf(e)) }
  }
  const existing = profiles.find(p => p.id === config?.id)
  const relay = config && HAS_REV9_ROUTE && providers[config.provider]?.base === config.endpoint
  return <Modal title={config ? existing ? 'Edit connection' : 'Add connection' : pricingProfile ? 'Model pricing' : 'Connections'} close={close}>
    {pricingProfile ? <Pricing key={pricingProfile.id} profile={pricingProfile}
      change={prefs => manager.change(pricingProfile.id, prefs)} back={() => setPricing('')} /> : !config ? <div className="connections">
      <div className="model-tabs">
        <button type="button" aria-pressed={!routing} onClick={() => setRouting(false)}>Providers <span>{profiles.length}</span></button>
        <button type="button" aria-pressed={routing} onClick={() => setRouting(true)}>Routing</button>
      </div>
      {routing ? <Routing manager={manager} /> : <>
        <p className="model-hint">Keys stay in memory unless you choose to keep one in this browser tab. Catalog refresh sends no project content.</p>
        {profiles.map(profile => {
          const status = manager.status[profile.id]
          return <div key={profile.id} className="connection-card">
            <div className="connection-row">
              <div className="connection-name"><strong>{displayName(profile)}</strong>
                <small>{apiBase(profile)}</small>
                <small>{!profile.key ? 'Key needed' : profile.remember ? 'Key in session' : 'Key in memory'} · {enabled(profile).length} enabled
                  {manager.active.id === profile.id && ' · Selected'}</small>
              </div>
              <IconButton title={'Edit ' + profile.label} onClick={() => edit(profile)}><Pencil size={16} /></IconButton>
              {profiles.length > 1 && <IconButton title={'Remove ' + profile.label} onClick={() => setRemove(profile.id)}><Trash2 size={16} /></IconButton>}
            </div>
            {status?.error && <p className="form-error" role="alert">{status.error}</p>}
            <div className="connection-row">
              {remove === profile.id ? <>
                <span>Remove this connection and its routes?</span>
                <button type="button" className="cp-action" onClick={() => setRemove('')}>Cancel</button>
                <button type="button" className="cp-action" onClick={() => { manager.remove(profile.id); setRemove('') }}>Remove</button>
              </> : <>
                <button type="button" className="cp-action" onClick={() => manage(profile.id)}><ListChecks size={15} />Models</button>
                <button type="button" className="cp-action" onClick={() => setPricing(profile.id)}><CircleDollarSign size={15} />Pricing</button>
                {profile.key ? <>
                  <button type="button" className="cp-action" disabled={status?.loading} onClick={() => void manager.refresh(profile)}>
                    <RefreshCw size={14} className={status?.loading ? 'rotate' : ''} />Refresh</button>
                  <button type="button" className="cp-action" onClick={() => manager.upsert({ ...profile, key: '', remember: false })}>Disconnect</button>
                </> : <button className="cp-action" type="button" onClick={() => edit(profile)}><KeyRound size={14} />Enter key</button>}
              </>}
            </div>
          </div>
        })}
      </>}
      <div className="modal-actions">
        {!routing && <button type="button" className="secondary-button" onClick={() => edit(newProfile('openrouter'))}><Plus size={15} />Add connection</button>}
        <button type="button" className="primary-button" onClick={close}><Check size={15} />Done</button>
      </div>
    </div> : <form className="provider-form" onSubmit={submit}>
      <label className="form-label">Provider
        <span className="provider-select"><select value={config.provider} onChange={event => change({ provider: event.target.value })}>
          {Object.entries(providers).map(([id, provider]) => <option key={id} value={id}>{provider.name}</option>)}
          <option value="custom">Custom endpoint</option>
        </select><ChevronDown size={16} /></span>
      </label>
      <label className="form-label">Connection name<input value={config.label} maxLength={80} required onChange={e => change({ label: e.target.value })} /></label>
      <label className="form-label">API base URL<input type="url" required value={config.endpoint} placeholder="https://example.com/v1" onChange={e => change({ endpoint: e.target.value })} /></label>
      <label className="form-label">API key
        <span className="key-field"><input autoComplete="off" type={visible ? 'text' : 'password'} value={config.key} required
          placeholder="Paste your API key" spellCheck={false} onChange={event => change({ key: event.target.value })} />
          <IconButton title={visible ? 'Hide API key' : 'Show API key'} onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={17} /> : <Eye size={17} />}</IconButton>
        </span>
      </label>
      <label className="check-label"><input type="checkbox" checked={config.remember} onChange={e => change({ remember: e.target.checked })} />Keep key for this browser tab</label>
      <div className="settings-grid">
        <label className="form-label">API format
          <span className="provider-select"><select value={config.format} onChange={event => change({ format: event.target.value as Format })}>
            <option value="auto">Auto · by model</option>
            <option value="openai">OpenAI Chat</option>
            <option value="anthropic">Anthropic Messages</option>
          </select><ChevronDown size={15} /></span>
        </label>
        <label className="form-label">Execution retries<input type="number" min={0} max={3} required value={config.retries}
          onChange={event => change({ retries: Number(event.target.value) })} /></label>
      </div>
      {relay && <label className="check-label"><input type="checkbox" checked={config.useRelay} onChange={e => change({ useRelay: e.target.checked })} />Use workspace relay</label>}
      <p className="model-hint">Saving fetches models {relay && config.useRelay ? 'via the relay' : 'directly from the base URL'}. Changing the destination resets the catalog and routing for this connection.</p>
      {transfer && <label className="check-label cp-warning">
        <input type="checkbox" required checked={confirmed === transfer} onChange={event => setConfirmed(event.target.checked ? transfer : '')} />
        <span style={{ overflowWrap: 'anywhere' }}>I trust <bdi>{transfer}</bdi> and want to send this API key there.</span>
      </label>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-actions">
        <button type="button" className="secondary-button" onClick={() => edit(null)}>Cancel</button>
        <button type="submit" className="primary-button">Save &amp; load models</button>
      </div>
    </form>}
  </Modal>
}
