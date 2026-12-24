import { binary } from '../workspace/content.ts'
import { isCredentialPath, redactKnownCredentials } from '../workspace/exports.ts'
import type { FilesMap } from '../store/types.ts'

// Literal matching avoids running model-supplied regular expressions over the project.
export function searchCode(files: FilesMap, raw: string, path?: string, radius = 4, keys: string[] = []) {
  const query = raw.trim().toLowerCase()
  if (!query || query.length > 200 || /[\r\n]/.test(query)) throw Error('Enter a symbol or a single line of up to 200 characters.')
  const context = Number.isInteger(radius) ? Math.max(0, Math.min(radius, 40)) : 4
  const hits: { path: string; line: number; excerpt: string; definition: boolean }[] = []
  for (const [name, source] of Object.entries(files)) {
    if ((path && name !== path) || binary(source) || isCredentialPath(name) || /(^|\/)(node_modules|\.git|dist|build)\//.test(name)) continue
    if (!source.toLowerCase().includes(query)) continue
    const lines = source.split(/\r?\n/)
    let last = -1
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].toLowerCase().includes(query)) continue
      const definition = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:def|function|class|interface|type|const|let|var|fn|struct|func)\s+/.test(lines[i])
      if (i <= last && !definition) continue
      const first = Math.max(0, i - context)
      const excerpt = lines.slice(first, i + context + 1).map((line, j) => (first + j + 1) + ' ' + line.slice(0, 400)).join('\n')
      hits.push({ path: name, line: i + 1, excerpt: redactKnownCredentials(excerpt, keys), definition })
      last = i + context
      if (hits.length >= 100) break
    }
    if (hits.length >= 100) break
  }
  hits.sort((a, b) => Number(b.definition) - Number(a.definition))
  let left = 15000
  const matches = []
  for (const hit of hits.slice(0, 12)) {
    if (left < 400) break
    matches.push({ ...hit, excerpt: hit.excerpt.slice(0, left) })
    left -= hit.excerpt.length
  }
  return { matches, limited: hits.length > matches.length || left < 0 }
}
