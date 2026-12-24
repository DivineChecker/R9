import { useEffect, useRef, useState } from 'react'
import { messageOf } from '../shared'

export function useGitHubOperation() {
  const active = useRef<AbortController | null>(null)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => () => active.current?.abort(), [])

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setRunning(true)
    setError('')
    try { await action(controller.signal) }
    catch (error) { if (!controller.signal.aborted) setError(messageOf(error)) }
    finally {
      active.current = null
      if (!controller.signal.aborted) setRunning(false)
    }
  }

  return { running, error, run, clearError: () => setError('') }
}

export function GitHubTokenField({ value, onChange, disabled, purpose }: {
  value: string; onChange: (value: string) => void; disabled: boolean; purpose: 'import' | 'push'
}) {
  return <>
    <label className="form-label">GitHub fine-grained token
      <input type="password" autoComplete="off" spellCheck={false} required maxLength={520}
        value={value} onChange={event => onChange(event.target.value)} disabled={disabled} />
    </label>
    <p className="modal-copy">
      Select only this repository when creating the token. {purpose === 'import' ? 'Use Contents read access.' :
        'Use Contents read and write. Add Pull requests read and write only if you want to open a PR here.'}
      {' '}Rev9 clears the token when you close this dialog.
    </p>
    <a className="github-docs" href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">Create a fine-grained token on GitHub</a>
  </>
}

export function SkippedGitHubFiles({ entries, title }: { entries: { path: string; reason: string }[]; title: string }) {
  const [page, setPage] = useState(0)
  if (!entries.length) return null
  const size = 50
  const start = page * size
  return <details className="github-skipped">
    <summary>{title} · {entries.length}</summary>
    <ul>
      {entries.slice(start, start + size).map(({ path, reason }, index) =>
        <li key={start + index}><bdi>{path}</bdi><span>{reason}</span></li>)}
    </ul>
    {entries.length > size && <div className="github-skipped-controls">
      <button type="button" className="secondary-button" disabled={!page} onClick={() => setPage(page - 1)}>Previous</button>
      <span>{page + 1} of {Math.ceil(entries.length / size)}</span>
      <button type="button" className="secondary-button" disabled={start + size >= entries.length} onClick={() => setPage(page + 1)}>Next</button>
    </div>}
  </details>
}
