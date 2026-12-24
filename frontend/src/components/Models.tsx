import markClaude from '@lobehub/icons-static-svg/icons/claude.svg'
import markCohere from '@lobehub/icons-static-svg/icons/cohere.svg'
import markDeepseek from '@lobehub/icons-static-svg/icons/deepseek.svg'
import markGemini from '@lobehub/icons-static-svg/icons/gemini.svg'
import markGrok from '@lobehub/icons-static-svg/icons/grok.svg'
import markKimi from '@lobehub/icons-static-svg/icons/kimi.svg'
import markMeta from '@lobehub/icons-static-svg/icons/meta.svg'
import markMistral from '@lobehub/icons-static-svg/icons/mistral.svg'
import markOpenai from '@lobehub/icons-static-svg/icons/openai.svg'
import markOpenrouter from '@lobehub/icons-static-svg/icons/openrouter.svg'
import markPerplexity from '@lobehub/icons-static-svg/icons/perplexity.svg'
import markQwen from '@lobehub/icons-static-svg/icons/qwen.svg'
import markZai from '@lobehub/icons-static-svg/icons/zai.svg'
import { Boxes, Check, ChevronDown, Pin, Plus, RefreshCw, Search, Settings2, X } from 'lucide-react'
import React, { type FormEvent, useRef, useState } from 'react'
import { allModels } from '../providers/catalog'
import { containsKey, DEFAULT_MODEL } from '../providers/connection'
import { displayName, targetKey } from '../providers/directory'
import type { Connections } from '../providers/useConnections'
import type { Profile, ModelInfo, ModelPrefs } from '../providers/types'
import { IconButton, Modal } from './common'

// Disconnected suggestions are replaced by the provider's catalog on connection.
const suggestedModels = [DEFAULT_MODEL, 'claude-opus-4-6', 'claude-haiku-4-5', 'gpt-5.2', 'gpt-5.1', 'gpt-5-mini', 'gpt-4.1', 'gpt-4o', 'gemini-2.5-pro', 'gemini-2.5-flash', 'deepseek-chat']

const modelMarks: [RegExp, string][] = [
  [/gpt|openai|^o[134](?:-|$)/i, markOpenai], [/claude|anthropic/i, markClaude], [/gemini|gemma/i, markGemini],
  [/deepseek/i, markDeepseek], [/grok|xai/i, markGrok], [/mistral|codestral|mixtral/i, markMistral],
  [/qwen|qwq/i, markQwen], [/llama|meta-/i, markMeta], [/kimi|moonshot/i, markKimi], [/glm|zai/i, markZai],
  [/sonar|perplexity/i, markPerplexity], [/command-|cohere/i, markCohere], [/openrouter/i, markOpenrouter],
]

function ModelIcon({ id }: { id: string }) {
  const mark = modelMarks.find(([match]) => match.test(id))?.[1]
  return mark ? <img src={mark} alt="" width="22" height="22" /> : <Boxes size={21} strokeWidth={1.6} />
}

