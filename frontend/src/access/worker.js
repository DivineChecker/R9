const api = globalThis.browser ?? chrome
// No global website permission. A click on the extension grants activeTab.
async function disconnect() {
  const previous = (await api.storage.session.get('target')).target
  await api.storage.session.remove('target')
  if (previous) await api.action.setBadgeText({ tabId: previous.tab, text: '' }).catch(() => {})
}
api.action.onClicked.addListener(async tab => {
  const old = (await api.storage.session.get('target')).target
  await disconnect()
  if (tab.id === old?.tab || !/^https?:\/\//.test(tab.url)) return
  const origin = new URL(tab.url).origin
  if (origin === studio || tab.incognito) return
  const target = { tab: tab.id, origin, id: crypto.randomUUID(), expires: Date.now() + 30 * 60_000 }
  await api.storage.session.set({ target })
  await api.action.setBadgeText({ tabId: tab.id, text: 'ON' })
})
api.tabs.onRemoved.addListener(async tab => {
  if ((await api.storage.session.get('target')).target?.tab === tab) await disconnect()
})

// Serialized by api.scripting into the isolated world of the top frame.
// Keep references in that document. Never evaluate a selector or code from a model.
function interact(origin, request) {
  if (location.origin !== origin || window !== top) throw Error('Different website')
  const sensitive = /password|passcode|secret|token|credit.card|card.number|cvv|cvc|one.time|otp|2fa|verification.code|api.key|private.key|cc-/i
  function info(el) {
    if (!el.isConnected || el.matches(':disabled,[aria-disabled=true]') || el.closest('[inert],[aria-hidden=true]') ||
        el.getClientRects().length === 0 || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null
    const label = (el.getAttribute('aria-label') || el.labels?.[0]?.innerText || el.placeholder || el.innerText || el.title || el.name || '').replace(/\s+/g, ' ').trim().slice(0, 120)
    if (el.closest('form')?.querySelector('input[type=password], input[autocomplete^="cc-"]') ||
        sensitive.test([label, el.name, el.id, el.autocomplete].join(' '))) return null
    if (el.matches('input') && !['text','search','url','email','tel','number','checkbox','radio','button','submit'].includes(el.type)) return null
    if (el.matches('a') && (el.hasAttribute('download') || !/^https?:$/.test(el.protocol) || el.origin !== origin)) return null
    const kind = el.matches('select') ? 'select' : el.matches('textarea,input') &&
      !['checkbox','radio','submit','button'].includes(el.type) ? 'fill' : 'click'
    return { kind, label: label || el.localName, options: kind === 'select' ?
      Array.from(el.options).slice(0, 30).map(option => option.label.slice(0, 70)) : undefined }
  }
  if (request.action === 'inspect') {
    let skip = Math.max(0, Math.min(2000, Number(request.controlOffset) || 0))
    let scanned = 0
    const refs = new Map()
    const controls = []
    const snapshot = crypto.randomUUID()
    for (const el of document.querySelectorAll('a[href],button,input,textarea,select,[role=button],[role=tab]')) {
      if (++scanned > 4000) break
      const detail = info(el)
      if (!detail) continue
      if (skip > 0) { skip--; continue }
      const ref = controls.length + 1
      refs.set(ref, { el, detail, href: el.href })
      controls.push({ ref, ...detail })
      if (controls.length >= 70) break
    }
    globalThis.rev9Page = { refs, snapshot, url: location.href }
    const text = []
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    let size = 0, visited = 0
    while (walker.nextNode() && size < 24000 && ++visited < 12000) {
      const node = walker.currentNode
      const parent = node.parentElement
      if (!parent || parent.closest('script,style,noscript,input,textarea,select,[contenteditable],[hidden],[aria-hidden=true]') ||
          !parent.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue
      const line = node.textContent.trim().slice(0, 4000)
      if (line) { text.push(line); size += line.length + 1 }
    }
    const offset = Math.min(18000, Math.max(0, Number(request.offset) || 0))
    return { snapshot, title: document.title.slice(0, 160), text: text.join('\n').slice(offset, offset + 6000), controls }
  }
  const page = globalThis.rev9Page
  if (!page || request.snapshot !== page.snapshot || page.url !== location.href) throw Error('Page changed')
  delete globalThis.rev9Page
  if (request.action === 'navigate') {
    const url = new URL(request.value, origin)
    if (url.origin !== origin || url.username || url.password || url.href !== origin + request.value) throw Error('Different website')
    location.assign(url.href)
    return { done: true }
  }
  if (request.action === 'scroll') {
    window.scrollBy(0, innerHeight * (request.value === 'up' ? -0.8 : 0.8))
    return { done: true }
  }
  const saved = page.refs.get(request.ref)
  if (!saved || saved.detail.kind !== request.action || saved.href !== saved.el.href ||
      JSON.stringify(info(saved.el)) !== JSON.stringify(saved.detail)) throw Error('Control changed')
  const el = saved.el
  if (request.action === 'click') el.click()
  else {
    const value = request.value
    if (typeof value !== 'string' || value.length > 1600) throw Error('Invalid value')
    if (request.action === 'select') {
      const index = saved.detail.options.indexOf(value)
      if (index < 0 || el.options[index].disabled) throw Error('Invalid option')
      el.selectedIndex = index
    } else {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
    }
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }
  return { done: true }
}

async function handle(request) {
  const { target } = await api.storage.session.get('target')
  if (!target || Date.now() >= target.expires) {
    if (target) await disconnect()
    return { error: 'Open a site and click the Rev9 extension to share its tab.' }
  }
  if (request.action === 'status') return { origin: target.origin, id: target.id }
  if (request.id !== target.id) return { error: 'The shared tab changed. Reconnect in Studio.' }
  if (request.action === 'disconnect') { await disconnect(); return { done: true } }
  if (!['inspect','click','fill','select','scroll','navigate'].includes(request.action)) return { error: 'Unknown action.' }
  const [frame] = await api.scripting.executeScript({
    target: { tabId: target.tab }, world: 'ISOLATED', func: interact, args: [target.origin, request],
  })
  if (!frame?.result) throw Error('Page unavailable')
  return frame.result
}
api.runtime.onMessage.addListener((request, sender, respond) => {
  if (sender.id !== api.runtime.id || sender.frameId !== 0 || (sender.origin ?? (sender.url && new URL(sender.url).origin)) !== studio) return false
  handle(request).then(respond, () => respond({ error: 'Page changed or action unavailable. Check the tab before trying again.' }))
  return true
})
