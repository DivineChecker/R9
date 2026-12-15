import { ChevronDown, Sparkles, SquareTerminal } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { ChatContent } from './ChatContent'
import { useActivity, type Action, type Entry } from '../agent/activity'

function Actions({ items }: { items: Action[] }) {
  const failures = items.filter(item => item.failed).length
  if (items.length === 1) return <div className="update-action" data-failed={!!failures}>
    <SquareTerminal size={16} />{items[0].action}
  </div>
  return <details className="update-tools">
    <summary className="update-action" data-failed={!!failures}>
      <SquareTerminal size={16} />
      <span>{items[0].action} · {items.length - 1} more {items.length === 2 ? 'action' : 'actions'}
        {failures > 0 && ' · ' + failures + ' failed'}</span>
      <ChevronDown size={14} />
    </summary>
    {items.map((item, i) => <div key={i} data-failed={item.failed}>{item.action}</div>)}
  </details>
}

function Updates({ entries, draft }: { entries: Entry[]; draft: string }) {
  const groups: (string | Action[])[] = []
  for (const item of entries) {
    const last = groups.at(-1)
    if ('text' in item) groups.push(item.text)
    else if (Array.isArray(last)) last.push(item)
    else groups.push([item])
  }
  return <div className="model-updates">
    {groups.map((group, i) => typeof group === 'string'
      ? <ChatContent key={i} text={group} user={false} />
      : <Actions key={i} items={group} />)}
    {draft && <ChatContent text={draft} user={false} streaming />}
  </div>
}

export function Thinking({ id }: { id: string }) {
  const activity = useActivity(state => state[id])
  const [now, setNow] = useState(Date.now)
  const [open, setOpen] = useState(false)
  const history = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const live = activity && activity.ended === undefined
  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [live])
  useEffect(() => {
    if (open && history.current && follow.current) history.current.scrollTop = history.current.scrollHeight
  }, [open, activity])
  if (!activity) return null
  const seconds = Math.max(0, Math.floor(((activity.ended ?? now) - activity.started) / 1000))
  const current = activity.steps.at(-1)
  const headline = current?.summary?.trim().split(/\n+/).at(-1) || current?.label || 'Working'
  return <>
    {(!!activity.updates.length || !!activity.draft) && <Updates entries={activity.updates} draft={activity.draft} />}
    <details className="task-thinking" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>
        {live ? <span className="thinking" aria-hidden="true"><i /><i /><i /></span> : <Sparkles size={15} />}
        <span className="activity-title">{live ? headline : 'Activity'}</span>
        <span className="activity-time">{seconds}s</span><ChevronDown size={14} />
      </summary>
      <div className="activity-history" ref={history} tabIndex={0} aria-label="Task activity" onScroll={event => {
        const node = event.currentTarget
        follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 30
      }}>
        {activity.steps.map((step, index) => <div key={index}>
          {step.summary && step.label === 'Thinking' ? 'Model summary' : step.label}
          {step.summary && <p>{step.summary}</p>}
        </div>)}
      </div>
    </details>
  </>
}
