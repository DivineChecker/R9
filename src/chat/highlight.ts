import { syntaxLanguage } from '../workspace/syntax'

const aliases = new Map([
  ['js', 'javascript'], ['mjs', 'javascript'], ['cjs', 'javascript'], ['jsx', 'javascript'],
  ['ts', 'typescript'], ['tsx', 'typescript'], ['py', 'python'], ['python3', 'python'],
  ['xml', 'html'], ['svg', 'html'], ['htm', 'html'], ['sh', 'shell'], ['bash', 'shell'],
  ['zsh', 'shell'], ['yml', 'yaml'], ['md', 'markdown'],
])

export type Token = { from: number; to: number; style: string }

export async function highlightCode(label: string, code: string): Promise<Token[]> {
  if (!label || !code || code.length > 120_000) return []
  const name = label.toLowerCase()
  const syntax = await syntaxLanguage(aliases.get(name) ?? name, name === 'jsx' || name === 'tsx')
  if (!syntax) return []
  const { highlightTree, classHighlighter } = await import('@lezer/highlight')
  const language = 'language' in syntax ? syntax.language : syntax
  const tokens: Token[] = []
  highlightTree(language.parser.parse(code), classHighlighter, (from, to, style) => {
    tokens.push({ from, to, style })
  })
  return tokens
}
