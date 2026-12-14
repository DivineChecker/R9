import { javascriptLanguage } from '@codemirror/lang-javascript'
import type { FilesMap } from '../store/types.ts'
import { binary } from '../workspace/content.ts'
import { checkedPath } from '../sandbox/outputs.ts'
import { folderOf } from '../workspace/paths.ts'

export type Imports = { from: number; to: number; path: string }[]
export type TestModules = { imports: Record<string, Imports>; commonJS: boolean }
export const assertModule = /^(?:node:)?assert(?:\/strict)?$/

export function testModules(files: FilesMap, entry: string): TestModules {
  const imports: Record<string, Imports> = Object.create(null)
  let chars = 0
  let hasRequire = false
  let moduleSyntax = false

  function visit(path: string) {
    if (Object.hasOwn(imports, path)) return
    const source = files[path]
    chars += source.length
    if (chars > 2_000_000 || Object.keys(imports).length >= 200) throw new Error('Test modules exceed 200 files or 2 million characters.')
    const links: Imports = []
    imports[path] = links
    javascriptLanguage.parser.parse(source).iterate({
      enter(node) {
        if (path === entry && node.name === 'CallExpression' && node.node.firstChild?.name === 'VariableName' &&
          source.slice(node.node.firstChild.from, node.node.firstChild.to) === 'require') hasRequire = true
        if (!['ImportDeclaration', 'ExportDeclaration', 'DynamicImport'].includes(node.name)) return
        if (path === entry && node.name !== 'DynamicImport') moduleSyntax = true
        if (node.name === 'ExportDeclaration' && !node.node.getChild('from')) return
        const literal = node.node.getChild('String')
        if (!literal) {
          if (node.name === 'DynamicImport') throw new Error('Use a string literal for dynamic imports in tests.')
          return
        }
        const ref = source.slice(literal.from + 1, literal.to - 1)
        let target: string
        if (assertModule.test(ref)) target = 'node:assert/strict'
        else if (ref === 'node:test') target = ref
        else {
          if (!/^\.\.?\//.test(ref)) throw new Error('Unsupported test import ' + JSON.stringify(ref) + '. Use a relative JS path, node:test, or node:assert/strict.')
          const parts = folderOf(path).split('/').filter(Boolean)
          for (const part of ref.split('/')) {
            if (part === '..') {
              if (!parts.length) throw new Error('Test import leaves the workspace.')
              parts.pop()
            } else if (part !== '.') parts.push(part)
          }
          const base = checkedPath(parts.join('/'))
          const found = [base, base + '.js', base + '.mjs', base + '/index.js'].find(path =>
            /\.m?js$/i.test(path) && Object.hasOwn(files, path) && !binary(files[path]))
          if (!found) throw new Error('Test module not found: ' + base)
          target = found
        }
        links.push({ from: literal.from, to: literal.to, path: target })
      },
    })
    for (const { path } of links) if (!path.startsWith('node:')) visit(path)
  }
  visit(entry)
  return { imports, commonJS: /\.cjs$/i.test(entry) || (hasRequire && !moduleSyntax) }
}
