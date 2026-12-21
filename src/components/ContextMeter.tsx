import { useMemo } from 'react'
import { compactionWindow } from '../providers/limits'
import type { Profile } from '../providers/types'
import { useWorkspace, useRuntime } from '../store/state'

export function ContextMeter({ draft, profile }: { draft: string; profile: Profile }) {
  const { memory, projectNotes, chat, summarized } = useWorkspace()
  const live = useRuntime(s => s.taskId && s.contextUsage)
  const history = useMemo(() => new TextEncoder().encode(JSON.stringify(
    [memory, projectNotes ?? '', ...chat.slice(summarized).map(m => m.text)])).length, [memory, projectNotes, chat, summarized])
  const limit = live ? live.limit : compactionWindow(profile)
  const used = live ? live.used : Math.ceil((history + new TextEncoder().encode(draft).length) / 3)
  const left = Math.max(0, limit - used)
  const pct = Math.min(100, Math.round(used * 100 / limit))
  const label = (live ? 'Current request' : 'Chat and draft') + ' · ' + used.toLocaleString() + ' / ' + limit.toLocaleString() + ' estimated input tokens'
  return <div className="context-meter" title={label + ' · Use /compact to summarize completed turns.'}>
    <meter value={pct} min={0} max={100} high={80} optimum={0} aria-label={label} />
    <span>Context ~{pct}%</span><span>~{left.toLocaleString()} tokens left</span>
  </div>
}
