// Serialized into the opaque preview. No host DOM, cookies or screen access.
export async function capturePage(port: MessagePort) {
  try {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    const w = innerWidth, h = innerHeight
    if (!w || !h || w > 8192 || h > 8192 || w * h > 16777216) throw new Error()
    const copy = document.documentElement.cloneNode(true) as HTMLElement
    const original = document.querySelectorAll('canvas')
    copy.querySelectorAll('canvas').forEach((node, index) => {
      const canvas = original[index]
      const image = new Image()
      image.src = canvas.toDataURL('image/png')
      const style = getComputedStyle(canvas)
      for (const key of Array.from(style)) image.style.setProperty(key, style.getPropertyValue(key))
      node.replaceWith(image)
    })
    const fields = document.querySelectorAll('input,textarea,select')
    copy.querySelectorAll('input,textarea,select').forEach((field, i) => {
      const source = fields[i]
      if (source instanceof HTMLInputElement) {
        field.setAttribute('value', source.type === 'password' ? '' : source.value)
        field.toggleAttribute('checked', source.checked)
      } else if (source instanceof HTMLTextAreaElement) field.textContent = source.value
      else if (source instanceof HTMLSelectElement)
        field.querySelectorAll('option').forEach((item, j) => item.toggleAttribute('selected', source.options[j].selected))
    })
    copy.querySelectorAll('script,meta,link,iframe,object,embed').forEach(node => node.remove())
    // HTML propagates a body background to the whole viewport. SVG does not.
    const rootStyle = getComputedStyle(document.documentElement)
    if (rootStyle.display === 'block') copy.style.display = 'flow-root'
    const body = copy.querySelector('body')
    if (body && rootStyle.backgroundColor === 'rgba(0, 0, 0, 0)' && rootStyle.backgroundImage === 'none') {
      copy.style.background = getComputedStyle(document.body).background
      body.style.background = 'transparent'
    }
    copy.style.width = w + 'px'
    copy.style.height = h + 'px'
    if (scrollX || scrollY) copy.style.translate = -scrollX + 'px ' + -scrollY + 'px'
    const xml = new XMLSerializer().serializeToString(copy)
    if (xml.length > 32000000) throw new Error()
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h +
      '"><foreignObject width="100%" height="100%">' + xml + '</foreignObject></svg>'
    const picture = new Image()
    picture.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
    await picture.decode()
    const result = document.createElement('canvas')
    result.width = w
    result.height = h
    const ctx = result.getContext('2d')!
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, w, h)
    ctx.drawImage(picture, 0, 0)
    const png = await new Promise<Blob | null>(resolve => result.toBlob(resolve, 'image/png'))
    if (!png || png.size > 24000000) throw new Error()
    const data = await png.arrayBuffer()
    port.postMessage(data, [data])
  } catch { port.postMessage(null) }
  finally { port.close() }
}

export function validCapture(data: unknown, width: number, height: number) {
  if (!(data instanceof ArrayBuffer) || data.byteLength < 45 || data.byteLength > 24000000) return false
  const view = new DataView(data)
  return width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= 16777216 &&
    view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a &&
    view.getUint32(8) === 13 && view.getUint32(12) === 0x49484452 &&
    view.getUint32(16) === width && view.getUint32(20) === height
}

export function downloadCapture(frame: HTMLIFrameElement, control: MessagePort, token: string, path: string) {
  const { port1, port2 } = new MessageChannel()
  const width = frame.clientWidth, height = frame.clientHeight
  return new Promise<void>((resolve, reject) => {
    const finish = (error?: string) => {
      port1.close()
      clearTimeout(timeout)
      if (error) reject(new Error(error))
      else resolve()
    }
    const timeout = window.setTimeout(() => finish('Screenshot timed out. Wait for the page to load and try again.'), 8000)
    port1.onmessage = async ({ data }) => {
      port1.close()
      if (!frame.isConnected || !validCapture(data, width, height)) {
        finish('Unable to capture this page. Try a smaller preview or reload it.')
        return
      }
      try {
        // Decode and re-encode the sandbox response so only pixels are downloaded.
        const bitmap = await createImageBitmap(new Blob([data], { type: 'image/png' }))
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
        bitmap.close()
        const png = await new Promise<Blob | null>(done => canvas.toBlob(done))
        if (!png || !frame.isConnected) throw new Error()
        const link = frame.ownerDocument.createElement('a')
        link.download = (path.split('/').pop() || 'preview').replace(/\.html?$/i, '') + '.png'
        link.href = URL.createObjectURL(png)
        link.click()
        setTimeout(() => URL.revokeObjectURL(link.href), 30000)
        finish()
      } catch { finish('Screenshot unavailable for this preview.') }
    }
    control.postMessage({ preview: token, kind: 'capture' }, [port2])
  })
}
