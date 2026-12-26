import { useState } from 'react'
import { emptyWebSettings, type WebSettings } from '../agent/web'
import { searchCapable, searchProfile, searchTarget } from '../agent/modelSearch'
import { displayName, enabled, targetKey } from '../providers/directory'
import type { Profile } from '../providers/types'
import { Modal } from './common'

export function WebAccessSettings({ settings, profiles, save, close }: {
  settings: WebSettings; profiles: Profile[]; save: (value: WebSettings) => void; close: () => void
}) {
  const [draft, setDraft] = useState(settings)
  const groups = profiles.filter(p => p.key && searchCapable(p)).map(profile =>
    ({ profile, models: enabled(profile) })).filter(group => group.models.length)
  const selected = draft.target && searchProfile(profiles, draft.target)
  const vps = !!document.querySelector('meta[name="rev9-vps"]')
  return <Modal title="Web access" close={close}>
    <form onSubmit={event => {
      event.preventDefault()
      if (draft.target && !selected) return
      save({ ...draft, searchKey: draft.searchKey.trim(), relayToken: draft.relayToken.trim() })
      close()
    }}>
      <label className="form-label">Search provider
        <select value={draft.target ? selected ? targetKey(draft.target) : 'missing' : ''} onChange={event => {
          const value = event.target.value
          const choice = value && JSON.parse(value)
          const profile = choice && groups.find(group => group.profile.id === choice.id)?.profile
          setDraft({ ...draft, target: profile ? searchTarget(profile, choice.model) : undefined, autoSearch: false })
        }}>
          <option value="">Tavily</option>
          {draft.target && !selected && <option value="missing" disabled>Unavailable · {draft.target.model}</option>}
          {groups.map(({ profile, models }) => <optgroup key={profile.id} label={displayName(profile)}>
            {models.map(model => <option key={model.id} value={targetKey({ id: profile.id, model: model.id })}>
              {displayName(profile)} · {model.id}
            </option>)}
          </optgroup>)}
        </select>
      </label>
      {draft.target ? <>
        {!selected && <p className="modal-copy" role="alert">Reconnect this model in Connections or select another search provider.</p>}
        <p className="modal-copy">Search uses the connection key {draft.target.relay ? 'through the workspace relay' : 'directly'} at {draft.target.base}. The model must support web_search on the Responses API.</p>
        <p className="model-hint">Provider search and model fees are separate from the task estimate and spend limit. Only results with source citations are used.</p>
      </> : <>
        <label className="form-label">Tavily API key
          <input type="password" autoComplete="off" spellCheck={false} maxLength={255}
            placeholder="tvly-…" value={draft.searchKey} onChange={event => setDraft({ ...draft, searchKey: event.target.value })} />
        </label>
        <p className="model-hint">You can also connect an OpenAI, Grok or compatible custom model with built-in web search in Connections, then select it here.</p>
      </>}
      <label className="form-label">Self-hosted relay access token
        <input type="password" autoComplete="off" spellCheck={false} maxLength={256}
          placeholder={vps ? 'Only if configured on your VPS' : 'Optional on the hosted Studio'} value={draft.relayToken} onChange={event => setDraft({ ...draft, relayToken: event.target.value })} />
      </label>
      <label className="check-label"><input type="checkbox" checked={draft.autoSearch}
        onChange={event => setDraft({ ...draft, autoSearch: event.target.checked })} />Allow web searches without asking first</label>
      <p className="modal-copy">Searches use public keywords from your request. Page reads ask before contacting each new site. Keys entered here clear on reload.</p>
      <div className="modal-actions">
        <button className="secondary-button" type="button" onClick={() => setDraft(emptyWebSettings)}>Clear settings</button>
        <button className="secondary-button" type="button" onClick={close}>Cancel</button>
        <button className="primary-button" type="submit" disabled={!!draft.target && !selected}>Save web settings</button>
      </div>
    </form>
  </Modal>
}
