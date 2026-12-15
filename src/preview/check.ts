import { uid } from '../shared'
import type { FilesMap } from '../store/types'
import { frameEvent, previewDocument } from './frame'
import { buildPreview } from './project'

// Run the real preview compiler and bridge even when the panel is closed.
// A load signal alone does not rule out module, promise or first-frame errors.
export async function checkPreview(path: string, files: FilesMap, signal: AbortSignal) {
  const { threeSources } = await import('./threeSources')
  signal.throwIfAborted()
  const token = uid()
  const project = buildPreview(path, files, 'data-rev9-' + token.replaceAll('-', ''), threeSources)
  const skipped = project.warnings.find(message => message.startsWith('Skipped'))
  if (skipped) throw new Error(skipped)
  const frame = document.createElement('iframe')
  frame.title = 'Isolated preview check'
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.setAttribute('inert', '')
  frame.referrerPolicy = 'no-referrer'
  frame.allow = "camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; payment 'none'; usb 'none'; serial 'none'"
  frame.style.cssText = 'position:fixed;left:-12000px;top:0;width:1024px;height:768px;pointer-events:none'
  frame.srcdoc = previewDocument(project, token, window.location.origin, 'interact')
  await new Promise<void>((resolve, reject) => {
    let settled = false
    let grace: number | undefined
    const timeout = window.setTimeout(() => finish(new Error('Preview startup timed out.')), 8000)
    function finish(error?: Error) {
      if (settled) return
      settled = true
      window.clearTimeout(timeout)
      window.clearTimeout(grace)
      window.removeEventListener('message', receive)
      signal.removeEventListener('abort', cancel)
      frame.remove()
      if (error) reject(error)
      else resolve()
    }
    function cancel() { finish(new Error('Verification cancelled.')) }
    function receive(event: MessageEvent) {
      if (event.source !== frame.contentWindow || event.origin !== 'null') return
      const packet = frameEvent(event.data, token, project.elements.length)
      if (packet?.kind === 'ready' && grace === undefined) grace = window.setTimeout(() => finish(), 1200)
      if (packet?.kind === 'console' && (packet.level === 'error' ||
        (packet.level === 'warn' && /^(Preview policy blocked|The preview frame attempted|Preview console limit)/.test(packet.text))))
        finish(new Error(packet.text || 'Preview reported an error.'))
    }
    window.addEventListener('message', receive)
    signal.addEventListener('abort', cancel, { once: true })
    try { document.body.append(frame) } catch { finish(new Error('Could not start the isolated preview.')) }
  })
}
