import fontkit from '@pdf-lib/fontkit'
import { PDFArray, PDFDocument, PDFHexString, PDFName, PDFOperator, PDFOperatorNames, beginText, endMarkedContent,
  endText, rgb, setFillingColor, setFontAndSize, setTextMatrix, showText, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib'
import type { Face, Typography } from './fonts.ts'
import { palettes, type Layout, type TextLine } from './layout.ts'
import { imageBytes, type Artifact } from './spec.ts'

function color(hex: string) {
  return rgb(Number.parseInt(hex.slice(0, 2), 16) / 255, Number.parseInt(hex.slice(2, 4), 16) / 255, Number.parseInt(hex.slice(4, 6), 16) / 255)
}

export async function renderPdf(artifact: Artifact, layout: Layout, type: Typography, signal?: AbortSignal) {
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  doc.setTitle(artifact.spec.title)
  doc.setCreator('Rev9 Studio')
  const fonts = new Map<Face, PDFFont>()
  const images = new Map<string, PDFImage>()
  const palette = palettes[layout.theme]

  for (const [index, model] of layout.pages.entries()) {
    signal?.throwIfAborted()
    const page = doc.addPage([layout.width, layout.height])
    const keys = new Map<Face, PDFName>()
    async function fontKey(face: Face) {
      let key = keys.get(face)
      if (key) return key
      let font = fonts.get(face)
      if (!font) {
        font = await doc.embedFont(type.bytes[face], { subset: false })
        fonts.set(face, font)
      }
      key = page.node.newFontDictionary(font.name, font.ref)
      keys.set(face, key)
      return key
    }

    function addLink(page: PDFPage, line: TextLine, y: number, width: number) {
      if (!line.url || !width) return
      const a = doc.context.obj({
        Type: 'Annot', Subtype: 'Link', Rect: [line.x, y - line.size * 0.25, line.x + width, y + line.size],
        Border: [0, 0, 0], A: { S: 'URI', URI: PDFHexString.of(Array.from(new TextEncoder().encode(line.url),
          byte => byte.toString(16).padStart(2, '0')).join('')) },
      })
      if (!(page.node.Annots() instanceof PDFArray)) page.node.set(PDFName.of('Annots'), doc.context.obj([]))
      page.node.addAnnot(doc.context.register(a))
    }

    async function drawText(line: TextLine) {
      if (!line.text) return
      let x = line.x
      const y = layout.height - line.y - line.size * 1.05
      const ops: PDFOperator[] = [
        PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [
          PDFName.of('Span'), doc.context.obj({ ActualText: PDFHexString.fromText(line.text) }).toString(),
        ]),
        setFillingColor(color(palette[line.color])),
        beginText(),
      ]
      // Fontkit supplies the visual glyph order and offsets. ActualText keeps the original
      // logical Unicode string available for search and extraction across ligatures.
      for (const run of type.shape(line.text, line.size, line.bold)) {
        ops.push(setFontAndSize(await fontKey(run.face), line.size))
        for (let i = 0; i < run.glyphs.length; i++) {
          const glyph = run.glyphs[i]
          const position = run.positions[i]
          ops.push(setTextMatrix(1, 0, 0, 1, x + position.xOffset * run.scale, y + position.yOffset * run.scale),
            showText(PDFHexString.of(glyph.id.toString(16).padStart(4, '0'))))
          x += position.xAdvance * run.scale
        }
      }
      page.pushOperators(...ops, endText(), endMarkedContent())
      addLink(page, line, y, x - line.x)
    }

    for (const item of model.items) {
      if (item.type === 'text') await drawText(item)
      if (item.type === 'image') {
        let image = images.get(item.asset.path)
        if (!image) {
          image = await (item.asset.format === 'png' ? doc.embedPng(imageBytes(item.asset)) : doc.embedJpg(imageBytes(item.asset)))
          images.set(item.asset.path, image)
        }
        page.drawImage(image, { x: item.x, y: layout.height - item.y - item.height, width: item.width, height: item.height })
      }
      if (item.type === 'table') {
        let y = item.y
        for (const row of item.rows) {
          const w = item.width / row.lines.length
          for (const [column, lines] of row.lines.entries()) {
            const x = item.x + column * w
            page.drawRectangle({ x, y: layout.height - y - row.height, width: w, height: row.height,
              borderWidth: 0.45, borderColor: color(palette.border), color: color(row.header ? palette.fill : palette.background) })
            for (const [index, text] of lines.entries()) await drawText({
              type: 'text', text, x: x + item.padding, y: y + item.padding + index * item.lineHeight, size: item.fontSize,
              lineHeight: item.lineHeight, bold: row.header, color: row.header ? 'accent' : 'ink',
            })
          }
          y += row.height
        }
      }
    }
    const footer = 'Page ' + (index + 1) + ' of ' + layout.pages.length
    await drawText({ type: 'text', text: footer, x: (layout.width - type.measure(footer, 9, false)) / 2,
      y: layout.height - 37, size: 9, lineHeight: 13, bold: false, color: 'muted' })
  }
  return doc.save()
}
