import { capturePage } from './capture'
import type { PreviewProject } from './project'

export type PreviewMode = 'interact' | 'select' | 'text'
export type Selection = { index: number | null; selector: string; text: string }
export type PreviewLevel = 'log' | 'info' | 'warn' | 'error' | 'debug'
export type FrameEvent =
  | { kind: 'console'; level: PreviewLevel; text: string }
  | { kind: 'selection'; selection: Selection }
  | { kind: 'ready' }

const levels = ['log', 'info', 'warn', 'error', 'debug']
export function frameEvent(data: unknown, token: string, count: number): FrameEvent | null {
  if (!data || typeof data !== 'object') return null
  const message = data as Record<string, unknown>
  if (message.preview !== token) return null
  if (message.kind === 'ready') return { kind: 'ready' }
  if (message.kind === 'console' && typeof message.level === 'string' && levels.includes(message.level) && typeof message.text === 'string')
    return { kind: 'console', level: message.level as PreviewLevel, text: message.text.slice(0, 2000) }
  if (message.kind !== 'selection' || typeof message.selector !== 'string' || !message.selector || typeof message.text !== 'string') return null
  const index = message.index
  return {
    kind: 'selection',
    selection: {
      index: typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 && index < count ? index : null,
      selector: message.selector.slice(0, 280), text: message.text.slice(0, 600),
    },
  }
}

export const previewCsp = [
  "default-src 'none'", "connect-src 'none'", "form-action 'none'", "base-uri 'none'",
  "script-src 'unsafe-inline' data:", "style-src 'unsafe-inline' data:",
  'img-src data: blob:', 'font-src data:', 'media-src data: blob:',
  "object-src 'none'", "worker-src 'none'", "webrtc 'block'",
].join('; ')

// This runs in the inner iframe. Keep it self-contained because the host
// serializes the function into the preview document.
function bridge(token: string, marker: string, mode: PreviewMode, capture: typeof capturePage) {
  const emit = parent.postMessage.bind(parent)
  const send = (data: object) => emit({ preview: token, ...data }, '*')
  const originalString = String
  const stringify = JSON.stringify
  let count = 0
  function describe(value: unknown) {
    try {
      if (value instanceof Error) return value.message
      if (typeof value === 'object' && value !== null) return stringify(value)?.slice(0, 1000) ?? originalString(value)
      return originalString(value).slice(0, 1000)
    } catch { return '[Unserializable value]' }
  }
  function print(level: string, args: unknown[]) {
    if (count++ >= 160) {
      if (count === 161) send({ kind: 'console', level: 'warn', text: 'Preview console limit reached. Reload the preview to collect more output.' })
      return
    }
    send({ kind: 'console', level, text: args.slice(0, 12).map(describe).join(' ').slice(0, 2000) })
  }

  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    const original = console[level].bind(console)
    console[level] = (...args) => { print(level, args); original(...args) }
  }
  console.assert = (condition, ...args) => { if (!condition) print('error', ['Assertion failed', ...args]) }
  addEventListener('error', (event: Event) => {
    if (event instanceof ErrorEvent) print('error', [event.message, event.lineno ? 'Line ' + event.lineno : ''])
    else if (event.target instanceof Element) print('error', ['Could not load <' + event.target.localName + '> resource.'])
  }, true)
  addEventListener('unhandledrejection', event => print('error', ['Unhandled rejection:', event.reason]))
  const violations = new Set<string>()
  addEventListener('securitypolicyviolation', event => {
    if (violations.has(event.effectiveDirective)) return
    violations.add(event.effectiveDirective)
    print('warn', ['Preview policy blocked ' + event.effectiveDirective + '.'])
  })
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection']) {
    if (name in window) Object.defineProperty(window, name, { value: undefined, configurable: false, writable: false })
  }

  let hovered: Element | null = null
  let selected: Element | null = null
  const hoverAttr = marker + '-hover'
  const selectAttr = marker + '-selected'
  function target(event: Event) {
    const first = event.composedPath()[0]
    return first instanceof Element && !['html', 'body', 'head'].includes(first.localName) ? first : null
  }
  function selectElement(element: Element) {
    const parts: string[] = []
    let item: Element | null = element
    while (item && item.localName !== 'html' && parts.length < 12) {
      const parentNode: Element | null = item.parentElement
      if (item.id && document.querySelectorAll('#' + CSS.escape(item.id)).length === 1) {
        parts.unshift('#' + CSS.escape(item.id))
        break
      }
      const tag = CSS.escape(item.localName)
      const peers = parentNode ? Array.from(parentNode.children).filter(child => child.localName === item!.localName) : []
      parts.unshift(peers.length > 1 ? tag + ':nth-of-type(' + (peers.indexOf(item) + 1) + ')' : tag)
      item = parentNode
    }
    const index = element.getAttribute(marker)
    send({ kind: 'selection', index: index === null ? null : Number(index), selector: parts.join(' > '),
      text: (element.textContent ?? '').trim().slice(0, 600) })
  }
  addEventListener('message', event => {
    if (event.source !== parent || event.origin !== 'null' || event.data?.preview !== token) return
    if (event.data.kind === 'capture' && event.ports[0]) { void capture(event.ports[0]); return }
    if (event.data.kind !== 'mode') return
    const next = event.data.mode
    if (!['interact', 'select', 'text'].includes(next)) return
    mode = next
    hovered?.removeAttribute(hoverAttr)
    hovered = null
    if (mode === 'interact') { selected?.removeAttribute(selectAttr); selected = null }
  })
  addEventListener('pointerover', event => {
    if (mode === 'interact' || !event.isTrusted) return
    hovered?.removeAttribute(hoverAttr)
    hovered = target(event)
    hovered?.setAttribute(hoverAttr, '')
  }, true)
  addEventListener('pointerout', () => { hovered?.removeAttribute(hoverAttr); hovered = null }, true)
  addEventListener('click', event => {
    if (mode !== 'interact') {
      event.preventDefault()
      event.stopImmediatePropagation()
      const item = event.isTrusted && target(event)
      if (!item) return
      selected?.removeAttribute(selectAttr)
      selected = item
      selected.setAttribute(selectAttr, '')
      selectElement(selected)
      return
    }
    const anchor = target(event)?.closest('a, area')
    const href = anchor?.getAttribute('href')
    if (href && !href.startsWith('#')) {
      event.preventDefault()
      print('info', ['Navigation outside this preview is disabled.'])
    }
  }, true)
  addEventListener('submit', event => event.preventDefault(), true)
  addEventListener('load', () => send({ kind: 'ready' }), { once: true })
}

