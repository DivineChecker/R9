import { X } from 'lucide-react'
import { useState } from 'react'
import { IconButton } from '../components/common'
import { useAction, useApi, useSession } from './api'
import { ConnectionList } from './Connections'
import { SearchSettings } from './SearchSettings'
import { Shell, useProjectList } from './Shell'

function MemoryEditor() {
  const { me, refresh, notify } = useSession()
  const api = useApi()
  const { busy, act } = useAction()
  const [enabled, setEnabled] = useState(me.memory.enabled)
  const [items, setItems] = useState(me.memory.items.map(i => i.text))
  return <form onSubmit={event => { event.preventDefault(); void act('memory', async () => { await api.send('PUT', '/memory', { enabled, items }); await refresh(); notify('Memory saved') }) }}>
    <label className="check-label"><input type="checkbox" data-testid="memory-enabled-checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} />Remember my preferences across projects</label>
    {enabled && items.map((item, i) => <div className="st-row st-memory" key={i}><input aria-label={'Preference ' + (i + 1)} data-testid={'memory-item-' + i} value={item} maxLength={300} onChange={event => setItems(items.map((v, n) => n === i ? event.target.value : v))} />
      <IconButton title="Forget this" onClick={() => setItems(items.filter((_, n) => n !== i))}><X size={16} /></IconButton></div>)}
    {enabled && !items.length && <p className="st-empty">Nothing remembered yet. The agent saves lasting preferences here, and you can add your own.</p>}
    <div className="st-actions">{enabled && items.length < 50 && <button type="button" className="secondary-button" data-testid="memory-add-button" onClick={() => setItems([...items, ''])}>Add a preference</button>}
      <button className="primary-button" data-testid="memory-save-button" disabled={!!busy}>Save memory</button></div>
  </form>
}

export function Settings() {
  const { me } = useSession()
  const projects = useProjectList()
  return <Shell projects={projects}><div className="st-page">
    <h1>Settings</h1>
    <section><h2>AI connections</h2><ConnectionList /></section>
    <section><h2>Web search</h2><SearchSettings /></section>
    <section><h2>Memory</h2><MemoryEditor /></section>
    <section><h2>This month</h2><dl className="st-stats">
      <div><dt>Running time</dt><dd data-testid="usage-minutes">{me.usage.minutes} min{me.role !== 'admin' && ` of ${me.limits.monthly_minutes}`}</dd></div>
      <div><dt>AI tokens</dt><dd data-testid="usage-tokens">{me.usage.tokens.toLocaleString()}</dd></div>
      <div><dt>Projects</dt><dd>{projects?.length ?? 0}{me.role !== 'admin' && ` of ${me.limits.max_projects}`}</dd></div>
    </dl></section>
  </div></Shell>
}
