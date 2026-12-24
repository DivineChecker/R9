import { ArrowUp, FileText, Paperclip, X } from 'lucide-react'
import { useRef, useState } from 'react'

export type Mode = 'build' | 'ask'
type Props = { text: string; setText: (text: string) => void; files: File[]; setFiles: (files: File[]) => void; mode?: Mode; setMode?: (mode: Mode) => void; busy: boolean; placeholder: string; submit: () => void }

export function Composer({ text, setText, files, setFiles, mode, setMode, busy, placeholder, submit }: Props) {
  const picker = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const add = (list: FileList | null) => list && setFiles([...files, ...list].slice(0, 10))
  const ready = !!text.trim() && !busy
  return <form className={'chat-box' + (over ? ' st-drop' : '')} onSubmit={event => { event.preventDefault(); if (ready) submit() }}
    onDragOver={event => { event.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={event => { event.preventDefault(); setOver(false); add(event.dataTransfer.files) }}>
    {!!files.length && <div className="st-files">{files.map((file, i) => <span key={i}><FileText size={13} />{file.name}
      <button type="button" aria-label={'Remove ' + file.name} data-testid={'remove-attachment-' + i} onClick={() => setFiles(files.filter((_, n) => n !== i))}><X size={13} /></button></span>)}</div>}
    <textarea aria-label="Message" data-testid="composer-input" value={text} placeholder={placeholder} onChange={event => setText(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && matchMedia('(pointer: fine)').matches) { event.preventDefault(); if (ready) submit() } }} />
    <div className="chat-controls">
      <div className="chat-controls-start">
        <input ref={picker} type="file" multiple hidden data-testid="attachment-input" accept="image/png,image/jpeg,image/webp,image/gif,.pdf,.xlsx,.csv,.txt,.md,.json" onChange={event => { add(event.target.files); event.target.value = '' }} />
        <button type="button" className="icon-button" aria-label="Attach files" title="Attach images, PDFs or spreadsheets" data-testid="attach-button" onClick={() => picker.current?.click()}><Paperclip size={18} /></button>
        {mode && setMode && <div className="st-switch" role="group" aria-label="Message type">
          {(['build', 'ask'] as const).map(m => <button type="button" key={m} aria-pressed={mode === m} data-testid={`mode-${m}-button`} onClick={() => setMode(m)}>{m === 'build' ? 'Build' : 'Ask'}</button>)}
        </div>}
      </div>
      <button className="chat-submit" aria-label="Send" data-testid="composer-send-button" disabled={!ready}><ArrowUp size={20} /></button>
    </div>
  </form>
}
