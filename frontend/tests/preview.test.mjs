import assert from 'node:assert/strict'
import test from 'node:test'
import { registerHooks } from 'node:module'
registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith('.') && !/\.\w+$/.test(name) ? name + '.ts' : name, context)
  },
})

const { localAsset, buildPreview, htmlEntries, replacePreviewText, MAX_PREVIEW_BYTES } = await import('../src/preview/project.ts')
const { frameEvent, previewDocument } = await import('../src/preview/frame.ts')
const { createToolSession, toolsForMode } = await import('../src/agent/tools.ts')
const { beginPreview, previewLog } = await import('../src/store/preview.ts')
const { useWorkspace, useRuntime } = await import('../src/store/state.ts')

const marker = 'data-preview-source'
function unpackData(url) { return Buffer.from(url.split(',')[1], 'base64').toString() }

test('local resource paths resolve inside the workspace and reject external and malformed references', () => {
  assert.equal(localAsset('pages/main.html', '../scripts/main.js?v=1#anchor'), 'scripts/main.js')
  assert.equal(localAsset('pages/main.html', '/assets/my%20logo.png'), 'assets/my logo.png')
  for (const ref of ['https://elsewhere.invalid/a.js', '//elsewhere.invalid/b.js', '%2f.env', 'a%00.js', 'a\\b.js', 'javascript:show()']) {
    assert.equal(localAsset('pages/main.html', ref), null)
  }
  assert.deepEqual(htmlEntries({ 'b.html': '', 'index.html': '', 'main.js': '' }), ['index.html', 'b.html'])
})

