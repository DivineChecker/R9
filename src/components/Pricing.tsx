import { useState } from 'react'
import { allModels } from '../providers/catalog'
import { displayName } from '../providers/directory'
import type { ModelPrefs, Profile } from '../providers/types'
import { priceFor, refreshRates, rate, usd, type ModelPrice } from '../usage/pricing'

function RateForm({ profile, selected, update }: {
  profile: Profile; selected: string; update: (price?: ModelPrice) => void
}) {
  const current = priceFor(profile, selected)
  const [input, setInput] = useState(current ? String(current.price.input) : '')
  const [output, setOutput] = useState(current ? String(current.price.output) : '')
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
    <p className="modal-copy">{current?.from === 'CostPerToken' ? 'CostPerToken rates shown below. Saving sets a manual override.' : 'No catalog rate for this model.'}</p>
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
        const fallback = priceFor({ ...profile, prefs: { ...profile.prefs, prices: {} } }, selected)
        setInput(fallback ? String(fallback.price.input) : '')
        setOutput(fallback ? String(fallback.price.output) : '')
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
  const [feed, setFeed] = useState('')
  const models = allModels(profile.prefs)
  const [selected, setSelected] = useState(profile.model || models[0]?.id || '')
  const model = models.some(item => item.id === selected) ? selected : models[0]?.id
  return <div className="pricing-form">
    <p className="modal-copy">{displayName(profile)} · Prices apply to future estimates.</p>
    <button className="secondary-button" type="button" onClick={async () => {
      setFeed('Refreshing…')
      setFeed(await refreshRates(true) ? 'CostPerToken loaded' : 'Feed unavailable. Check the server key.')
    }}>Refresh CostPerToken</button>
    <small role="status">{feed}</small>
    {model ? <>
      <label className="form-label">Model
        <select value={model} onChange={event => setSelected(event.target.value)}>
          {models.map(item => <option key={item.id} value={item.id}>{item.name ?? item.id}</option>)}
        </select>
      </label>
      <RateForm key={model + feed} profile={profile} selected={model} update={price => {
        const prices = { ...profile.prefs.prices }
        delete prices[model]
        change({ ...profile.prefs, prices: price ? { ...prices, [model]: price } : prices })
      }} />
    </> : <p className="modal-copy">Load the model catalog or add a model ID in Models first.</p>}
    <div className="modal-actions"><button type="button" className="secondary-button" onClick={back}>Back to connections</button></div>
  </div>
}
