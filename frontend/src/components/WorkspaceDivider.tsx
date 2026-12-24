import { useLayoutEffect, useRef, useState } from 'react'
import { panelWidths } from '../preview/layout'

export function WorkspaceDivider() {
  const handle = useRef<HTMLDivElement>(null)
  const [wanted, setWanted] = useState<number>()
  const [total, setTotal] = useState(0)
  const { min, max, width } = panelWidths(total, wanted)
  useLayoutEffect(() => {
    const area = handle.current!.parentElement!.parentElement!
    const measure = () => setTotal(area.clientWidth)
    const observer = new ResizeObserver(measure)
    observer.observe(area)
    measure()
    return () => { observer.disconnect(); area.style.removeProperty('--panel-size') }
  }, [])
  useLayoutEffect(() => {
    handle.current!.parentElement!.parentElement!.style.setProperty('--panel-size', width + 'px')
  }, [width])

  return <div ref={handle} className="workspace-divider" role="separator" aria-orientation="vertical"
    aria-controls="workspace-panel" aria-label="Resize workspace" tabIndex={0}
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={width} aria-valuetext={width + ' pixels'}
    title="Drag or use arrow keys to resize. Double-click to reset."
    onPointerDown={event => {
      if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId)
    }}
    onPointerMove={event => {
      const node = event.currentTarget
      if (node.hasPointerCapture(event.pointerId))
        setWanted(panelWidths(total, node.parentElement!.parentElement!.getBoundingClientRect().right - event.clientX).width)
    }}
    onDoubleClick={() => setWanted(undefined)}
    onKeyDown={event => {
      const step = event.shiftKey ? 80 : 16
      if (event.key === 'ArrowLeft') setWanted(Math.min(max, width + step))
      else if (event.key === 'ArrowRight') setWanted(Math.max(min, width - step))
      else if (event.key === 'Home') setWanted(min)
      else if (event.key === 'End') setWanted(max)
      else if (event.key === 'Enter') setWanted(undefined)
      else return
      event.preventDefault()
    }} />
}
