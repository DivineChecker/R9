import 'regenerator-runtime/runtime.js'
import fontkit, { type Font } from '@pdf-lib/fontkit'

export const fontFiles = {
  latin: 'NotoSans-Regular.ttf', latinBold: 'NotoSans-Bold.ttf',
  devanagari: 'NotoSansDevanagari-Regular.ttf', devanagariBold: 'NotoSansDevanagari-Bold.ttf',
} as const
export type Face = keyof typeof fontFiles
export type FontBytes = Record<Face, Uint8Array>
export type Typography = ReturnType<typeof typography>

const devanagari = /[\u0900-\u097f\ua8e0-\ua8ff]/u
const ignoredGlyph = /[\u200c\u200d\ufe0e\ufe0f]/u
export const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

export function typography(bytes: FontBytes) {
  const faces = {} as Record<Face, Font>
  for (const name of Object.keys(bytes) as Face[]) faces[name] = fontkit.create(bytes[name])
  function shape(text: string, size: number, bold: boolean) {
    const groups: { face: Face; text: string }[] = []
    const regular: Face = bold ? 'latinBold' : 'latin'
    const indic: Face = bold ? 'devanagariBold' : 'devanagari'
    for (const { segment } of graphemes.segment(text)) {
      const face = devanagari.test(segment) ? indic : regular
      for (const character of segment) {
        if (!faces[face].hasGlyphForCodePoint(character.codePointAt(0)!) && !ignoredGlyph.test(character))
          throw new Error(`The export fonts do not cover U+${character.codePointAt(0)!.toString(16).toUpperCase()}. Replace that character and retry.`)
      }
      const previous = groups.at(-1)
      if (previous?.face === face) previous.text += segment
      else groups.push({ face, text: segment })
    }
    return groups.map(group => {
      const font = faces[group.face]
      const run = font.layout(group.text)
      return { ...group, scale: size / font.unitsPerEm, glyphs: run.glyphs, positions: run.positions }
    })
  }
  const widths = new Map<string, number>()
  function measure(text: string, size: number, bold: boolean) {
    const key = [size, bold, text].join(':')
    const prior = widths.get(key)
    if (prior !== undefined) return prior
    const width = shape(text, size, bold).reduce((all, run) => all +
      run.positions.reduce((sum, position) => sum + position.xAdvance * run.scale, 0), 0)
    if (widths.size < 4000) widths.set(key, width)
    return width
  }
  return { shape, measure, bytes }
}

let loading: Promise<FontBytes> | undefined
export function loadFontBytes() {
  loading ??= Promise.all((Object.entries(fontFiles) as [Face, string][]).map(async ([face, file]) => {
    const response = await fetch('/artifact-fonts/' + file, { mode: 'same-origin', redirect: 'error' })
    if (!response.ok) throw new Error('The export fonts are unavailable. Reload Rev9 Studio and retry.')
    return [face, new Uint8Array(await response.arrayBuffer())] as const
  })).then(entries => Object.fromEntries(entries) as FontBytes).catch(error => {
    loading = undefined
    throw error
  })
  return loading
}
