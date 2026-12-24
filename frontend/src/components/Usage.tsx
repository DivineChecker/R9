import { createContext, useContext, useMemo } from 'react'
import { providers } from '../../server/providers.mjs'
import { useWorkspace } from '../store/state'
import { costText, summarizeUsage, type TaskUsage, type Totals, type UsageProfile } from '../usage/ledger'
import { Modal } from './common'

export const UsageProfiles = createContext<UsageProfile[]>([])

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
  const profiles = useContext(UsageProfiles)
  const { total, providers, repriced } = useMemo(() => summarizeUsage([usage], profiles), [usage, profiles])
  return <details className="task-estimate">
    <summary>Task estimate · {tokens(total)} · {costText(total)}{repriced && ' · Current rates'}</summary>
    {total.unpriced > 0 && <p className="model-hint">Refresh the model catalog or enter the missing rate in Connections → Pricing.</p>}
    <ProviderEstimates rows={providers} />
  </details>
}

export function ProjectUsage({ close }: { close: () => void }) {
  const ledger = useWorkspace(state => state.usage)
  const prior = useWorkspace(state => state.tokens)
  const profiles = useContext(UsageProfiles)
  const { total, providers, repriced } = useMemo(() => summarizeUsage(Object.values(ledger ?? {}), profiles), [ledger, profiles])
  const unattributed = Math.max(0, prior.input + prior.output - (total.input + total.output - total.estimatedTokens))
  return <Modal title="Project usage estimates" close={close}>
    {total.attempts ? <><p className="modal-copy">{tokens(total)} · {costText(total)}</p>
      <ProviderEstimates rows={providers} /></> : <p className="modal-copy">No task estimates recorded yet.</p>}
    {repriced && <p className="modal-copy">Previously unpriced usage is estimated at current rates where available.</p>}
    {unattributed > 0 && <p className="modal-copy">{unattributed.toLocaleString()} additional tokens estimated without provider attribution.</p>}
    <p className="modal-copy">Estimates use input and output rates, plus any listed request fee. Providers can apply different cache, reasoning, or tier rates. Requests without prices are excluded from the dollar total.</p>
    <div className="modal-actions"><button type="button" className="primary-button" onClick={close}>Done</button></div>
  </Modal>
}
