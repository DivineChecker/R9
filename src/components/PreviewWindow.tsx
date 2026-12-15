import { useEffect, useRef, useState } from 'react'

export function usePreviewWindow(notify: (message: string) => void, showPanel: () => void) {
  const [popup, setPopup] = useState<Window | null>(null)
  const active = useRef<Window | null>(null)
  useEffect(() => {
    const close = () => {
      const child = active.current
      active.current = null
      child?.close()
      if (child) setPopup(null)
    }
    window.addEventListener('pagehide', close)
    return () => {
      window.removeEventListener('pagehide', close)
      const child = active.current
      active.current = null
      child?.close()
    }
  }, [])
  function detach() {
    const child = window.open('', '_blank', 'popup,width=1200,height=820,resizable=yes')
    if (!child || child.closed) { notify('Allow pop-ups for this site to open a preview window.'); return }
    child.opener = null
    const doc = child.document
    doc.title = 'Preview · Rev9 Studio'
    const viewport = doc.createElement('meta')
    viewport.name = 'viewport'
    viewport.content = 'width=device-width, initial-scale=1'
    doc.head.append(viewport)
    // Only trusted Studio styles go into the host. Project markup stays in the nested sandbox.
    for (const sheet of document.head.querySelectorAll('link[rel="stylesheet"], style'))
      doc.head.append(sheet.cloneNode(true))
    doc.body.className = 'home-shell preview-window'
    active.current = child
    const restore = () => {
      if (active.current !== child) return
      active.current = null
      setPopup(null)
    }
    child.addEventListener('pagehide', restore, { once: true })
    setPopup(child)
  }
  useEffect(() => {
    if (!popup) return
    // Some browsers skip pagehide when a window is closed from the system menu.
    const timer = window.setInterval(() => {
      if (popup.closed && active.current === popup) { active.current = null; setPopup(null) }
    }, 500)
    return () => window.clearInterval(timer)
  }, [popup])
  function dock() {
    active.current = null
    setPopup(null)
    popup?.close()
    showPanel()
    window.focus()
  }
  return { popup, detach, dock }
}