test('compiler includes linked styles, image URLs and classic scripts from saved workspace files', () => {
  const project = buildPreview('pages/main.html', {
    'pages/main.html': '<link rel="stylesheet" href="../style/site.css"><img src="../style/picture.svg"><script src=../app.js></script>',
    'style/site.css': 'body { background: url(picture.svg) }',
    'style/picture.svg': '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    'app.js': 'console.log("✓")',
  }, marker)
  const [css, image, js] = project.html.match(/data:[^"]+/g)
  assert.match(unpackData(css), /background: url\("data:image\/svg\+xml;base64,/)
  assert.match(unpackData(image), /^<svg/)
  assert.equal(unpackData(js), 'console.log("✓")')
})

test('relative module imports use one local import map and tolerate cyclic dependencies', () => {
  const project = buildPreview('index.html', {
    'index.html': '<script type="module" src="src/app.js"></script>',
    'src/app.js': 'import { b } from "./peer.js"; export const a = 1; console.log(b)',
    'src/peer.js': 'import { a } from "./app.js"; export const b = () => a',
  }, marker)
  const base = 'https://workspace.invalid'
  assert.deepEqual(Object.keys(project.imports), [base + '/src/app.js', base + '/src/peer.js'])
  assert.match(project.html, /import "https:\/\/workspace\.invalid\/src\/app\.js"/)
  assert.match(unpackData(project.imports[base + '/src/app.js']), /from "https:\/\/workspace\.invalid\/src\/peer\.js"/)
  assert.match(unpackData(project.imports[base + '/src/peer.js']), /from "https:\/\/workspace\.invalid\/src\/app\.js"/)
})

test('compiler strips document overrides, nested embed tags, and external linked code and styles', () => {
  const project = buildPreview('index.html', {
    'index.html': '<meta http-equiv="refresh" content="0;url=/out"><base href="/out"><link rel=preconnect href="/other"><iframe src="/out"></iframe><script src="https://unreachable.invalid"></script><h1>Safe</h1>',
  }, marker)
  assert.match(project.html, /<h1 data-preview-source="0">Safe<\/h1>/)
  for (const element of ['meta', 'base', 'link', 'iframe', 'script']) assert.ok(!project.html.includes('<' + element))
  assert.match(project.warnings.join(' '), /unavailable script/)
  assert.throws(() => buildPreview('index.html', { 'index.html': 'a'.repeat(MAX_PREVIEW_BYTES + 1) }, marker), /limit/)
})

test('direct text edits preserve markup, line information, entities and adjacent content', () => {
  const source = '<h1 id="hello">  Hello &amp; world  </h1>\n<p><em>Nested</em> content</p>'
  const project = buildPreview('index.html', { 'index.html': source }, marker)
  assert.equal(project.elements[1].line, 2)
  assert.equal(project.elements[1].text, undefined)
  assert.equal(replacePreviewText(source, project.elements[0].text, '<New> & improved'),
    '<h1 id="hello">  &lt;New&gt; &amp; improved  </h1>\n<p><em>Nested</em> content</p>')
})

test('generated frame restricts connections and validates diagnostics and source selections', () => {
  const html = previewDocument(buildPreview('index.html', { 'index.html': '<script>console.log("</scr" + "ipt>")</script>' }, marker), 'id', 'http://localhost', 'select')
  assert.match(html, /connect-src 'none'/)
  assert.match(html, /frame-src about:/)
  assert.match(html, /frame-src 'none'/)
  assert.match(html, /sandbox.+allow-scripts/)
  assert.doesNotMatch(html, /allow-same-origin/)
  assert.equal(frameEvent({ preview: 'stale', kind: 'ready' }, 'id', 1), null)
  assert.equal(frameEvent({ preview: 'id', kind: 'console', level: {}, text: 'text' }, 'id', 1), null)
  const selection = frameEvent({ preview: 'id', kind: 'selection', index: 999, selector: '#a', text: 'real text' }, 'id', 1)
  assert.equal(selection.selection.index, null)
  assert.equal(frameEvent({ preview: 'id', kind: 'console', level: 'error', text: 'x'.repeat(5000) }, 'id', 1).text.length, 2000)
})

test('the agent can read current preview errors and recognizes stale diagnostics', async () => {
  const files = { 'index.html': '<div>Hello</div>' }
  useWorkspace.setState({ files })
  beginPreview('current', 'index.html', files)
  previewLog('old frame', 'error', 'Ignored')
  previewLog('current', 'error', 'Browser runtime failure')
  assert.match(useRuntime.getState().terminal.at(-1).text, /Browser runtime failure/)
  const session = createToolSession(toolsForMode('Ask'), new AbortController().signal, async () => false, 0)
  const call = { type: 'tool_use', id: 'read', name: 'readPreviewConsole', input: { limit: 1 } }
  const result = JSON.parse((await session.toolCall(call)).content)
  assert.deepEqual(result.entries, [{ level: 'error', text: 'Browser runtime failure' }])
  assert.equal(result.stale, false)
  useWorkspace.setState({ files: { ...files, 'index.html': '' } })
  assert.equal(JSON.parse((await session.toolCall(call)).content).stale, true)
})

test('Three.js and CDN add-on imports resolve locally, including nested dependencies', () => {
  const bundled = {
    three: 'export{Camera}from"./three.core.min.js";',
    'three/core': 'export class Camera {}',
    'three/addons/controls/OrbitControls.js': "import {Camera} from 'three'; export class OrbitControls {}",
    'three/addons/controls/MapControls.js': "import {OrbitControls} from './OrbitControls.js';",
  }
  const project = buildPreview('index.html', {
    'index.html': '<script type="importmap">{"imports":{"three":"https://unpkg.com/three"}}</script><script type="module" src="./main.js"></script>',
    'main.js': "import * as THREE from 'three'; import { MapControls } from 'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/controls/MapControls.js';",
  }, marker, bundled)
  const imports = project.imports
  assert.deepEqual(project.warnings, [])
  assert.ok(Object.values(imports).every(url => url.startsWith('data:text/javascript')))
  assert.match(decodeURIComponent(imports.three), /from"three\/core"/)
  assert.match(decodeURIComponent(imports['three/addons/controls/MapControls.js']), /three\/addons\/controls\/OrbitControls.js/)
  assert.ok(imports['three/addons/controls/OrbitControls.js'])
  assert.doesNotMatch(unpackData(imports['https://workspace.invalid/main.js']), /https:/)
  assert.doesNotMatch(project.html, /unpkg/)
})

test('unsupported Three.js modules produce useful warnings without allowing remote imports', () => {
  const project = buildPreview('index.html', {
    'index.html': '<script type="module">import "three/addons/unavailable.js"</script>',
  }, marker, { three: 'export const REVISION=180' })
  assert.match(project.warnings.join(' '), /unavailable.js/)
  assert.deepEqual(Object.keys(project.imports), ['three'])
  assert.match(previewDocument(project, 'id', 'http://localhost', 'interact'), /connect-src 'none'/)
})

test('responsive presets keep the requested CSS viewport, scale to fit, and bound custom input', async () => {
  const { viewportSize, panelWidths } = await import('../src/preview/layout.ts')
  assert.equal(viewportSize('Fit', 0, 0, 420, 500), undefined)
  assert.deepEqual(viewportSize('Mobile', 0, 0, 400, 422), { width: 390, height: 844, scale: 0.5 })
  assert.deepEqual(viewportSize('Tablet', 0, 0, 768, 1250), { width: 768, height: 1024, scale: 1 })
  assert.deepEqual(viewportSize('Desktop', 0, 0, 480, 700), { width: 1440, height: 900, scale: 1 / 3 })
  assert.deepEqual(viewportSize('Custom', 777.1, 600, 800, 800), { width: 777, height: 600, scale: 1 })
  assert.deepEqual(viewportSize('Custom', NaN, 99999, 800, 4096), { width: 160, height: 4096, scale: 1 })
  assert.equal(panelWidths(1100, 2000).width, 710)
  assert.equal(panelWidths(1100, 0).width, 360)
  assert.equal(panelWidths(1100).width, 495)
})

test('screenshots require a dedicated response and a bounded PNG matching the rendered dimensions', async () => {
  const { validCapture } = await import('../src/preview/capture.ts')
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4oAAAAAASUVORK5CYII=', 'base64')
  const png = Uint8Array.from(bytes).buffer
  assert.equal(validCapture(png, 1, 1), true)
  assert.equal(validCapture(png, 2, 1), false)
  assert.equal(validCapture(png.slice(0, 16), 1, 1), false)
  assert.equal(validCapture(new ArrayBuffer(128), 1, 1), false)
  assert.equal(validCapture('data:image/png;base64,secret', 1, 1), false)
  assert.equal(frameEvent({ preview: 'id', kind: 'capture', data: png }, 'id', 0), null)
})
