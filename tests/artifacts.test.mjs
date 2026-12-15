import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { PDFDocument } from 'pdf-lib'
import { strFromU8, unzipSync } from 'fflate'

const appBase = new URL('../src/', import.meta.url).href
registerHooks({ resolve(name, context, next) {
  return next(context.parentURL?.startsWith(appBase) && name.startsWith('.') && !/\.\w+$/.test(name) ? name + '.ts' : name, context)
} })
const { fontFiles, typography } = await import('../src/artifacts/fonts.ts')
const { buildArtifact } = await import('../src/artifacts/build.ts')
const { planLayout, wrap } = await import('../src/artifacts/layout.ts')
const { validateArtifact } = await import('../src/artifacts/spec.ts')
const { toolsForMode } = await import('../src/agent/tools.ts')
const { pack } = await import('../src/workspace/content.ts')
const fonts = Object.fromEntries(await Promise.all(Object.entries(fontFiles).map(async ([name, path]) => [
  name, await readFile(new URL('../public/artifact-fonts/' + path, import.meta.url)),
])))
const hindi = 'नमस्ते दुनिया! कि, हिंदी, दृष्टि, और क्षेत्र।'
const source = { title: 'Python documentation', url: 'https://docs.python.org/3/reference/' }
const tinyPng = pack(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lwr+kwAAAABJRU5ErkJggg==', 'base64'))
const opts = { id: 'artifact-fixture', sources: [source], files: { 'images/chart.png': tinyPng }, keys: ['fictional-connection-secret'] }
const para = text => ({ type: 'paragraph', text })
const chart = { type: 'chart', style: 'bar', title: 'Practice results', labels: ['North', 'South'],
  series: [{ name: 'Score', values: [2.5, -1] }, { name: 'Change', values: [4, 3] }] }
const image = { type: 'image', path: 'images/chart.png', alt: 'Fixture image', caption: 'Figure one' }

test('validates shapes, row sizes, supported images, finite values and credentials', () => {
  const pdf = blocks => validateArtifact('pdf', { title: 'Report', blocks }, opts)
  const slides = validateArtifact('slides', { title: 'Deck', theme: 'ocean', slides: [{ title: 'Slide', blocks: [chart, image] }] }, opts)
  assert.equal(slides.images[0].format, 'png')
  assert.equal(slides.spec.theme, 'ocean')
  assert.throws(() => pdf([{ type: 'table', headers: ['A', 'B'], rows: [['1']] }]), /cells/)
  assert.throws(() => pdf([{ ...image, path: '../images/chart.png' }]), /path/i)
  assert.throws(() => pdf([{ ...image, path: 'https://example.org/chart.png' }]), /path|image/i)
  assert.throws(() => pdf([para('API key: fictional-connection-secret')]), /credential/)
  assert.throws(() => pdf([para('a'.repeat(7001))]), /paragraph/)
  assert.throws(() => pdf([chart]), /slides/)
  assert.throws(() => validateArtifact('slides', { title: 'Deck', slides: [{
    title: 'Data', blocks: [{ ...chart, series: [{ name: 'Score', values: [1, Infinity] }] }],
  }] }, opts), /finite/)
  assert.deepEqual(toolsForMode('Ask').filter(tool => tool.name.startsWith('create')).map(tool => tool.name), ['createSkill', 'createPdf', 'createSlides'])
  assert.ok(!toolsForMode('Plan').some(tool => tool.name === 'createPdf'))
})

test('PDF includes embedded Hindi fonts, logical Hindi text, images, page numbers and linked sources', async t => {
  const artifact = validateArtifact('pdf', { title: 'हिंदी परीक्षा', blocks: [
    { type: 'heading', text: 'अध्याय एक' }, para(hindi + ' Français. Ελληνικά. Русский.'),
    { type: 'list', ordered: true, items: ['पहला', 'दूसरा'] },
    { type: 'table', headers: ['पाठ', 'Marks'], rows: [['हिंदी', '15']] }, image,
  ] }, opts)
  const type = typography(fonts)
  assert.equal(type.shape('कि', 12, false)[0].glyphs[0].codePoints[0], 0x93f)
  const { layout, bytes } = await buildArtifact(artifact, fonts)
  assert.equal(layout.pages.length, 2)
  assert.equal(layout.pages[1].title, 'Sources')
  const doc = await PDFDocument.load(bytes)
  assert.equal(doc.getTitle(), 'हिंदी परीक्षा')
  assert.equal(doc.getPage(1).node.Annots().size(), 2)
  assert.ok(layout.pages[0].items.some(item => item.type === 'image'))
  const folder = await mkdtemp(join(tmpdir(), 'rev9-pdf-test-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const path = join(folder, 'report.pdf')
  await writeFile(path, bytes)
  const extraction = spawnSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' })
  if (extraction.error?.code !== 'ENOENT') {
    assert.equal(extraction.status, 0, extraction.stderr)
    assert.ok(extraction.stdout.includes(hindi), extraction.stdout)
    assert.match(extraction.stdout, /Page 1 of 2/)
    assert.match(extraction.stdout, /Python documentation/)
    const embedded = spawnSync('pdffonts', [path], { encoding: 'utf8' })
    assert.equal(embedded.status, 0, embedded.stderr)
    assert.match(embedded.stdout, /NotoSansDevanagari-Regular.*yes\s+no\s+yes/)
  } else t.diagnostic('Poppler not installed. Skipped its extraction and embedding checks.')
})

test('PPTX stores native table and chart objects, workbook data, speaker notes and links', async () => {
  const artifact = validateArtifact('slides', { title: 'Practice', theme: 'midnight', slides: [{
    title: 'Lesson results', notes: 'Explain how students earned their scores.',
    blocks: [{ type: 'table', headers: ['Name', 'Score'], rows: [['Asha', '42']] }, chart, image],
  }] }, opts)
  const { layout, bytes } = await buildArtifact(artifact, fonts)
  const zip = unzipSync(bytes)
  const xml = path => strFromU8(zip[path])
  assert.equal(layout.pages.at(-1).title, 'Sources')
  const first = xml('ppt/slides/slide1.xml')
  assert.match(first, /<a:tbl>/)
  assert.match(first, /<a:t>Asha<\/a:t>/)
  assert.match(first, /<c:chart/)
  assert.ok(layout.pages.some((_, index) => /<p:pic>/.test(xml(`ppt/slides/slide${index + 1}.xml`))))
  assert.match(first, /152239/)
  assert.match(xml('ppt/charts/chart1.xml'), /<c:v>-1<\/c:v>/)
  assert.ok(zip['ppt/embeddings/Microsoft_Excel_Worksheet1.xlsx'].length > 0)
  assert.match(xml('ppt/notesSlides/notesSlide1.xml'), /Explain how students earned their scores\./)
  const index = layout.pages.length
  assert.match(xml(`ppt/slides/_rels/slide${index}.xml.rels`), /https:\/\/docs\.python\.org\/3\/reference\//)
})

test('long paragraphs and table rows split across bounded pages and slides with headers repeated', () => {
  const row = Array.from({ length: 6 }, (_, i) => i + ' अक्षर और क्षेत्र की कहानी '.repeat(30))
  const table = { type: 'table', headers: ['A', 'B', 'C', 'D', 'E', 'F'], rows: [row, row] }
  const body = [para('एक पंक्ति का पाठ। '.repeat(300) + '\nCONTENT END'), table]
  const docs = [
    validateArtifact('pdf', { title: 'Long report', blocks: body }, opts),
    validateArtifact('slides', { title: 'Long deck', theme: 'paper', slides: [{ title: 'Start', notes: 'Read once.', blocks: body }] }, opts),
  ]
  for (const artifact of docs) {
    const type = typography(fonts)
    const layout = planLayout(artifact, type)
    assert.ok(layout.pages.length > 3)
    assert.ok(layout.pages.at(-1).title.startsWith('Sources'))
    const flattened = layout.pages.flatMap(page => page.items)
    assert.ok(flattened.some(item => item.type === 'text' && item.text === 'CONTENT END'))
    assert.equal(flattened.filter(item => item.type === 'table').map(item => item.rows[0].header).every(Boolean), true)
    for (const item of flattened) {
      const w = item.type === 'text' ? type.measure(item.text, item.size, item.bold) : item.width
      const h = item.type === 'text' ? item.lineHeight : item.type === 'table'
        ? item.rows.reduce((n, row) => n + row.height, 0) : item.height
      assert.ok(item.x + w <= layout.width - 47, JSON.stringify(item).slice(0, 180))
      assert.ok(item.y + h <= layout.height - 45, JSON.stringify(item).slice(0, 180))
    }
  }
  const lines = wrap('किकिकिकि', 2, value => [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value)].length)
  assert.deepEqual(lines, ['किकि', 'किकि'])
})
