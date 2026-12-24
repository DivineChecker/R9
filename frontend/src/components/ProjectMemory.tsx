import { useState } from 'react'
import { useWorkspace } from '../store/state'
import { flushWorkspace } from '../store/workspaceStorage'
import { redact } from '../workspace/exports'
import { Modal } from './common'

export function ProjectMemory({ close, keys }: { close: () => void; keys: string[] }) {
  const [notes, change] = useState(useWorkspace.getState().projectNotes ?? '')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  async function save() {
    if (redact(notes, keys) !== notes) { setError('Remove credentials before saving project memory.'); return }
    setSaving(true)
    useWorkspace.setState({ projectNotes: notes.trim() })
    if (await flushWorkspace()) close()
    else setError('Only available in this tab. Check browser storage.')
    setSaving(false)
  }
  return <Modal title="Project memory" close={close}>
    <div className="github-flow">
      <p className="modal-copy">These notes apply to every chat in this project. Approved models can read them. Keep credentials and personal details out.</p>
      <label className="form-label">Architecture, decisions and recurring bugs
        <textarea className="github-textarea" rows={10} maxLength={6000} value={notes} onChange={e => change(e.target.value)} />
      </label>
      <small>{notes.length.toLocaleString()} / 6,000 characters</small>
      {error && <p role="alert" className="cp-warning">{error}</p>}
      <div className="modal-actions">
        <button type="button" className="secondary-button" onClick={() => change('')}>Clear</button>
        <button type="button" className="primary-button" disabled={saving} onClick={() => void save()}>Save memory</button>
      </div>
    </div>
  </Modal>
}
