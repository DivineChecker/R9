import { redact, isCredentialPath } from '../workspace/exports.ts'
import { binary, binaryOverhead, unpack } from '../workspace/content.ts'
import { cleanPath } from '../workspace/paths.ts'
import type { FilesMap } from '../store/types'

export const themes = ['paper', 'midnight', 'ocean'] as const
export type Theme = typeof themes[number]
export type ArtifactKind = 'pdf' | 'slides'
export type Chart = {
  type: 'chart'; style: 'bar' | 'line'; title: string; labels: string[]
  series: { name: string; values: number[] }[]
}
export type Block =
  | { type: 'heading'; text: string; level: 1 | 2 }
  | { type: 'paragraph'; text: string }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'image'; path: string; alt: string; caption: string }
  | Chart
export type PdfSpec = { title: string; blocks: Block[] }
export type SlidesSpec = { title: string; theme: Theme; slides: { title: string; blocks: Block[]; notes: string }[] }
export type Source = { title: string; url: string }
export type ImageAsset = { path: string; data: string; format: 'png' | 'jpeg'; width: number; height: number }

type CommonArtifact = { id: string; sources: Source[]; images: ImageAsset[] }
export type Artifact = CommonArtifact & ({ kind: 'pdf'; spec: PdfSpec } | { kind: 'slides'; spec: SlidesSpec })

const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an object in the document spec.')
  return value as Record<string, unknown>
}
const list = <T>(value: unknown, min: number, max: number, label: string, parse: (item: unknown) => T) => {
  if (!Array.isArray(value) || value.length < min || value.length > max) throw new Error(`Provide ${min}–${max} ${label}.`)
  return Array.from(value, parse)
}

function dimensions(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length >= 33 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a &&
      view.getUint32(8) === 13 && view.getUint32(12) === 0x49484452)
    return { format: 'png' as const, width: view.getUint32(16), height: view.getUint32(20) }
  if (bytes[0] !== 255 || bytes[1] !== 216) throw new Error('Use a PNG or JPEG workspace image.')
  let offset = 2
  while (offset + 4 < bytes.length && bytes[offset] === 255) {
    while (bytes[offset] === 255) offset++
    const marker = bytes[offset++]
    if (marker === 0xda || marker === 0xd9 || offset + 2 > bytes.length) break
    const size = view.getUint16(offset)
    if (size < 2 || offset + size > bytes.length) break
    if ([0xc0, 0xc1, 0xc2].includes(marker) && size >= 8)
      return { format: 'jpeg' as const, width: view.getUint16(offset + 5), height: view.getUint16(offset + 3) }
    offset += size
  }
  throw new Error('The JPEG has an unsupported or invalid header.')
}

export const imageURL = (image: ImageAsset) => 'data:image/' + image.format + ';base64,' + image.data
export const imageBytes = (image: ImageAsset) => Uint8Array.from(atob(image.data), ch => ch.charCodeAt(0))

export function safeSources(sources: Source[], keys: string[] = []) {
  const unique = new Map<string, Source>()
  for (const source of sources.slice(0, 32)) {
    try {
      if (typeof source?.url !== 'string' || source.url.length > 2000 || redact(source.url, keys) !== source.url) continue
      const url = new URL(source.url)
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port) continue
      url.hash = ''
      unique.set(url.href, { url: url.href, title: typeof source.title === 'string' ? redact(source.title, keys).trim().slice(0, 180) || url.hostname : url.hostname })
    } catch { /* Discard malformed source metadata. */ }
  }
  return [...unique.values()].slice(-16)
}

