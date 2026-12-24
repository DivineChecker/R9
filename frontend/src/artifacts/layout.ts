import type { Typography } from './fonts.ts'
import type { Artifact, Block, Chart, ImageAsset, Theme } from './spec.ts'

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

export const palettes = {
  paper: { background: 'FFFFFF', ink: '202938', accent: '1D4ED8', muted: '4D6077', fill: 'E9F0FF', border: 'CBD5E1' },
  midnight: { background: '152239', ink: 'F6F8FD', accent: '8EC5FF', muted: 'C9D6EA', fill: '263B5C', border: '4D6180' },
  ocean: { background: 'F2FCFA', ink: '133843', accent: '007B72', muted: '355D67', fill: 'D7F4EE', border: '8BC9C5' },
} satisfies Record<Theme, Record<string, string>>
export const chartColors = ['2583DD', '05A281', 'DB7E29', '9B72D9']

export type TextLine = {
  type: 'text'; x: number; y: number; text: string; size: number; lineHeight: number; bold: boolean
  color: 'ink' | 'accent' | 'muted'; url?: string
}
export type TableRow = { lines: string[][]; height: number; header: boolean }
export type TableBox = {
  type: 'table'; x: number; y: number; width: number; rows: TableRow[]
  fontSize: number; lineHeight: number; padding: number
}
export type ImageBox = { type: 'image'; x: number; y: number; width: number; height: number; asset: ImageAsset; alt: string }
export type ChartBox = { type: 'chart'; x: number; y: number; width: number; height: number; data: Chart }
export type Page = { title: string; notes: string; items: (TextLine | TableBox | ImageBox | ChartBox)[] }
export type Layout = { width: number; height: number; pages: Page[]; theme: Theme }

export function wrap(text: string, width: number, measure: (value: string) => number) {
  const lines: string[] = []
  for (const paragraph of text.replace(/\t/g, '    ').split('\n')) {
    let line = ''
    for (const word of paragraph.trim().split(/\s+/u)) {
      const next = line ? line + ' ' + word : word
      if (measure(next) <= width) {
        line = next
        continue
      }
      if (line) lines.push(line)
      line = word
      if (measure(word) <= width) continue
      line = ''
      for (const { segment } of graphemes.segment(word)) {
        if (measure(segment) > width) throw new Error('A character does not fit in the available width.')
        if (line && measure(line + segment) > width) { lines.push(line); line = '' }
        line += segment
      }
    }
    lines.push(line)
  }
  return lines
}

