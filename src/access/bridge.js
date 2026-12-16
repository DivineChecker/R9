// The installer sets studio to the exact URL origin of the user's deployment.
if (window === top && location.origin === studio) {
  window.addEventListener('message', async event => {
    const data = event.data
    if (event.origin !== studio || event.source !== window || data?.kind !== 'rev9-tab-request') return
    let result
    try { result = await (globalThis.browser ?? chrome).runtime.sendMessage(data.request) }
    catch { result = { error: 'Refresh Studio to reconnect the extension.' } }
    window.postMessage({ kind: 'rev9-tab-reply', nonce: data.nonce, result }, studio)
  })
}
