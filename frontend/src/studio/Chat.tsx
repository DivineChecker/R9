import { Check, ChevronRight, CircleAlert, Clapperboard, Pause, Play, Square } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import { Link } from 'react-router-dom'
import { ACTIVE, useAction, useApi, useSession, worked, type StudioEvent } from './api'
import { Composer, type Mode } from './Composer'
import { ConnectDialog } from './Connections'
import type { ProjectContext } from './ProjectPage'

const STEP = ['step', 'ok', 'fail', 'warn', 'memory']

function grouped(events: StudioEvent[]) {
  const groups: { kind: 'steps' | 'one'; events: StudioEvent[] }[] = []
  for (const event of events) {
    const steps = STEP.includes(event.type)
    const last = groups.at(-1)
    if (steps && last?.kind === 'steps') last.events.push(event)
    else groups.push({ kind: steps ? 'steps' : 'one', events: [event] })
  }
  return groups
}

function Steps({ events, live }: { events: StudioEvent[]; live: boolean }) {
  const [all, setAll] = useState(false)
  const shown = all ? events : events.slice(-6)
  return <div className="st-steps">
    {events.length > shown.length && <button className="st-more" data-testid="show-all-steps-button" onClick={() => setAll(true)}>Show {events.length - shown.length} earlier steps</button>}
    {shown.map(e => {
      const icon = e.type === 'fail' || e.type === 'warn' ? <CircleAlert size={14} /> : e.type === 'ok' ? <Check size={14} /> : <i />
      return e.detail ? <details key={e.seq} className={'st-step ' + e.type}><summary>{icon}<span>{e.text}</span><ChevronRight size={13} className="st-chevron" /></summary><pre>{e.detail}</pre></details>
        : <p key={e.seq} className={'st-step ' + e.type}>{icon}<span>{e.text}</span></p>
    })}
    {live && <span className="st-pulse" aria-hidden />}
  </div>
}

function Outcome({ state, control, busy }: { state: ProjectContext['state']; busy: string; control: (action: string) => void }) {
  const run = state.run
  if (!run || run.kind === 'ask') return null
  if (run.status === 'awaiting_approval' && run.plan) return <section className="st-card" data-testid="plan-card">
    <h2>{run.plan.title}</h2><p>{run.plan.summary}</p>
    <ol>{run.plan.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
    {!!run.plan.checks.length && <><h3>I will test</h3><ul>{run.plan.checks.map((s, i) => <li key={i}>{s}</li>)}</ul></>}
    <div className="st-actions"><button className="primary-button" data-testid="approve-plan-button" disabled={!!busy} onClick={() => control('approve')}>Build it</button><span className="st-hint">Or write what to change below.</span></div>
  </section>
  if (run.status === 'waiting_user' || run.status === 'paused') return (run.reason || run.status === 'paused') ? <section className="st-card attention" data-testid="waiting-card">
    <h2>{run.status === 'paused' ? 'Paused' : 'I need your input'}</h2><p>{run.reason}</p>
    <div className="st-actions"><button className="primary-button" data-testid="continue-button" disabled={!!busy} onClick={() => control('resume')}><Play size={14} /> Continue</button>
      <button className="secondary-button" data-testid="stop-paused-button" disabled={!!busy} onClick={() => control('stop')}>Stop here</button></div>
  </section> : null
  if (run.status === 'done') return <section className="st-card good" data-testid="done-card"><h2><Check size={17} /> It works</h2><Markdown>{run.summary}</Markdown>
    <p className="st-hint">Passed {new Set(run.checks.filter(c => c.ok).map(c => c.name)).size} browser tests. Open Tests to see the screenshots.</p>
    <div className="st-actions"><Link className="secondary-button" to={`/p/${state.project.id}/replay/${run.id}`} data-testid="watch-replay-link"><Clapperboard size={15} /> Watch the replay</Link></div></section>
  if (run.status === 'incomplete') return <section className="st-card attention" data-testid="incomplete-card"><h2>Not finished</h2><Markdown>{run.summary}</Markdown>
    <h3>Still open</h3><ul>{run.problems.map((p, i) => <li key={i}>{p}</li>)}</ul></section>
  if (run.status === 'failed') return <section className="st-card attention" data-testid="failed-card"><h2>The run stopped</h2><p>{run.reason}</p></section>
  return null
}

export function Chat({ state, reload }: ProjectContext) {
  const api = useApi()
  const { me, refresh } = useSession()
  const { busy, act } = useAction()
  const [text, setText] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [mode, setMode] = useState<Mode>('build')
  const [connect, setConnect] = useState(false)
  const scroll = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const run = state.run
  const active = ACTIVE.includes(run?.status ?? '')
  const base = '/projects/' + state.project.id
  useEffect(() => { if (stick.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight }, [state.events.length, run?.partial, run?.status])
  const control = (action: string) => void act(action, async () => { await api.send('POST', base + '/control', { action }); await reload() })
  const send = () => void act('send', async () => {
    const file_ids: string[] = []
    for (const file of files) {
      const form = new FormData()
      form.append('file', file)
      file_ids.push((await api.send<{ id: string }>('POST', base + '/uploads', form)).id)
    }
    await api.send('POST', base + '/messages', { text, mode: active ? 'build' : mode, file_ids })
    setText(''); setFiles([]); stick.current = true
    await reload()
  })
  const groups = grouped(state.events)
  return <section className="st-chat" aria-label="Chat">
    <div className="st-scroll" ref={scroll} onScroll={event => { const el = event.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90 }}>
      {!groups.length && <p className="st-empty">Your files are copied. Tell the agent what to do with them.</p>}
      {groups.map((group, i) => {
        const e = group.events[0]
        if (group.kind === 'steps') return <Steps key={e.seq} events={group.events} live={active && i === groups.length - 1} />
        if (e.type === 'user') return <div className="st-user-message" key={e.seq} data-testid={'user-message-' + e.seq}>{e.text}</div>
        if (e.type === 'assistant') return <div className="st-reply markdown" key={e.seq} data-testid={'agent-message-' + e.seq}><Markdown>{e.text}</Markdown></div>
        return <p className="st-divider" key={e.seq}>{e.text}</p>
      })}
      {run?.partial && <div className="st-reply markdown"><Markdown>{run.partial}</Markdown></div>}
      <Outcome state={state} control={control} busy={busy} />
    </div>
    {active && <div className="st-progress" role="status" data-testid="run-progress"><span className="st-pulse" /><b>{run?.stage || 'Starting'}</b><small>{worked(run?.seconds ?? 0)}</small>
      <button className="icon-button" aria-label="Pause" title="Pause" data-testid="pause-run-button" disabled={!!busy} onClick={() => control('pause')}><Pause size={16} /></button>
      <button className="icon-button" aria-label="Stop" title="Stop" data-testid="stop-run-button" disabled={!!busy} onClick={() => control('stop')}><Square size={15} /></button></div>}
    <div className="st-compose"><Composer text={text} setText={setText} files={files} setFiles={setFiles} busy={!!busy} mode={active ? undefined : mode} setMode={setMode}
      placeholder={active ? 'Working on its own. You can close this tab, or add a detail' : mode === 'ask' ? 'Ask a question' : 'What should change?'} submit={() => me.connections ? send() : setConnect(true)} /></div>
    {connect && <ConnectDialog close={() => setConnect(false)} done={() => { setConnect(false); void refresh().then(send) }} />}
  </section>
}
