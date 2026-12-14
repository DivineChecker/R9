import PptxGenJS from 'pptxgenjs'
import { chartColors, palettes, type Layout } from './layout.ts'
import { imageURL, type Artifact } from './spec.ts'

const inch = (value: number) => value / 72
const font = (text: string) => /\p{Script=Devanagari}/u.test(text) ? 'Nirmala UI' : 'Aptos'

export async function renderSlides(artifact: Artifact, layout: Layout, signal?: AbortSignal) {
  const deck = new PptxGenJS()
  deck.defineLayout({ name: 'Rev9 Wide', width: inch(layout.width), height: inch(layout.height) })
  deck.layout = 'Rev9 Wide'
  deck.title = artifact.spec.title
  deck.author = 'Rev9 Studio'
  const palette = palettes[layout.theme]
  for (const [index, model] of layout.pages.entries()) {
    signal?.throwIfAborted()
    const slide = deck.addSlide()
    slide.background = { color: palette.background }
    slide.addShape(deck.ShapeType.rect, { x: inch(48), y: inch(26), w: inch(30), h: inch(4),
      fill: { color: palette.accent }, line: { transparency: 100 } })
    for (const item of model.items) {
      if (item.type === 'text' && item.text) slide.addText(item.text, {
        x: inch(item.x), y: inch(item.y), w: inch(layout.width - item.x - 48), h: inch(item.lineHeight),
        fontFace: font(item.text), fontSize: item.size, bold: item.bold, margin: 0,
        color: palette[item.color], valign: 'middle', wrap: false, fit: 'shrink',
        ...(item.url && { hyperlink: { url: item.url } }),
      })
      if (item.type === 'image') slide.addImage({
        data: imageURL(item.asset), x: inch(item.x), y: inch(item.y), w: inch(item.width), h: inch(item.height), altText: item.alt,
      })
      if (item.type === 'table') slide.addTable(item.rows.map(row => row.lines.map(lines => ({
        text: lines.join('\n'), options: { fontFace: font(lines.join('')), bold: row.header,
          color: palette[row.header ? 'accent' : 'ink'], fill: { color: row.header ? palette.fill : palette.background } },
      }))), {
        x: inch(item.x), y: inch(item.y), w: inch(item.width),
        h: inch(item.rows.reduce((height, row) => height + row.height, 0)),
        rowH: item.rows.map(row => inch(row.height)), colW: item.rows[0].lines.map(() => inch(item.width / item.rows[0].lines.length)),
        fontSize: item.fontSize, margin: item.padding, valign: 'middle', autoPage: false,
        border: { color: palette.border, pt: 0.6 }, breakLine: false,
      })
      if (item.type === 'chart') {
        const data = item.data
        slide.addChart(data.style === 'line' ? deck.ChartType.line : deck.ChartType.bar,
          data.series.map(series => ({ name: series.name, labels: data.labels, values: series.values })), {
            x: inch(item.x), y: inch(item.y), w: inch(item.width), h: inch(item.height),
            chartColors, barDir: 'col', barGrouping: 'clustered', showLegend: data.series.length > 1, legendPos: 'b',
            legendColor: palette.ink, legendFontSize: 10, catAxisLabelColor: palette.ink, catAxisLabelFontSize: 10,
            valAxisLabelColor: palette.muted, valAxisLabelFontSize: 10, showTitle: false,
            valGridLine: { color: palette.border, size: 0.5 }, chartArea: { fill: { color: palette.background } },
          })
      }
    }
    slide.addText(String(index + 1), { x: inch(layout.width - 94), y: inch(layout.height - 38), w: inch(46), h: inch(20),
      margin: 0, align: 'right', fontFace: 'Aptos', fontSize: 11, color: palette.muted })
    if (model.notes) slide.addNotes(model.notes)
  }
  const bytes = await deck.write({ outputType: 'arraybuffer', compression: true })
  if (!(bytes instanceof ArrayBuffer)) throw new Error('PowerPoint export did not return a file.')
  return new Uint8Array(bytes)
}
