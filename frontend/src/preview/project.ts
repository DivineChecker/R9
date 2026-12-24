import { javascriptLanguage } from '@codemirror/lang-javascript'
import { htmlLanguage } from '@codemirror/lang-html'
import { threeImports, type ThreeSources } from './three'
import type { FilesMap } from '../store/types'
import { binary, unpack } from '../workspace/content'
import { cleanPath } from '../workspace/paths'

const projectOrigin = 'https://workspace.invalid'
export const MAX_PREVIEW_BYTES = 4_000_000
const MAX_ELEMENTS = 3000

export type SourceElement = { line: number; tag: string; text?: { from: number; to: number } }
export type PreviewProject = { html: string; source: string; elements: SourceElement[]; warnings: string[]; marker: string; imports: Record<string, string> }
type Patch = { from: number; to: number; value: string }

export function localAsset(entry: string, reference: string) {
  const trimmed = reference.trim()
  if (!trimmed || /^([a-z][a-z\d+.-]*:|\/\/|#)|[\\\u0000-\u001f]/i.test(trimmed)) return null
  try {
    const base = projectOrigin + '/' + entry.split('/').map(encodeURIComponent).join('/')
    const url = new URL(trimmed, base)
    if (url.origin !== projectOrigin) return null
    const path = url.pathname.slice(1).split('/').map(part => {
      const decoded = decodeURIComponent(part)
      if (decoded.includes('/')) throw new Error('Invalid path')
      return decoded
    }).join('/')
    return cleanPath(path)
  } catch { return null }
}

export { htmlEntries } from './entries'

export const escapeText = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
export const escapeAttribute = (text: string) => escapeText(text).replaceAll('"', '&quot;')
const mime: Record<string, string> = {
  png: 'image/png', jpeg: 'image/jpeg', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', svg: 'image/svg+xml', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2',
}

function asData(type: string, content: string | Uint8Array) {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content
  let encoded = ''
  for (let i = 0; i < bytes.length; i += 24_576) encoded += btoa(String.fromCharCode(...bytes.subarray(i, i + 24_576)))
  return 'data:' + type + ';base64,' + encoded
}

export function buildPreview(entry: string, files: FilesMap, marker: string, bundled: ThreeSources = {}): PreviewProject {
  const source = files[entry]
  if (!Object.hasOwn(files, entry) || !/\.html?$/i.test(entry) || binary(source)) throw new Error('Choose a workspace HTML file.')
  let size = new TextEncoder().encode(source).length
  if (size > MAX_PREVIEW_BYTES) throw new Error('This HTML file exceeds the preview limit.')
  const patches: Patch[] = []
  const elements: SourceElement[] = []
  const warnings: string[] = []
  const included = new Map<string, string>()
  const imports: Record<string, string> = Object.create(null)
  const queuedModules = new Set<string>()
  const moduleURL = (path: string) => projectOrigin + '/' + path.split('/').map(encodeURIComponent).join('/')
  const warn = (message: string) => { if (warnings.length < 25 && !warnings.includes(message)) warnings.push(message) }
  const resolveThree = threeImports(bundled, imports, warn)
  const add = (from: number, to: number, value: string) => patches.push({ from, to, value })
  function asset(from: string, ref: string, type: string, transform?: (text: string, path: string) => string): string | null {
    const filename = localAsset(from, ref)
    if (!filename || !Object.hasOwn(files, filename)) return null
    const cacheKey = type + ':' + filename
    if (included.has(cacheKey)) return included.get(cacheKey)!
    const file = files[filename]
    if (size + file.length > MAX_PREVIEW_BYTES) throw new Error('The workspace assets for this page exceed the preview limit.')
    let contents = unpack(file)
    if (transform) {
      if (typeof contents !== 'string') return null
      contents = transform(contents, filename)
    }
    const data = asData(type, contents)
    size += data.length
    if (size > MAX_PREVIEW_BYTES) throw new Error('The workspace assets for this page exceed the preview limit.')
    included.set(cacheKey, data)
    return data
  }
  function css(sourceText: string, from: string) {
    return sourceText.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)'"]+))\s*\)/gi, (original, double, single, bare) => {
      const reference = double ?? single ?? bare
      const path = localAsset(from, reference)
      const type = path && mime[path.split('.').at(-1)?.toLowerCase() ?? '']
      const uri = type && asset(from, reference, type)
      return uri ? 'url("' + uri + '")' : original
    })
  }
  function moduleSource(code: string, from: string) {
    const rewritten: Patch[] = []
    javascriptLanguage.parser.parse(code).iterate({
      enter(node) {
        if (!['ImportDeclaration', 'ExportDeclaration', 'DynamicImport'].includes(node.name)) return
        const name = node.node.getChild('String')
        if (!name) return
        const specifier = code.slice(name.from + 1, name.to - 1)
        const dependency = resolveThree(specifier)
        if (dependency) {
          if (specifier !== dependency) rewritten.push({ from: name.from, to: name.to, value: JSON.stringify(dependency) })
          return
        }
        if (!/^(\.\.?\/|\/(?!\/))/.test(specifier)) return
        const path = localAsset(from, specifier)
        if (!path || !/\.m?js$/i.test(path) || !Object.hasOwn(files, path) || binary(files[path])) return
        queuedModules.add(path)
        rewritten.push({ from: name.from, to: name.to, value: JSON.stringify(moduleURL(path)) })
      },
    })
    for (const patch of rewritten.reverse()) code = code.slice(0, patch.from) + patch.value + code.slice(patch.to)
    return code
  }
  const lineStarts = [0]
  for (let i = 0; i < source.length; i++) if (source[i] === '\n') lineStarts.push(i + 1)
  function lineAt(offset: number) {
    let low = 0
    let high = lineStarts.length
    while (low + 1 < high) {
      const mid = (low + high) >>> 1
      if (lineStarts[mid] <= offset) low = mid
      else high = mid
    }
    return low + 1
  }
  htmlLanguage.parser.parse(source).iterate({
    enter(node) {
      if (node.name === 'Script') {
        const open = node.node.parent?.getChild('OpenTag')
        const type = open?.getChildren('Attribute').find(attr => {
          const name = attr.getChild('AttributeName')
          return name && source.slice(name.from, name.to).toLowerCase() === 'type'
        })
        if (type && /^type\s*=\s*(["']?)module\1$/i.test(source.slice(type.from, type.to))) {
          const original = source.slice(node.from, node.to)
          const compiled = moduleSource(original, entry)
          if (compiled !== original) add(node.from, node.to, compiled)
        }
      }
      if (node.name === 'Style') {
        const text = source.slice(node.from, node.to)
        const compiled = css(text, entry)
        if (compiled !== text) add(node.from, node.to, compiled)
      }
      if (node.name !== 'Element') return
      const element = node.node
      const open = element.getChild('OpenTag') ?? element.getChild('SelfClosingTag')
      const name = open?.getChild('TagName')
      if (!open || !name) return
      const tag = source.slice(name.from, name.to).toLowerCase()
      const attrs = new Map(open.getChildren('Attribute').map(attr => {
        const key = attr.getChild('AttributeName')
        const value = attr.getChild('AttributeValue') ?? attr.getChild('UnquotedAttributeValue')
        return [key ? source.slice(key.from, key.to).toLowerCase() : '',
          { attr, value: value ? source.slice(value.from, value.to).replace(/^(['"])([\s\S]*)\1$/, '$2') : '' }] as const
      }))
      if (['base', 'iframe', 'frame', 'frameset', 'portal', 'fencedframe', 'object', 'embed'].includes(tag) ||
          (tag === 'meta' && attrs.has('http-equiv')) || (tag === 'link' && attrs.get('rel')?.value.toLowerCase() !== 'stylesheet')) {
        add(node.from, node.to, '')
        return false
      }
      const ref = tag === 'link' ? attrs.get('href') : tag === 'script' ? attrs.get('src') : null
      if (tag === 'script' && attrs.get('type')?.value.toLowerCase() === 'importmap') {
        add(node.from, node.to, '')
        const map = source.slice(open.to, element.getChild('CloseTag')?.from ?? node.to)
        try {
          const names = Object.keys(JSON.parse(map)?.imports ?? {})
          if (names.some(name => !['three', 'three/addons/', 'three/examples/jsm/'].includes(name)))
            warn('Custom import maps are disabled. Preview supports local modules and bundled Three.js.')
        } catch { warn('Skipped invalid import map.') }
        return false
      }
      if (ref) {
        const cssLink = tag === 'link'
        const module = !cssLink && attrs.get('type')?.value.toLowerCase() === 'module'
        const filename = localAsset(entry, ref.value)
        if (module && filename && Object.hasOwn(files, filename) && !binary(files[filename])) {
          queuedModules.add(filename)
          const alias = JSON.stringify(moduleURL(filename))
          const asyncAttribute = attrs.has('async') ? ' async' : ''
          add(node.from, node.to, '<script type="module"' + asyncAttribute + '>import ' + alias + '</script>')
          return false
        }
        const type = cssLink ? 'text/css;charset=utf-8' : 'text/javascript;charset=utf-8'
        const data = asset(entry, ref.value, type, cssLink ? css : text => text)
        if (!data) {
          warn('Skipped unavailable ' + (cssLink ? 'stylesheet' : 'script') + ' at line ' + lineAt(ref.attr.from) + '.')
          add(node.from, node.to, '')
          return false
        }
        add(ref.attr.from, ref.attr.to, (cssLink ? 'href' : 'src') + '="' + data + '"')
        for (const key of ['integrity', 'crossorigin']) {
          const unused = attrs.get(key)
          if (unused) add(unused.attr.from, unused.attr.to, '')
        }
      }
      for (const key of ['ping', 'srcset', 'attributionsrc']) {
        const attr = attrs.get(key)
        if (attr) add(attr.attr.from, attr.attr.to, '')
      }
      if (tag === 'img') {
        const attr = attrs.get('src')
        const path = attr && localAsset(entry, attr.value)
        const type = path && mime[path.split('.').at(-1)?.toLowerCase() ?? '']
        const data = type && attr && asset(entry, attr.value, type)
        if (data && attr) add(attr.attr.from, attr.attr.to, 'src="' + data + '"')
      }
      const end = open.getChild('EndTag') ?? open.getChild('SelfCloseEndTag')
      const excluded = ['html', 'head', 'body', 'title', 'link', 'meta', 'style', 'script', 'template', 'textarea', 'noscript']
      if (!end || elements.length >= MAX_ELEMENTS || excluded.includes(tag)) return
      const close = element.getChild('CloseTag')
      let text: SourceElement['text']
      if (close && !element.getChild('Element') && element.getChild('Text') &&
        /^[^<>]+$/.test(source.slice(open.to, close.from))) text = { from: open.to, to: close.from }
      add(end.from, end.from, ' ' + marker + '="' + elements.length + '"')
      elements.push({ line: lineAt(name.from), tag, text })
    },
  })
  for (const path of queuedModules) {
    const source = files[path]
    if (size + source.length > MAX_PREVIEW_BYTES) throw new Error('The workspace modules exceed the preview limit.')
    const compiled = asData('text/javascript;charset=utf-8', moduleSource(source, path))
    size += compiled.length
    if (size > MAX_PREVIEW_BYTES) throw new Error('The workspace modules exceed the preview limit.')
    imports[moduleURL(path)] = compiled
  }
  let html = ''
  let position = 0
  for (const patch of patches.sort((a, b) => a.from - b.from)) {
    if (patch.from < position) continue
    html += source.slice(position, patch.from) + patch.value
    position = patch.to
    if (html.length > MAX_PREVIEW_BYTES) throw new Error('The generated preview exceeds the size limit.')
  }
  html += source.slice(position)
  if (html.length > MAX_PREVIEW_BYTES) throw new Error('The generated preview exceeds the size limit.')
  return { html, source, elements, warnings, marker, imports }
}

export function replacePreviewText(source: string, range: NonNullable<SourceElement['text']>, value: string) {
  const original = source.slice(range.from, range.to)
  const leading = original.match(/^\s*/)?.[0] ?? ''
  const trailing = original.trim() ? original.match(/\s*$/)?.[0] ?? '' : ''
  return source.slice(0, range.from) + leading + escapeText(value.trim()) + trailing + source.slice(range.to)
}