export function planLayout(artifact: Artifact, type: Typography): Layout {
  const deck = artifact.kind === 'slides'
  const width = deck ? 960 : 595.28
  const height = deck ? 540 : 841.89
  const margin = 48
  const bottom = height - (deck ? 46 : 55)
  const measureWidth = width - 2 * margin
  const bodySize = deck ? 19 : 11.5
  const tableSize = deck ? 14 : 10
  const lineHeight = (size: number) => size * 1.44
  const pages: Page[] = []
  let page: Page
  let cursor = margin
  let logicalTitle = ''
  const wrapped = (text: string, size: number, bold: boolean, width: number) =>
    wrap(text, width * (deck ? 0.88 : 0.985), value => type.measure(value, size, bold))

  function pushText(text: string, size: number, bold: boolean, x: number, color: TextLine['color'], url?: string) {
    page.items.push({ type: 'text', text, x, y: cursor, size, lineHeight: lineHeight(size), bold, color, url })
    cursor += lineHeight(size)
  }

  function pageBreak(title = logicalTitle, notes = '', continuation = true) {
    if (pages.length >= (deck ? 80 : 96)) throw new Error('This export spans too many pages. Shorten its content.')
    page = { title, notes, items: [] }
    pages.push(page)
    cursor = margin
    if (deck) {
      const heading = title + (continuation ? ' (continued)' : '')
      for (const line of wrapped(heading, 32, true, measureWidth)) pushText(line, 32, true, margin, 'accent')
      cursor += 12
    }
  }

  function ensure(size: number) {
    if (cursor + size > bottom) pageBreak()
    if (cursor + size > bottom + 0.01) throw new Error('Content cannot fit on the current page or slide.')
  }

  function flowing(text: string, size = bodySize, bold = false, color: TextLine['color'] = 'ink', inset = 0, url?: string) {
    for (const line of wrapped(text, size, bold, measureWidth - inset)) {
      ensure(lineHeight(size))
      pushText(line, size, bold, margin + inset, color, url)
    }
  }

  function addTable(headers: string[], contents: string[][]) {
    const padding = deck ? 8 : 5
    const step = lineHeight(tableSize)
    const availableWidth = measureWidth / headers.length - 2 * padding
    const header = headers.map(label => wrapped(label, tableSize, true, availableWidth))
    const headerHeight = 2 * padding + step * Math.max(...header.map(cell => cell.length))
    const minimumRow = 2 * padding + step
    let box: TableBox | undefined
    for (const row of contents) {
      const columns = row.map(value => wrapped(value, tableSize, false, availableWidth))
      const total = Math.max(...columns.map(cell => cell.length))
      for (let index = 0; index < total;) {
        if (!box || cursor + minimumRow > bottom) {
          if (box) pageBreak()
          ensure(headerHeight + minimumRow)
          box = { type: 'table', x: margin, y: cursor, width: measureWidth,
            rows: [{ lines: header, height: headerHeight, header: true }], fontSize: tableSize, lineHeight: step, padding }
          page.items.push(box)
          cursor += headerHeight
        }
        const slots = Math.min(total - index, Math.floor((bottom - cursor - 2 * padding + 0.001) / step))
        if (slots < 1) throw new Error('A table row cannot fit on a page or slide.')
        const height = slots * step + 2 * padding
        box.rows.push({ lines: columns.map(column => column.slice(index, index + slots)), height, header: false })
        cursor += height
        index += slots
      }
    }
    cursor += deck ? 16 : 12
  }

  function addBlock(block: Block) {
    switch (block.type) {
      case 'heading': {
        const size = deck ? (block.level === 1 ? 25 : 21) : (block.level === 1 ? 18 : 15)
        ensure(lineHeight(size) + lineHeight(bodySize))
        flowing(block.text, size, true, 'accent')
        cursor += 6
        break
      }
      case 'paragraph':
        flowing(block.text)
        cursor += deck ? 13 : 10
        break
      case 'list':
        block.items.forEach((item, i) => {
          const prefix = block.ordered ? `${i + 1}. ` : '• '
          flowing(prefix + item, bodySize, false, 'ink', deck ? 12 : 9)
          cursor += deck ? 5 : 3
        })
        cursor += 8
        break
      case 'table':
        addTable(block.headers, block.rows)
        break
      case 'image': {
        const asset = artifact.images.find(image => image.path === block.path)
        if (!asset) throw new Error('A saved image is unavailable.')
        const factor = Math.min(measureWidth / asset.width, (deck ? 245 : 345) / asset.height)
        const w = asset.width * factor
        const h = asset.height * factor
        ensure(h + (block.caption ? 8 + lineHeight(bodySize) : 0))
        page.items.push({ type: 'image', x: margin + (measureWidth - w) / 2, y: cursor, width: w, height: h, asset, alt: block.alt })
        cursor += h + 8
        if (block.caption) flowing(block.caption, bodySize, false, 'muted')
        cursor += 10
        break
      }
      case 'chart': {
        const chartTitle = wrapped(block.title, 21, true, measureWidth)
        const chartHeight = 241
        ensure(chartTitle.length * lineHeight(21) + chartHeight + 7)
        for (const line of chartTitle) pushText(line, 21, true, margin, 'accent')
        cursor += 7
        page.items.push({ type: 'chart', x: margin, y: cursor, width: measureWidth, height: chartHeight, data: block })
        cursor += chartHeight + 13
        break
      }
    }
  }

  if (artifact.kind === 'pdf') {
    pageBreak('', '', false)
    flowing(artifact.spec.title, 26, true, 'accent')
    cursor += 17
    artifact.spec.blocks.forEach(addBlock)
  } else {
    for (const slide of artifact.spec.slides) {
      logicalTitle = slide.title
      pageBreak(logicalTitle, slide.notes, false)
      slide.blocks.forEach(addBlock)
    }
  }
  if (artifact.sources.length) {
    logicalTitle = 'Sources'
    pageBreak(logicalTitle, '', false)
    if (!deck) { flowing(logicalTitle, 26, true, 'accent'); cursor += 14 }
    for (const source of artifact.sources) {
      ensure(lineHeight(bodySize) * 2)
      let title = source.title
      try { type.measure(title, bodySize, true) } catch { title = new URL(source.url).hostname }
      flowing(title, bodySize, true, 'accent', 0, source.url)
      flowing(source.url, deck ? 14 : 9, false, 'muted', 0, source.url)
      cursor += deck ? 12 : 10
    }
  }
  return { width, height, pages, theme: artifact.kind === 'pdf' ? 'paper' : artifact.spec.theme }
}
