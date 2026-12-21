import { useEffect, useState } from 'react'
import { type Profile } from '../providers/types'
import { messagesFormat, viaRelay } from '../providers/connection'
import { useWorkspace } from '../store/state'
import { messageOf } from '../shared'
import { binary } from '../workspace/content'
import { prepareWorkspaceCopy } from '../terminal/workspace'
import { builds, jobRequest, type Job } from '../terminal/jobs'
import { estimateCost, priceFor, usd } from '../usage/pricing'
import { redactKnownCredentials } from '../workspace/exports'
import { Modal } from './common'

export function Jobs({ close, keys, profile }: { close: () => void; keys: string[]; profile: Profile }) {
  const files = useWorkspace(state => state.files)
  const [chosen, select] = useState<string[]>([])
  const [kind, pick] = useState<Job['kind']>('build')
  const [goal, setGoal] = useState('')
  const [jobs, setJobs] = useState<Job[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const agent = kind === 'agent'
  const active = jobs.some(item => item.status === 'running')
  const paths = Object.keys(files).filter(path => !agent || !binary(files[path]))
  const selected = paths.filter(path => chosen.includes(path))
  const load = async () => setJobs((await jobRequest('/jobs')).jobs)
  useEffect(() => {
    void jobRequest('/session').then(load).catch(e => setError(messageOf(e)))
  }, [])
  useEffect(() => {
    if (!active) return
    const id = setInterval(() => void load().catch(e => setError(messageOf(e))), 3000)
    return () => clearInterval(id)
  }, [active])
  async function submit(id?: string) {
    setBusy(true)
    setError('')
    try {
      if (id) await jobRequest('/jobs/cancel', { id })
      else {
        const copy = prepareWorkspaceCopy(Object.fromEntries(selected.map(path => [path, files[path]])), keys)
        if (copy.filtered) throw Error('Deselect credentials or excluded files and retry.')
        if (agent && (!viaRelay(profile) || !profile.key || !profile.model)) throw Error('Select a connected built-in provider with the hosted relay enabled.')
        if (agent && redactKnownCredentials(goal, keys) !== goal) throw Error('Remove credentials from your request.')
        await jobRequest('/jobs/start', { kind, files: copy.files, ...(agent && {
          provider: profile.provider, model: profile.model, anthropic: messagesFormat(profile), goal, key: profile.key,
        }) })
      }
      await load()
    } catch (e) { setError(messageOf(e)) }
    finally { setBusy(false) }
  }
  return <Modal title="Background jobs" close={close}>
    <div className="github-flow">
      <p className="modal-copy">Jobs keep running when you close this tab. Results stay private to your Weeny account for one hour or until the server restarts.</p>
      <label className="form-label">Task<select value={kind} onChange={event => pick(event.target.value as Job['kind'])}>
        {Object.entries(builds).map(([id, name]) => <option value={id} key={id}>{name}</option>)}
        <option value="agent">Ask model for a review or patch</option>
      </select></label>
      {agent ? <><label className="form-label">Request<textarea className="github-textarea" maxLength={18000} value={goal} onChange={e => setGoal(e.target.value)} /></label>
        <p className="modal-copy">Send selected files and this prompt via the server to {profile.provider} · {profile.model}. One billed request, up to 4,096 output tokens. Proposals are read-only.</p></> :
        <p className="modal-copy">Run the selected files in a temporary offline Docker container with Node, Python, TypeScript and Vite. Project dependencies must already be in the image.</p>}
      <details><summary>Saved files · {selected.length} selected</summary>
        <button type="button" className="cp-action" onClick={() => select(selected.length === paths.length ? [] : paths)}>Toggle all</button>
        <div className="job-files">{paths.map(path => <label className="check-label" key={path}>
          <input type="checkbox" checked={chosen.includes(path)} onChange={e => select(e.target.checked ? [...chosen, path] : chosen.filter(p => p !== path))} />{path}</label>)}</div>
      </details>
      <button className="primary-button" disabled={busy || active || !selected.length || (agent && !goal.trim())} onClick={() => void submit()}>{agent ? 'Approve and send to model' : 'Start isolated job'}</button>
      {error && <p className="cp-warning" role="alert">{error}</p>}
      {jobs.map(job => {
        const price = job.provider === profile.provider && job.model ? priceFor(profile, job.model)?.price : undefined
        return <section className="job-result" key={job.id}>
          <strong>{job.kind === 'agent' ? job.model : builds[job.kind]} · {job.status}</strong>
          <small>{new Date(job.started).toLocaleString()}</small>
          {job.input !== undefined && job.outputTokens !== undefined && <small>{job.input + job.outputTokens} tokens · {price ? usd(estimateCost(price, job.input, job.outputTokens)) : 'Cost unavailable'}</small>}
          {job.output && <pre className="approval-detail">{redactKnownCredentials(job.output, keys)}</pre>}
          <button className="cp-action" disabled={busy} onClick={() => void submit(job.id)}>{job.status === 'running' ? 'Cancel' : 'Clear result'}</button>
        </section>
      })}
    </div>
  </Modal>
}
