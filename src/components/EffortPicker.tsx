import { ChevronRight, RotateCcw, Zap } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { Effort } from '../agent/types'
import { thinkingLevels } from '../providers/thinking'

const manual = thinkingLevels.slice(1)

export function EffortPicker({ value, change, model, chooseModel, disabled }: {
  value?: Effort; change: (value: Effort) => void; model: string; chooseModel: () => void; disabled: boolean
}) {
  const id = useId()
  const anchor = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const slider = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const index = manual.findIndex(item => item.value === value)
  const level = manual[index] ?? thinkingLevels[0]
  const automatic = index < 0

  useLayoutEffect(() => {
    if (!open) return
    const button = anchor.current!
    const popup = panel.current!
    if (disabled) { popup.hidePopover(); return }
    function place() {
      const rect = button.getBoundingClientRect()
      const viewport = window.visualViewport
      const top = viewport?.offsetTop ?? 0
      const bottom = top + (viewport?.height ?? innerHeight)
      const width = popup.offsetWidth
      const height = popup.offsetHeight
      const above = rect.top - height - 10
      const left = rect.right - width
      popup.style.left = Math.max(10, Math.min(innerWidth - width - 10, left)) + 'px'
      popup.style.top = Math.max(top + 6, Math.min(bottom - height - 6, above >= top + 6 ? above : rect.bottom + 10)) + 'px'
    }
    place()
    slider.current?.focus({ preventScroll: true })
    const observer = new ResizeObserver(place)
    observer.observe(button)
    observer.observe(popup)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    window.visualViewport?.addEventListener('resize', place)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      window.visualViewport?.removeEventListener('resize', place)
    }
  }, [open, disabled])

  function select(position: number) {
    const next = manual[position]
    if (!disabled && next && next.value !== value) change(next.value)
  }

  return <>
    <button ref={anchor} type="button" className="thinking-picker" popoverTarget={id} aria-haspopup="dialog"
      aria-label={'Thinking effort: ' + level.label} title={level.hint} disabled={disabled}>
      {automatic || open ? 'Select effort' : level.label}
    </button>
    <div ref={panel} id={id} popover="auto" role="dialog" aria-label="Thinking effort" className="effort-popover"
      onToggle={event => setOpen(event.newState === 'open')}
      onBlur={event => {
        if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== anchor.current)
          event.currentTarget.hidePopover()
      }}>
      <div className="effort-heading">
        <button type="button" aria-label="Set low effort" title="Low effort" onClick={() => select(0)}><Zap size={18} /></button>
        <div>
          <div aria-live="polite" title={level.hint}>{level.label}</div>
          <button type="button" className="effort-model" title={model} onClick={() => { panel.current?.hidePopover(); chooseModel() }}>
            <span>{model}</span><ChevronRight size={13} />
          </button>
        </div>
        <button type="button" aria-label="Reset effort to Auto" title="Reset to Auto" onClick={() => change('auto')}><RotateCcw size={18} /></button>
      </div>
      <div className="effort-scale" data-auto={automatic}>
        <div className="effort-track" aria-hidden="true">
          <div className="effort-fill" style={{ width: Math.max(0, index) * 100 / (manual.length - 1) + '%' }} />
          {manual.map(item => <i key={item.value} />)}
        </div>
        <input ref={slider} type="range" min={0} max={manual.length - 1} step={1} value={automatic ? 1 : index}
          aria-label="Thinking effort" aria-valuetext={level.label + ' — ' + level.hint}
          onChange={event => select(event.currentTarget.valueAsNumber)}
          onClick={event => select(event.currentTarget.valueAsNumber)}
          onKeyDown={event => {
            if (event.key === 'Enter') { event.preventDefault(); panel.current?.hidePopover(); anchor.current?.focus() }
            if (event.key === ' ') { event.preventDefault(); select(event.currentTarget.valueAsNumber) }
          }} />
      </div>
    </div>
  </>
}
