import { AlertTriangle, Database } from 'lucide-react'
import { useEffect } from 'react'
import { retryCheckpoints, useCheckpoints } from '../store/checkpoints'
import { flushWorkspace, openWorkspace, refreshStorageEstimate, openTemporaryWorkspace, useWorkspaceStorage } from '../store/workspaceStorage'
import { useWorkspace } from '../store/state'
import { Modal } from './common'
import { useDownloads } from './Downloads'

function size(bytes: number | null) {
  if (bytes === null) return 'Unavailable'
  if (bytes < 1024) return bytes.toLocaleString() + ' B'
  const unit = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), 3)
  return (bytes / (1024 ** unit)).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' ' + ['B', 'KiB', 'MiB', 'GiB'][unit]
}

export function WorkspaceBoot({ children }: { children: React.ReactNode }) {
  const { ready, phase, error } = useWorkspaceStorage()
  useEffect(() => { void openWorkspace() }, [])
  if (ready) return children
  return <div className="home-shell storage-start">
    <main className="storage-start-card">
      <Database size={25} />
      <h1>{phase === 'error' ? 'Workspace storage needs attention' : 'Opening your workspace'}</h1>
      {phase === 'error' ? <>
        <p role="alert">{error}</p>
        <div className="modal-actions">
          <button className="secondary-button" type="button" onClick={openTemporaryWorkspace}>Work temporarily</button>
          <button className="primary-button" type="button" onClick={() => void openWorkspace()}>Retry</button>
        </div>
        <p className="model-hint">Temporary changes stay in this tab. Download anything you want to keep before reloading.</p>
      </> : <p role="status">Checking your saved files and chats.</p>}
    </main>
  </div>
}

export function StorageDetails({ close }: { close: () => void }) {
  useEffect(() => { void refreshStorageEstimate(true) }, [])
  const { savedBytes, usage, quota, error, temporary, phase, migration, conflict } = useWorkspaceStorage()
  const checkpointsUnavailable = useCheckpoints(state => state.unavailable)
  const download = useDownloads()
  const percent = usage !== null && quota && quota > 0 ? Math.min(100, usage / quota * 100) : null
  return <Modal title="Workspace storage" close={close}>
      <div className="storage-details">
        <dl>
          <div><dt>Status</dt><dd>{temporary ? 'Temporary workspace' : phase === 'saved' ? 'Saved to IndexedDB' : phase === 'saving' ? 'Saving…' : 'Save failed'}</dd></div>
          <div><dt>Last saved workspace</dt><dd>{size(savedBytes)}</dd></div>
          <div><dt>Site storage estimate</dt><dd>{usage === null || quota === null ? 'Unavailable' : size(usage) + ' of ' + size(quota)}</dd></div>
        </dl>
        {percent !== null && <meter min={0} max={100} value={percent} aria-label="Estimated site storage used" />}
        {migration !== 'none' && <p className="model-hint">{migration === 'verified'
          ? 'The previous workspace was copied and verified.'
          : 'IndexedDB was verified. A legacy copy remains because it changed or could not be removed.'}</p>}
        {error && <p className="cp-warning" role="alert">{error}</p>}
        {checkpointsUnavailable && <p className="cp-warning">Checkpoint storage is unavailable.</p>}
      </div>
      <div className="modal-actions storage-detail-actions">
        <button type="button" className="secondary-button" onClick={() => download.zip()}>Download files</button>
        {useWorkspace.getState().chat.length > 0 && <button type="button" className="secondary-button" onClick={() => download.chat(useWorkspace.getState().chat)}>Download chat</button>}
        {phase === 'error' && !temporary && !conflict &&
          <button type="button" className="primary-button" onClick={() => void flushWorkspace(true)}>Retry save</button>}
        {checkpointsUnavailable &&
          <button type="button" className="secondary-button" onClick={() => void retryCheckpoints()}>Retry checkpoints</button>}
      </div>
    </Modal>
}

export function StorageWarning() {
  const download = useDownloads()
  const unavailable = useCheckpoints(state => state.unavailable)
  const { phase, temporary, error, conflict } = useWorkspaceStorage()
  if (!unavailable && phase !== 'error') return null
  return <div className="cp-warning cp-storage storage-warning" role="status">
    <AlertTriangle size={16} /><span>{phase === 'error' ? (temporary ? 'Working temporarily. Export files before leaving.' : error) :
      'Checkpoint storage is unavailable. New checkpoints may only be recoverable in this tab.'}</span>
    {phase === 'error' && <button type="button" onClick={() => download.zip()}>Download ZIP</button>}
    {phase === 'error' && !temporary && !conflict &&
      <button type="button" onClick={() => void flushWorkspace(true)}>Retry save</button>}
    {unavailable && <button type="button" onClick={() => void retryCheckpoints()}>Retry checkpoints</button>}
  </div>
}
