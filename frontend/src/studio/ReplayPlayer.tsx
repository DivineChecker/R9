import { Check, ChevronLeft, ChevronRight, CircleAlert, ExternalLink, Pause, Play, RotateCcw } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import Markdown from 'react-markdown'
import { worked } from './api'

export type Replay = {
  title: string; request: string; plan: { summary: string; steps: string[]; checks: string[] } | null; work: string[]; work_total: number
  shots: { id: string; name: string; viewport: 'desktop' | 'phone'; ok: boolean }[]; tests: number; fixes: number; summary: string; seconds: number; finished_at: string; app_url: string | null
}
type Slide = { key: string; seconds: number; body: ReactNode }

function Shot({ id, load, alt }: { id: string; load: (id: string) => Promise<string>; alt: string }) {
  const [url, setUrl] = useState('')
  useEffect(() => { let gone = false; load(id).then(u => { if (!gone) setUrl(u) }, () => undefined); return () => { gone = true } }, [id, load])
  return url ? <img src={url} alt={alt} /> : <span className="st-pulse" />
}

function Finale({ replay, load }: { replay: Replay; load: (id: string) => Promise<string> }) {
  const last = replay.shots.findLast(s => s.ok && s.viewport === 'desktop') ?? replay.shots.findLast(s => s.ok)
  const cloud = replay.app_url?.startsWith('https://')
  return <div className="rp-final">
    <div className="rp-words"><h2>It works</h2>
      {replay.app_url ? <a className="primary-button" href={replay.app_url} target="_blank" rel="noreferrer" data-testid="replay-open-app-link">Open the app <ExternalLink size={14} /></a>
        : <p className="st-hint" data-testid="replay-offline-note">This app is not published, so here is its last tested screen.</p>}
      <Markdown>{replay.summary}</Markdown></div>
    {replay.app_url ? <iframe title={replay.title} data-testid="replay-app-frame" src={replay.app_url} sandbox={'allow-scripts allow-forms allow-modals allow-popups' + (cloud ? ' allow-same-origin' : '')} />
      : last && <Shot id={last.id} load={load} alt={'Finished ' + replay.title} />}
  </div>
}

function slidesOf(replay: Replay, load: (id: string) => Promise<string>): Slide[] {
  const { plan } = replay
  return [
    { key: 'request', seconds: 4, body: <div className="rp-words"><p className="rp-label">The request</p><blockquote>{replay.request}</blockquote></div> },
    ...(plan ? [{ key: 'plan', seconds: 6, body: <div className="rp-words"><p className="rp-label">The plan</p><h2>{replay.title}</h2><ol>{plan.steps.map((s, i) => <li key={i} style={{ animationDelay: i * .25 + 's' }}>{s}</li>)}</ol></div> }] : []),
    ...(replay.work.length ? [{ key: 'work', seconds: 5, body: <div className="rp-words"><p className="rp-label">Building</p><ul className="rp-work">{replay.work.map((s, i) => <li key={i} style={{ animationDelay: i * .3 + 's' }}>{s}</li>)}</ul>
      {replay.work_total > replay.work.length && <p className="st-hint">and {replay.work_total - replay.work.length} more steps</p>}</div> }] : []),
    ...replay.shots.map(s => ({ key: s.id, seconds: 3, body: <figure className={'rp-shot ' + s.viewport}><Shot id={s.id} load={load} alt={`${s.name} on ${s.viewport}`} />
      <figcaption className={s.ok ? 'good' : 'bad'}>{s.ok ? <Check size={17} /> : <CircleAlert size={17} />}<span>{s.name}<small>{s.ok ? 'Passed' : 'Found a problem'} on {s.viewport}</small></span></figcaption></figure> })),
    { key: 'final', seconds: 0, body: <Finale replay={replay} load={load} /> },
  ]
}

export function ReplayPlayer({ replay, load }: { replay: Replay; load: (id: string) => Promise<string> }) {
  const slides = useMemo(() => slidesOf(replay, load), [replay, load])
  const [at, setAt] = useState(0)
  const [playing, setPlaying] = useState(() => !matchMedia('(prefers-reduced-motion: reduce)').matches)
  const last = slides.length - 1
  const go = (next: number) => setAt(Math.max(0, Math.min(last, next)))
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement).closest('input, button, a')) return
      if (event.key === 'ArrowRight') setAt(n => Math.min(last, n + 1))
      else if (event.key === 'ArrowLeft') setAt(n => Math.max(0, n - 1))
      else if (event.key === ' ') { event.preventDefault(); setPlaying(p => !p) }
    }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [last])
  useEffect(() => { const next = replay.shots.find(s => s.id === slides[at + 1]?.key); if (next) void load(next.id).catch(() => undefined) }, [at, load, replay.shots, slides])
  return <section className="rp-player" aria-label={'Replay of ' + replay.title} data-testid="replay-player" data-slide={slides[at].key}>
    <div className="rp-track">{slides.map((s, i) => <button key={s.key} aria-label={`Part ${i + 1} of ${slides.length}`} aria-current={i === at} data-testid={'replay-part-' + i} onClick={() => go(i)}>
      <i key={i === at ? 'now' : 'idle'} className={i < at || (i === at && i === last) ? 'full' : i === at ? 'run' : ''} style={i === at && i < last ? { animationDuration: s.seconds + 's', animationPlayState: playing ? 'running' : 'paused' } : undefined} onAnimationEnd={() => go(at + 1)} /></button>)}</div>
    <div className="rp-stage" key={slides[at].key}>{slides[at].body}</div>
    <div className="rp-controls">
      <button className="icon-button" aria-label="Previous" data-testid="replay-previous-button" disabled={!at} onClick={() => go(at - 1)}><ChevronLeft size={20} /></button>
      {at === last ? <button className="icon-button" aria-label="Play again" data-testid="replay-again-button" onClick={() => { setAt(0); setPlaying(true) }}><RotateCcw size={18} /></button>
        : <button className="icon-button" aria-label={playing ? 'Pause' : 'Play'} data-testid="replay-play-button" onClick={() => setPlaying(!playing)}>{playing ? <Pause size={18} /> : <Play size={18} />}</button>}
      <button className="icon-button" aria-label="Next" data-testid="replay-next-button" disabled={at === last} onClick={() => go(at + 1)}><ChevronRight size={20} /></button>
      <span className="st-hint">{worked(replay.seconds)} of work, {replay.tests} {replay.tests === 1 ? 'test' : 'tests'} passed{replay.fixes ? `, ${replay.fixes} failed ${replay.fixes === 1 ? 'check' : 'checks'} on the way` : ''}</span>
    </div>
  </section>
}