export function modelTitle(model: ModelInfo) {
  if (model.name && model.name !== model.id) return model.name
  const id = model.id
  if (!/^(gpt-|claude-|gemini-|grok-|deepseek-)/i.test(id)) return id
  const clean = id.replace(/^claude-(sonnet|haiku|opus)-(\d+)-(\d+)(?=-|$)/i, 'claude-$1-$2.$3')
  const labels: Record<string, string> = { gpt: 'GPT', deepseek: 'DeepSeek', api: 'API', tts: 'TTS' }
  return clean.split('-').map(word => labels[word.toLowerCase()] || word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
}

export function QuickModels({ trigger, manager, close, manage, configure }: {
  trigger: React.RefObject<HTMLButtonElement | null>; manager: Connections
  close: () => void; manage: (id: string) => void; configure: () => void
}) {
  const popup = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [filter, setFilter] = useState('')
  const [cursor, setCursor] = useState('')
  const query = filter.trim().toLowerCase()
  const refreshing = Object.values(manager.status).some(status => status.loading)
  const selected = targetKey(manager.active)
  const groups = [manager.active, ...manager.directory.profiles.filter(p => p.id !== manager.active.id)
    .sort((a, b) => Number(!!b.key) - Number(!!a.key))]
  const rows = groups.flatMap(profile => {
    const prefs = profile.prefs
    const hidden = new Set(prefs.hidden)
    const pins = new Set(prefs.pinned)
    const suggestions = !profile.key && profile.provider === 'rev9' && !prefs.list.length && !prefs.manual.length
    const models: ModelInfo[] = suggestions ? [...new Set([...suggestedModels, prefs.model].filter(Boolean))].map(id => ({ id })) : allModels(prefs)
    const label = displayName(profile)
    return models.filter(item => !hidden.has(item.id) &&
      (label + ' ' + item.id + ' ' + modelTitle(item)).toLowerCase().includes(query))
      .map(item => ({ profile, item, label, id: targetKey({ id: profile.id, model: item.id }), pinned: pins.has(item.id) }))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned))
  })
  const current = rows.findIndex(item => item.id === cursor)
  const active = cursor || (query ? rows[0]?.id : selected)
  const select = (id: string) => {
    const row = rows.find(r => r.id === id)
    if (!row) return
    manager.change(row.profile.id, { ...row.profile.prefs, model: row.item.id }, true)
    close()
    trigger.current?.focus({ preventScroll: true })
  }
  const togglePin = ({ profile, item, pinned }: typeof rows[number]) => {
    const prefs = profile.prefs
    const pins = prefs.pinned ?? []
    manager.change(profile.id, { ...prefs, pinned: pinned ? pins.filter(id => id !== item.id) : [...pins, item.id] })
    setCursor('')
    input.current?.focus({ preventScroll: true })
  }

  React.useLayoutEffect(() => {
    const panel = popup.current!
    const anchor = trigger.current!
    function place() {
      const rect = anchor.getBoundingClientRect()
      const viewport = window.visualViewport
      const top = viewport?.offsetTop ?? 0
      const bottom = top + (viewport?.height ?? innerHeight)
      const width = Math.min(392, innerWidth - 24)
      const below = bottom - rect.bottom - 20
      const above = rect.top - top - 20
      const down = below >= 330 || below >= above
      const available = Math.max(152, down ? below : above)
      Object.assign(panel.style, {
        width: width + 'px', maxHeight: Math.min(374, available) + 'px',
        left: Math.max(12, Math.min(rect.left - 4, innerWidth - width - 12)) + 'px',
        top: down ? Math.min(rect.bottom + 8, bottom - 164) + 'px' : 'auto',
        bottom: down ? 'auto' : Math.min(innerHeight - rect.top + 8, innerHeight - top - 164) + 'px',
        transformOrigin: down ? 'top left' : 'bottom left',
      })
    }
    const outside = (event: Event) => {
      if (event.target instanceof Node && !panel.contains(event.target) && !anchor.contains(event.target)) close()
    }
    place()
    input.current?.focus({ preventScroll: true })
    const observer = new ResizeObserver(place)
    observer.observe(anchor)
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    window.visualViewport?.addEventListener('resize', place)
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('focusin', outside)
    return () => {
      observer.disconnect()
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
      window.visualViewport?.removeEventListener('resize', place)
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('focusin', outside)
    }
  }, [trigger])
  React.useLayoutEffect(() => {
    const box = list.current
    if (!box) return
    if (query && !cursor) box.scrollTop = 0
    else box.querySelector('.pointed')?.scrollIntoView({ block: 'nearest' })
  }, [filter, cursor, refreshing])

  return <div ref={popup} className="quick-models" role="dialog" aria-label="Choose model" onKeyDown={event => {
    if (event.key === 'Escape') { event.preventDefault(); close(); trigger.current?.focus(); return }
    if (!rows.length || event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const dir = event.key === 'ArrowDown' ? 1 : -1
      const index = current >= 0 ? current : rows.findIndex(item => item.id === active)
      setCursor(rows[index < 0 ? (dir > 0 ? 0 : rows.length - 1) : (index + dir + rows.length) % rows.length].id)
      input.current?.focus({ preventScroll: true })
    } else if (event.key === 'Enter' && event.target === input.current) {
      event.preventDefault()
      select(rows.find(item => item.id === active)?.id || rows[0].id)
    }
  }}>
    <div className="quick-search">
      <input ref={input} placeholder="Search models..." aria-label="Search models" autoComplete="off" spellCheck={false}
        value={filter} onChange={event => { setFilter(event.target.value); setCursor('') }} />
      {filter && <IconButton title="Clear search" onClick={() => { setFilter(''); setCursor(''); input.current?.focus() }}><X size={16} /></IconButton>}
      <IconButton title="Connections and routing" onClick={configure}>
        {refreshing ? <RefreshCw size={17} className="rotate" /> : <Settings2 size={18} />}
      </IconButton>
    </div>
    <div className="quick-list" ref={list}>
      {rows.map((row, index) => <React.Fragment key={row.id}>
        {rows[index - 1]?.profile !== row.profile && <div className="quick-group">
          <span>{row.label}{!row.profile.key && ' · Key needed'}</span>
          <button type="button" onClick={() => manage(row.profile.id)}>Manage</button>
        </div>}
        <div className={'quick-row' + (active === row.id ? ' pointed' : '') +
          (rows[index - 1]?.profile === row.profile && rows[index - 1].pinned && !row.pinned ? ' after-pins' : '')}>
          <button type="button" className="quick-choice" title={row.label + ' / ' + row.item.id} aria-pressed={selected === row.id} onClick={() => select(row.id)}>
            <ModelIcon id={row.item.id} /><span>{modelTitle(row.item)}</span>
          </button>
          <button type="button" className="pin-model" title={(row.pinned ? 'Unpin ' : 'Pin ') + modelTitle(row.item)}
            aria-pressed={row.pinned} onClick={() => togglePin(row)}>
            <Pin size={18} fill={row.pinned ? 'currentColor' : 'none'} strokeWidth={1.7} />
          </button>
        </div>
      </React.Fragment>)}
      {!rows.length && <p role="status">{refreshing ? 'Loading models…' : query ? 'No matching models' : 'No enabled models'}</p>}
    </div>
    <button type="button" className="quick-note" onClick={configure}>Connections &amp; routing</button>
  </div>
}