// The outer page runs only this relay. Its frame-src also applies when
// the inner preview attempts to navigate its own frame.
function container(inner: string, token: string, host: string) {
  const frame = document.createElement('iframe')
  frame.title = 'Rendered workspace page'
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.referrerPolicy = 'no-referrer'
  let consoleCount = 0
  let selectionCount = 0
  addEventListener('message', event => {
    const data = event.data
    if (!data || data.preview !== token) return
    if (event.source === frame.contentWindow && event.origin === 'null' &&
      ['console', 'selection', 'ready'].includes(data.kind)) {
      if (data.kind === 'console') {
        if (++consoleCount > 165 || typeof data.text !== 'string' || typeof data.level !== 'string') return
        parent.postMessage({ preview: token, kind: 'console', level: data.level.slice(0, 12), text: data.text.slice(0, 2000) }, host)
      } else if (data.kind === 'selection') {
        if (++selectionCount > 500 || typeof data.selector !== 'string' || typeof data.text !== 'string') return
        parent.postMessage({ preview: token, kind: 'selection', index: typeof data.index === 'number' ? data.index : null,
          selector: data.selector.slice(0, 280), text: data.text.slice(0, 600) }, host)
      } else parent.postMessage({ preview: token, kind: 'ready' }, host)
    }
  })
  // The React owner can be in another window. Transfer a dedicated control
  // port to the trusted parent instead of accepting commands from the opener.
  const control = new MessageChannel()
  control.port1.onmessage = event => {
    const data = event.data
    if (data?.preview !== token) return
    if (data.kind === 'mode') frame.contentWindow?.postMessage(data, '*')
    if (data.kind === 'capture' && event.ports[0]) frame.contentWindow?.postMessage(data, '*', [event.ports[0]])
  }
  parent.postMessage({ preview: token, kind: 'control' }, host, [control.port2])
  let loads = 0
  frame.addEventListener('load', () => {
    if (++loads > 1) parent.postMessage({ preview: token, kind: 'console', level: 'warn',
      text: 'The preview frame attempted to navigate. Reload to restore the workspace page.' }, host)
  })
  frame.srcdoc = inner
  document.body.append(frame)
}

const scriptValue = (value: string) => JSON.stringify(value).replaceAll('<', '\\u003c')
const meta = (policy: string) => '<meta http-equiv="Content-Security-Policy" content="' + policy + '"><meta name="referrer" content="no-referrer"><meta http-equiv="x-dns-prefetch-control" content="off">'

export function previewDocument(project: PreviewProject, token: string, origin: string, mode: PreviewMode) {
  const marker = project.marker
  const code = '(' + bridge.toString() + ')(' + [token, marker, mode].map(scriptValue).join(',') + ',' + capturePage.toString() + ')'
  const rules = '<style>[' + marker + '-hover]{outline:2px dashed #2684ff!important;outline-offset:1px}[' +
    marker + '-selected]{outline:2px solid #2684ff!important;outline-offset:1px}</style>'
  const documentType = /^\s*<!doctype[^>]+>/i.exec(project.html)?.[0]
  const imports = Object.keys(project.imports).length ? '<script type="importmap">' +
    JSON.stringify({ imports: project.imports }).replaceAll('<', '\u003c') + '</script>' : ''
  const inner = (documentType ?? '<!doctype html>') + meta(previewCsp + "; frame-src 'none'") +
    imports + rules + '<script>' + code + '</script>' + project.html.slice(documentType?.length ?? 0)
  return '<!doctype html><head>' + meta(previewCsp + '; frame-src about:') +
    '<style>html,body,iframe{height:100%;width:100%;margin:0;border:0;display:block}html{background:white}</style></head><body>' +
    '<script>(' + container.toString() + ')(' + [inner, token, origin].map(scriptValue).join(',') + ')</script></body>'
}
