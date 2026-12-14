import { useState } from 'react'
import { emptyWebSettings, type WebSettings } from '../agent/web'
import { Modal } from './common'

export function WebAccessSettings({ settings, save, close }: {
  settings: WebSettings; save: (value: WebSettings) => void; close: () => void
}) {
  const [draft, setDraft] = useState(settings)
  return <Modal title="Web access" close={close}>
    <form onSubmit={event => {
      event.preventDefault()
      save({ ...draft, searchKey: draft.searchKey.trim(), relayToken: draft.relayToken.trim() })
      close()
    }}>
      <p className="modal-copy">The agent searches through Tavily and reads public pages through the server. Keys stay in memory until reload.</p>
      <label className="form-label">Tavily API key
        <input type="password" autoComplete="off" spellCheck={false} maxLength={255}
          placeholder="tvly-…" value={draft.searchKey} onChange={event => setDraft({ ...draft, searchKey: event.target.value })} />
      </label>
      <label className="form-label">Self-hosted relay access token
        <input type="password" autoComplete="off" spellCheck={false} maxLength={256}
          placeholder="Optional on the hosted Studio" value={draft.relayToken} onChange={event => setDraft({ ...draft, relayToken: event.target.value })} />
      </label>
      <label className="check-label"><input type="checkbox" checked={draft.autoSearch}
        onChange={event => setDraft({ ...draft, autoSearch: event.target.checked })} />Allow web searches without asking first</label>
      <p className="modal-copy">Page reads still ask before contacting a new site. The agent can use public keywords and URLs from your current request.</p>
      <div className="modal-actions">
        <button className="secondary-button" type="button" onClick={() => setDraft(emptyWebSettings)}>Clear settings</button>
        <button className="secondary-button" type="button" onClick={close}>Cancel</button>
        <button className="primary-button" type="submit">Save web settings</button>
      </div>
    </form>
  </Modal>
}
