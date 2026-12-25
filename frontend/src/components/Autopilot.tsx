import { Bot, Pause, Play, Settings2, Square } from 'lucide-react'
import { agentLabel, agentLimit, type AgentStatus } from '../agent/team/types'
import { useState } from 'react'
import { limitFields, type Limits } from '../agent/budget'
import { type AutoRun, type RunConfig } from '../store/autopilot'
import { usd } from '../usage/pricing'
import { Modal } from './common'
import type { BuildPolicy } from '../agent/types'
import { account } from '../store/storage'

export function RunSettings({ config, save, close, autopilot, builds }: {
  config: RunConfig; builds?: { code: BuildPolicy; autopilot: BuildPolicy }; save: (config: RunConfig, policy?: BuildPolicy) => void; close: () => void; autopilot: boolean
}) {
  const [draft, setDraft] = useState(config)
  const [policy, setPolicy] = useState(builds?.code === builds?.autopilot ? builds?.code : undefined)
  return <Modal title={autopilot ? 'Autopilot settings' : 'Run limits'} close={close}>
    <form onSubmit={event => { event.preventDefault(); save(draft, policy); close() }}>
      <div className="autopilot-limits">
        {(Object.keys(limitFields) as (keyof Limits)[]).map(key => {
          const { title, min, max } = limitFields[key]
          return <label className="form-label" key={key}>{key === 'rounds' && draft.autoContinue !== false ? 'Rounds per checkpoint' : title}
            <input required type="number" step={1} min={min} max={max} value={Number.isNaN(draft.limits[key]) ? '' : draft.limits[key]}
              onChange={event => setDraft({ ...draft, limits: { ...draft.limits, [key]: event.target.valueAsNumber } })} />
          </label>
        })}
      </div>
      <label className="check-label"><input type="checkbox" checked={draft.autoContinue !== false}
        onChange={event => setDraft({ ...draft, autoContinue: event.target.checked })} />Continue automatically after each checkpoint</label>
      <p className="modal-copy">Code and Autopilot condense older steps as needed and keep working across checkpoints. Turn this off to pause at the round limit. Ask and Plan always use the round limit.</p>
      <label className="form-label">Estimated spending limit (USD)
        <input type="number" min={0} max={1_000_000} step="any" placeholder="No limit" value={draft.spendLimit ?? ''}
          onChange={event => setDraft({ ...draft, spendLimit: event.target.value === '' ? undefined : event.target.valueAsNumber })} />
      </label>
      <p className="modal-copy">Code and Autopilot count tokens and estimated costs across retries and resumes. With a spending limit, they pause before requests that would exceed it or lack a price. Actual billing may differ. Activity resets the idle timer.</p>
      {builds && <>
        <label className="form-label">Builds and tests in this project
          <select value={policy ?? ''} onChange={event => setPolicy(event.target.value as BuildPolicy)}>
            {builds.code !== builds.autopilot && <option value="" disabled>Automatic in Autopilot only · {builds.autopilot === 'logs' ? 'share redacted logs' : 'keep logs private'}</option>}
            <option value="ask">Ask before a new build or test</option>
            <option value="status">Run automatically · keep logs private</option>
            <option value="logs">Run automatically · share redacted logs</option>
          </select>
        </label>
        <p className="modal-copy">Your selection applies to Code and Autopilot on the next task or resume. Automatic builds upload selected files and run project code on your server{account === 'owner' ? ', including package downloads and Android builds' : ' in offline containers'}. Use only for trusted projects. Redacted logs may still contain sensitive data.</p>
      </>}
      {autopilot && <>
        <label className="form-label">Concurrent subagents
          <select value={agentLimit(draft.maxAgents)} onChange={event => setDraft({ ...draft, maxAgents: Number(event.target.value) })}>
            <option value={0}>Off · main agent only</option>
            {[1, 2, 3].map(count => <option key={count} value={count}>{count}</option>)}
          </select>
        </label>
        <label className="check-label"><input type="checkbox" checked={draft.allowDelete}
          onChange={event => setDraft({ ...draft, allowDelete: event.target.checked })} />Allow workspace file deletion during Autopilot</label>
        <p className="modal-copy">Each new model connection asks for sharing consent. Unsaved editor conflicts still need review.</p>
      </>}
      <div className="modal-actions">
        <button type="button" className="secondary-button" onClick={close}>Cancel</button>
        <button type="submit" className="primary-button">Save settings</button>
      </div>
    </form>
  </Modal>
}

