import { ChartNoAxesColumnIncreasing } from 'lucide-react'
import { useMemo, useState } from 'react'
import { providers } from '../../server/providers.mjs'
import { useWorkspace } from '../store/state'
import { costText, summarizeUsage, type TaskUsage, type Totals } from '../usage/ledger'
import { Modal } from './common'

const tokens = (totals: Totals) => (totals.input + totals.output).toLocaleString() + ' tokens'
type Summary = ReturnType<typeof summarizeUsage>

function ProviderEstimates({ rows }: { rows: Summary['providers'] }) {
  if (!rows.length) return null
  return <ul className="usage-providers">
    {rows.map(({ name, totals }) => <li key={name}>
      <strong>{providers[name]?.name ?? name}</strong>
      <span>{tokens(totals)} · {costText(totals)}</span>
      <small>{totals.input.toLocaleString()} input · {totals.output.toLocaleString()} output</small>
    </li>)}
  </ul>
}

export function TaskEstimate({ usage }: { usage: TaskUsage }) {
  const { total, providers } = useMemo(() => summarizeUsage([usage]), [usage])
  return <details className="task-estimate">
    <summary>Task estimate · {tokens(total)} · {costText(total)}</summary>
    <ProviderEstimates rows={providers} />
  </details>
}

export function ProjectUsage() {
  const ledger = useWorkspace(state => state.usage)
  const prior = useWorkspace(state => state.tokens)
  const [open, setOpen] = useState(false)
  const { total, providers } = useMemo(() => summarizeUsage(Object.values(ledger ?? {})), [ledger])
  const unattributed = Math.max(0, prior.input + prior.output - (total.input + total.output - total.estimatedTokens))
  return <>
    <button type="button" className="home-usage" onClick={() => setOpen(true)}><ChartNoAxesColumnIncreasing size={13} />
      {total.attempts ? tokens(total) + ' estimated' : 'Usage estimates'}
    </button>
    {open && <Modal title="Project usage estimates" close={() => setOpen(false)}>
      {total.attempts ? <><p className="modal-copy">{tokens(total)} · {costText(total)}</p>
        <ProviderEstimates rows={providers} /></> : <p className="modal-copy">No task estimates recorded yet.</p>}
      {unattributed > 0 && <p className="modal-copy">{unattributed.toLocaleString()} additional tokens estimated without provider attribution.</p>}
      <p className="modal-copy">Estimates use input and output rates, plus any listed request fee. Providers can apply different cache, reasoning, or tier rates. Requests without prices are excluded from the dollar total.</p>
      <div className="modal-actions"><button type="button" className="primary-button" onClick={() => setOpen(false)}>Done</button></div>
    </Modal>}
  </>
}
