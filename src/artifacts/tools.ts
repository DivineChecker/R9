const string = { type: 'string' }
const count = (minItems: number, maxItems: number, items: object) => ({ type: 'array', minItems, maxItems, items })
const object = (properties: object, required: string[]) => ({ type: 'object', properties, required, additionalProperties: false })
const choice = (...values: string[]) => ({ type: 'string', enum: values })
const block = (type: string, fields: object, required: string[]) => object({ type: choice(type), ...fields }, ['type', ...required])
const common = [
  block('heading', { text: string, level: { type: 'integer', enum: [1, 2] } }, ['text']),
  block('paragraph', { text: string }, ['text']),
  block('list', { ordered: { type: 'boolean' }, items: count(1, 50, string) }, ['items']),
  block('table', { headers: count(1, 6, string), rows: count(1, 100, count(1, 6, string)) }, ['headers', 'rows']),
  block('image', { path: string, alt: string, caption: string }, ['path', 'alt']),
]
const chart = block('chart', {
  style: choice('bar', 'line'), title: string, labels: count(2, 8, string),
  series: count(1, 4, object({ name: string, values: count(2, 8, { type: 'number' }) }, ['name', 'values'])),
}, ['style', 'title', 'labels', 'series'])

export const artifactTools = [
  { name: 'createPdf', description: 'Generate a downloadable PDF in the browser from this structured content. Images are saved PNG or JPEG workspace paths. Task web sources are appended automatically. Use for a user-requested PDF.',
    input_schema: object({ spec: object({ title: string, blocks: count(1, 100, { anyOf: common }) }, ['title', 'blocks']) }, ['spec']) },
  { name: 'createSlides', description: 'Generate an editable PowerPoint deck from structured slides. Themes: paper, midnight, ocean. Tables and bar or line charts are editable. Use notes for speaker notes. Task web sources are appended automatically.',
    input_schema: object({ spec: object({ title: string, theme: choice('paper', 'midnight', 'ocean'), slides: count(1, 35,
      object({ title: string, blocks: count(0, 50, { anyOf: [...common, chart] }), notes: string }, ['title', 'blocks'])) }, ['title', 'slides']) }, ['spec']) },
]