const teamStatus: Record<AgentStatus['status'], string> = {
  queued: 'Queued', running: 'Running', completed: 'Report ready', failed: 'Failed', stopped: 'Stopped',
  conflict: 'Conflict', merged: 'Merged', discarded: 'Discarded',
}

export function RunPanel({ run, busy, pause, stop, resume, settings, storageLost, stage }: {
  run: AutoRun | null; busy: boolean; pause: () => void; stop: () => void; resume: () => void; settings: () => void; storageLost: boolean; stage: string
}) {
  const configAllowed = !busy
  const canPause = busy && run?.status === 'running'
  const canResume = !busy && run?.status === 'paused'
  const status = run && ({ running: 'Running', paused: 'Paused', verified: 'Verified', unverified: 'Unverified',
    stopped: 'Stopped', failed: 'Failed', limited: 'Limit reached' })[run.status]
  return <section className="autopilot-panel" aria-label="Autopilot run">
    <div className="autopilot-heading">
      <strong><Bot size={17} />Autopilot</strong>
      {status && <span role="status">{status}</span>}
      <div className="autopilot-buttons">
        {canPause && <button className="cp-action" type="button" onClick={pause}><Pause size={15} />Pause</button>}
        {canResume && <button className="cp-action" type="button" onClick={resume}><Play size={15} />Resume</button>}
        {(canPause || canResume) && <button className="cp-action" type="button" onClick={stop}><Square size={14} />Stop</button>}
        {configAllowed && <button className="cp-action" type="button" onClick={settings}><Settings2 size={15} />Settings</button>}
      </div>
    </div>
    {storageLost && <p className="cp-warning">Browser storage could not save this progress.</p>}
    {run && <>
      <p className="autopilot-budget">
        {run.usage.rounds}{run.config.autoContinue === false && '/' + run.config.limits.rounds} rounds · {run.usage.tokens.toLocaleString()}/{run.config.limits.tokens.toLocaleString()} tokens estimated · {Math.floor(run.elapsedMs / 1000)}s elapsed · {run.config.limits.seconds}s idle limit
      </p>
      {(run.usage.cost !== undefined || run.config.spendLimit !== undefined) && <p className="autopilot-budget">
        Estimated spend · {run.usage.cost === undefined ? '$0.00' : run.usage.unpriced === run.usage.rounds ? 'Cost unavailable' : usd(run.usage.cost)}
        {!!run.usage.unpriced && run.usage.unpriced !== run.usage.rounds && ' + unpriced usage'}
        {run.config.spendLimit !== undefined && ' / ' + usd(run.config.spendLimit)}
      </p>}
      {busy && (stage === 'Starting build' || stage.startsWith('Running build · ')) &&
        <p className="autopilot-budget" role="status">{stage}</p>}
      {run.reason && <p className="autopilot-reason">{run.reason}</p>}
      <ol className="autopilot-steps" aria-label="Autopilot task list">
        {run.steps.map((step, i) => <li key={i}><span>{step.title}</span><small className={'auto-' + step.status}>{step.status}</small></li>)}
      </ol>
      <details className="autopilot-team" open={!!run.agents?.length}>
        <summary>Agents{run.agents?.length ? ' · ' + (1 + run.agents.length) : ''}</summary>
        <ul aria-label="Autopilot agents">
          <li>
            <strong>Main agent</strong>
            <span>{status}</span>
            <small>{busy && stage ? stage : 'Coordinates tasks and runs workspace checks'}</small>
            <small>{Math.max(0, run.usage.tokens - (run.agents ?? []).reduce((total, agent) => total + agent.tokens, 0)).toLocaleString()} tokens estimated</small>
          </li>
          {run.agents?.map(agent => <li key={agent.id}>
            <strong>{agentLabel(agent)}</strong>
            <span>{teamStatus[agent.status]}</span>
            <small>{agent.step}</small>
            <small>{agent.tokens.toLocaleString()} tokens estimated</small>
            {agent.report && <details className="agent-report">
              <summary>{agent.task}</summary>
              <p>{agent.report.did}</p>
              {!!agent.report.changed.length && <p>Changed · {agent.report.changed.join(', ')}</p>}
              {!!agent.report.failed.length && <p>Failed · {agent.report.failed.join(' · ')}</p>}
            </details>}
          </li>)}
        </ul>
      </details>
    </>}
  </section>
}
