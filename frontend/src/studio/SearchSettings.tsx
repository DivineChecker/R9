import { useState } from 'react'
import { useAction, useApi, useSession } from './api'

export function SearchSettings() {
  const { me, refresh, notify } = useSession()
  const api = useApi()
  const { busy, act } = useAction()
  const [key, setKey] = useState('')
  const own = me.search === 'Tavily'
  return <>
    <p className="st-hint" data-testid="search-status">{own ? 'The agent searches with your Tavily key.' : me.search ? `The agent searches through your ${me.search} connection, billed with your other AI use. Add a Tavily key to use that instead.`
      : 'The agent can read pages it knows the address of. To let it search, connect Anthropic or OpenAI, or add a key from tavily.com.'}</p>
    {own ? <button className="secondary-button" data-testid="remove-search-key-button" disabled={!!busy} onClick={() => void act('search', async () => { await api.send('DELETE', '/search-key'); await refresh() })}>Remove Tavily key</button>
      : <form className="st-row st-invite" onSubmit={event => { event.preventDefault(); void act('search', async () => { await api.send('PUT', '/search-key', { key }); setKey(''); await refresh(); notify('Search key saved') }) }}>
        <input type="password" autoComplete="off" aria-label="Tavily API key" placeholder="Tavily API key" data-testid="search-key-input" value={key} onChange={event => setKey(event.target.value)} />
        <button className="secondary-button" data-testid="save-search-key-button" disabled={!!busy || key.trim().length < 8}>Save key</button></form>}
  </>
}