export function validateArtifact(kind: ArtifactKind, value: unknown, {
  id, sources, files, keys, previous,
}: { id: string; sources: Source[]; files: FilesMap; keys: string[]; previous?: Artifact }): Artifact {
  let chars = 0
  let blocks = 0
  let bytes = 0
  const images = new Map<string, ImageAsset>()
  const text = (value: unknown, max: number, label: string, optional = false) => {
    if (optional && value === undefined) return ''
    if (typeof value !== 'string' || value.length > max || (!optional && !value.trim()) ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(value))
      throw new Error(`Invalid ${label}. Use ${optional ? 'up to' : '1 to'} ${max} characters.`)
    const clean = value.replace(/\r\n?/g, '\n').trim().normalize('NFC')
    chars += clean.length
    if (chars > 45_000) throw new Error('Keep the document under 45,000 text characters.')
    if (redact(clean, keys) !== clean) throw new Error('Remove credential values from the document spec.')
    return clean
  }

  function image(pathValue: unknown): string {
    const path = cleanPath(pathValue)
    if (path !== pathValue || isCredentialPath(path) || redact(path, keys) !== path) throw new Error('Choose a safe PNG or JPEG path in the workspace.')
    if (images.has(path)) return path
    if (images.size >= 8) throw new Error('Use at most 8 distinct images in one export.')
    const saved = Object.hasOwn(files, path) ? files[path] : undefined
    const earlier = previous?.images.find(item => item.path === path)
    const data = saved === undefined ? earlier?.data : binary(saved) ? saved.slice(binaryOverhead) : undefined
    if (!data || data.length > 880_000) throw new Error('Each workspace image must be an existing PNG or JPEG under 650 KB.')
    const decoded = saved === undefined ? imageBytes(earlier!) : unpack(saved)
    if (typeof decoded === 'string') throw new Error('Choose a supported binary workspace image.')
    const raw = new TextDecoder().decode(decoded)
    if (redact(raw, keys) !== raw) throw new Error('Remove credential values from the workspace image before exporting it.')
    bytes += decoded.length
    if (decoded.length > 650_000 || bytes > 1_500_000) throw new Error('Images exceed the document size limit.')
    const info = dimensions(decoded)
    if (!info.width || !info.height || info.width > 4096 || info.height > 4096 || info.width * info.height > 6_000_000)
      throw new Error('Use images up to 4096 pixels on each side and 6 megapixels.')
    images.set(path, { path, data, ...info })
    return path
  }

  function block(value: unknown): Block {
    if (++blocks > 100) throw new Error('Use at most 100 content blocks in one export.')
    const b = record(value)
    switch (b.type) {
      case 'heading':
        if (b.level !== undefined && b.level !== 1 && b.level !== 2) throw new Error('Heading level must be 1 or 2.')
        return { type: b.type, text: text(b.text, 250, 'heading'), level: b.level === 2 ? 2 : 1 }
      case 'paragraph': return { type: b.type, text: text(b.text, 7000, 'paragraph') }
      case 'list':
        if (b.ordered !== undefined && typeof b.ordered !== 'boolean') throw new Error('List ordered must be a boolean.')
        return { type: b.type, ordered: b.ordered === true, items: list(b.items, 1, 50, 'list items', item => text(item, 1500, 'list item')) }
      case 'table': {
        const headers = list(b.headers, 1, 6, 'column headers', item => text(item, 90, 'column heading'))
        const rows = list(b.rows, 1, 100, 'table rows', row => list(row, headers.length, headers.length,
          'cells in every row', item => text(item, 900, 'table cell', true)))
        return { type: b.type, headers, rows }
      }
      case 'image': return { type: b.type, path: image(b.path), alt: text(b.alt, 220, 'image description'), caption: text(b.caption, 220, 'image caption', true) }
      case 'chart': {
        if (kind !== 'slides' || (b.style !== 'bar' && b.style !== 'line')) throw new Error('Use bar or line charts in slides.')
        const labels = list(b.labels, 2, 8, 'chart labels', item => text(item, 14, 'chart label'))
        const series = list(b.series, 1, 4, 'chart series', item => {
          const row = record(item)
          return { name: text(row.name, 24, 'series name'), values: list(row.values, labels.length, labels.length, 'values per series', number => {
            if (typeof number !== 'number' || !Number.isFinite(number) || Math.abs(number) > 1e12) throw new Error('Chart values must be finite numbers between −1 trillion and 1 trillion.')
            return number
          }) }
        })
        return { type: b.type, style: b.style, title: text(b.title, 80, 'chart title'), labels, series }
      }
      default: throw new Error('Use a heading, paragraph, list, table, image or supported chart block.')
    }
  }

  const input = record(value)
  const title = text(input.title, 170, 'document title')
  const refs = safeSources([...previous?.sources ?? [], ...sources], keys)
  if (kind === 'pdf') {
    const body = list(input.blocks, 1, 100, 'content blocks', block)
    return { kind, id, spec: { title, blocks: body }, images: [...images.values()], sources: refs }
  }
  const theme = input.theme ?? 'paper'
  if (!themes.includes(theme as Theme)) throw new Error('Choose the paper, midnight or ocean theme.')
  const slides = list(input.slides, 1, 35, 'slides', value => {
    const slide = record(value)
    return { title: text(slide.title, 130, 'slide title'), blocks: list(slide.blocks, 0, 50, 'slide blocks', block), notes: text(slide.notes, 4000, 'speaker notes', true) }
  })
  return { kind, id, spec: { title, theme: theme as Theme, slides }, images: [...images.values()], sources: refs }
}

export function artifactFilename(artifact: Artifact) {
  const safe = artifact.spec.title.replace(/[^\p{L}\p{M}\p{N} ._-]/gu, '').trim().replace(/^[. ]+|[. ]+$/g, '')
  return (Array.from(safe).slice(0, 85).join('') || 'rev9-document') + (artifact.kind === 'pdf' ? '.pdf' : '.pptx')
}