export function ModelPicker({ connection, prefs, change, refreshing, error, refresh, configure, close, manage }: {
  connection: Profile; prefs: ModelPrefs; change: (value: ModelPrefs, activate?: boolean) => void; refreshing: boolean
  error: string; refresh: () => void; configure: () => void; close: () => void; manage: boolean
}) {
  const [all, setAll] = useState(manage || !prefs.model)
  const [filter, setFilter] = useState('')
  const [manual, setManual] = useState('')
  const [adding, setAdding] = useState(false)
  const models = allModels(prefs)
  const hidden = new Set(prefs.hidden)
  const enabled = models.filter(item => !hidden.has(item.id))
  const query = filter.trim().toLowerCase()
  const shown = (all ? models : enabled).filter(item => (item.id + ' ' + (item.name ?? '')).toLowerCase().includes(query))
  function toggle(ids: string[], checked: boolean) {
    const next = new Set(prefs.hidden)
    for (const id of ids) {
      if (checked) next.delete(id)
      else next.add(id)
    }
    change({ ...prefs, list: prefs.list.length ? prefs.list : models.filter(model => !prefs.manual.includes(model.id)), hidden: [...next] })
  }
  function select(id: string) {
    change({ ...prefs, model: id, hidden: prefs.hidden.filter(value => value !== id) }, true)
    close()
  }
  function add(event: FormEvent) {
    event.preventDefault()
    const id = manual.trim()
    if (!id || containsKey(id, connection.key)) return
    change({ ...prefs, manual: [...new Set([...prefs.manual, id])], model: id, hidden: prefs.hidden.filter(value => value !== id) }, true)
    setManual('')
    setFilter('')
    setAdding(false)
    setAll(false)
  }
  return <Modal title="Models" close={close}>
    <div className="model-browser">
      <div className="provider-summary">
        <button type="button" onClick={configure} title="Change provider or API key"><Boxes size={16} />{displayName(connection)}<ChevronDown size={14} /></button>
        <button type="button" disabled={refreshing || !connection.key} onClick={refresh}><RefreshCw size={15} className={refreshing ? 'rotate' : ''} />{refreshing ? 'Loading…' : 'Refresh'}</button>
      </div>
      <div className="model-tabs">
        <button type="button" aria-pressed={!all} onClick={() => setAll(false)}>Enabled <span>{enabled.length}</span></button>
        <button type="button" aria-pressed={all} onClick={() => setAll(true)}>All models <span>{models.length}</span></button>
      </div>
      <div className="history-filter"><Search size={16} />
        <input placeholder="Search models" aria-label="Search models" autoComplete="off" value={filter} onChange={event => setFilter(event.target.value)} />
        {filter && <IconButton title="Clear filter" onClick={() => setFilter('')}><X size={15} /></IconButton>}
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {all && <div className="bulk-actions">
        <span>{enabled.length} of {models.length} enabled</span>
        <button type="button" disabled={!shown.length} onClick={() => toggle(shown.map(item => item.id), true)}>{query ? 'Select matches' : 'Select all'}</button>
        <button type="button" disabled={!shown.length} onClick={() => toggle(shown.map(item => item.id), false)}>{query ? 'Clear matches' : 'Deselect all'}</button>
      </div>}
      <div className="model-list" aria-label="Available models" aria-busy={refreshing}>
        {shown.map(item => <div key={item.id} className={'model-entry' + (item.id === prefs.model ? ' current' : '')}>
          {all && <input type="checkbox" aria-label={'Enable ' + item.id} checked={!hidden.has(item.id)} onChange={event => toggle([item.id], event.target.checked)} />}
          <button type="button" title={'Use ' + item.id} onClick={() => select(item.id)}>
            <span>{item.name || item.id}{item.name && <small>{item.id}</small>}</span>
            {item.id === prefs.model && <Check size={17} />}
          </button>
          {prefs.manual.includes(item.id) && <IconButton title={'Remove custom model ' + item.id} onClick={() => {
            change({ ...prefs, model: prefs.model === item.id ? '' : prefs.model, manual: prefs.manual.filter(id => id !== item.id) })
          }}><X size={14} /></IconButton>}
        </div>)}
        {!shown.length && <p className="model-hint">{refreshing ? 'Loading the provider catalog…' : query ? 'No matching models.' : all ? 'Refresh the list or add a model ID below.' : 'Enable models in All models to see them here.'}</p>}
      </div>
      {adding && <form className="manual-entry" onSubmit={add}>
        <input autoFocus placeholder="Enter model ID" aria-label="Custom model ID" value={manual} onChange={event => setManual(event.target.value)} maxLength={512} />
        <button className="secondary-button" disabled={!manual.trim()} type="submit">Add &amp; use</button>
      </form>}
      <div className="modal-actions">
        <button type="button" className="add-manual" onClick={() => setAdding(!adding)}>{adding ? <X size={16} /> : <Plus size={16} />}{adding ? 'Cancel' : 'Add model ID'}</button>
        <button className="primary-button" type="button" onClick={close}>Done</button>
      </div>
    </div>
  </Modal>
}
