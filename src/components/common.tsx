import { Braces, Code2, FileCode2, FileText, X } from 'lucide-react'
import React, { type ReactNode, useRef } from 'react'
import { languageOf } from '../workspace/paths'

export function FileIcon({ path, size = 15 }: { path: string; size?: number }) {
  const language = languageOf(path)
  if (language === 'json') return <Braces size={size} className="file-json" />
  if (language === 'markdown') return <FileText size={size} className="file-md" />
  if (language === 'javascript' || language === 'typescript') return <Code2 size={size} className="file-js" />
  if (language === 'python') return <FileCode2 size={size} className="file-py" />
  if (language === 'html') return <Code2 size={size} className="file-html" />
  return <FileText size={size} className="file-generic" />
}

export const IconButton = ({ title, onClick, children, className = '', disabled = false }: {
  title: string; onClick: () => void; children: ReactNode; className?: string; disabled?: boolean
}) => <button type="button" className={'icon-button ' + className} title={title} aria-label={title} onClick={onClick} disabled={disabled}>{children}</button>

export function RevMark() {
  return <span aria-hidden="true" className="rev-mark"><i /><i /><i /></span>
}

export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const labelId = React.useId()
  React.useLayoutEffect(() => {
    const element = dialog.current
    const focused = document.activeElement as HTMLElement | null
    element?.showModal()
    element?.querySelector<HTMLElement>('[autofocus], input, .secondary-button')?.focus()
    return () => { element?.close(); focused?.focus() }
  }, [])
  return <dialog ref={dialog} className="modal" aria-labelledby={labelId} onCancel={event => { event.preventDefault(); close() }} onClick={event => {
    if (event.target === dialog.current) {
      const rect = dialog.current.getBoundingClientRect()
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close()
    }
  }}>
    <div className="modal-head"><h2 id={labelId}>{title}</h2><IconButton title="Close dialog" onClick={close}><X size={18} /></IconButton></div>
    {children}
  </dialog>
}
