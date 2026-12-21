import { useState } from 'react'
import { allModels } from '../providers/catalog'
import { displayName } from '../providers/directory'
import type { ModelPrefs, Profile } from '../providers/types'
import { priceFor, refreshRates, rate, usd, useRates, type ModelPrice } from '../usage/pricing'

function RateForm({ profile, selected, update }: {
  profile: Profile; selected: string; update: (price?: ModelPrice) => void
}) {
  const current = priceFor(profile, selected)
  const [inputEdit, setInput] = useState<string>()
  const [outputEdit, setOutput] = useState<string>()
  const input = inputEdit ?? (current ? String(current.price.input) : '')
  const output = outputEdit ?? (current ? String(current.price.output) : '')
  const [request, setRequest] = useState(current?.price.request === undefined ? '' : String(current.price.request))
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  if (current?.from === 'Catalog') return <p className="modal-copy">
    Catalog rates · {usd(current.price.input)} input and {usd(current.price.output)} output per million tokens
    {current.price.request !== undefined && ' · ' + usd(current.price.request) + ' per request'}
  </p>
  return <form onSubmit={event => {
    event.preventDefault()
    const inRate = rate(input)
    const outRate = rate(output)
    const fee = request.trim() ? rate(request) : 0
    if (inRate === undefined || outRate === undefined || fee === undefined) {
      setSaved(false)
      setError('Enter valid nonnegative USD rates. Use 0 for free usage.')
      return
    }
    update({ input: inRate, output: outRate, ...(fee ? { request: fee } : {}) })
    setError('')
    setSaved(true)
  }}>
    <p className="modal-copy">{current?.from === 'CostPerToken' ? 'CostPerToken rates shown below. Saving sets a manual override.' : current ? 'Manual rates for this model.' : 'No matching rate for this model. Refresh the provider catalog or enter rates below.'}</p>
    <label className="form-label">Input (USD per million tokens)
      <input required type="number" min="0" max="1000000" step="any" value={input} onChange={e => { setInput(e.target.value); setSaved(false) }} />
    </label>
    <label className="form-label">Output (USD per million tokens)
      <input required type="number" min="0" max="1000000" step="any" value={output} onChange={e => { setOutput(e.target.value); setSaved(false) }} />
    </label>
    <label className="form-label">Request fee (USD, optional)
      <input type="number" min="0" max="1000000" step="any" value={request} onChange={e => { setRequest(e.target.value); setSaved(false) }} />
    </label>
    {error && <p role="alert" className="form-error">{error}</p>}
    {saved && <p role="status" className="modal-copy">Rates saved.</p>}
    <div className="modal-actions">
      {current?.from === 'Manual' && <button type="button" className="secondary-button" onClick={() => {
        update()
        setInput(undefined)
        setOutput(undefined)
        setRequest('')
        setSaved(false)
        setError('')
      }}>Clear manual price</button>}
      <button type="submit" className="primary-button">Save price</button>
    </div>
  </form>
}

export function Pricing({ profile, change, back }: {
  profile: Profile; change: (prefs: ModelPrefs) => void; back: () => void
}) {
  const { status } = useRates()
  const [loading, setLoading] = useState(false)
  const models = allModels(profile.prefs)
  const [selected, setSelected] = useState(profile.model || models[0]?.id || '')
  const model = models.some(item => item.id === selected) ? selected : models[0]?.id
  return <div className="pricing-form">
    <p className="modal-copy">{displayName(profile)} · Prices also apply to previously unpriced usage.</p>
    <button className="secondary-button" type="button" disabled={loading} onClick={async () => {
      setLoading(true)
      await refreshRates(true)
      setLoading(false)
    }}>Refresh CostPerToken</button>
    <small role="status">{loading ? 'Refreshing…' : status}</small>
    {model ? <>
      <label className="form-label">Model
        <select value={model} onChange={event => setSelected(event.target.value)}>
          {models.map(item => <option key={item.id} value={item.id}>{item.name ?? item.id}</option>)}
        </select>
      </label>
      <RateForm key={model} profile={profile} selected={model} update={price => {
        const prices = { ...profile.prefs.prices }
        delete prices[model]
        change({ ...profile.prefs, prices: price ? { ...prices, [model]: price } : prices })
      }} />
    </> : <p className="modal-copy">Load the model catalog or add a model ID in Models first.</p>}
    <div className="modal-actions"><button type="button" className="secondary-button" onClick={back}>Back to connections</button></div>
  </div>
}
