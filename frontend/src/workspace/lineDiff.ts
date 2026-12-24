import { diffLines } from 'diff'
import type { FileChange } from './checkpoints'

type Kind = 'plus' | 'minus' | 'same'
type Block = { kind: Kind; lines: string[]; oldLine: number; newLine: number; start: number }

export function lineDiff(change: FileChange) {
  const a = change.before ?? ''
  const b = change.after ?? ''
  const parts = diffLines(a, b, { timeout: 80, maxEditLength: 1500 })
  // For large rewrites, show both complete versions as a replacement.
  const chunks = parts ?? [{ value: a, removed: true, added: false }, { value: b, removed: false, added: true }]
  const blocks: Block[] = []
  let oldLine = 1, newLine = 1, total = 0, plus = 0, minus = 0
  for (const [index, { value, removed, added }] of chunks.entries()) {
    if (!value) continue
    const lines = value.split('\n')
    if (lines.at(-1) === '') lines.pop()
    else lines[lines.length - 1] += '  ⟵ No final newline'
    const kind = added ? 'plus' : removed ? 'minus' : 'same'
    const count = lines.length
    // Fold unchanged context, while retaining the original line numbers.
    const context = 3
    const keep = (from: number, to: number) => {
      if (to <= from) return
      blocks.push({ kind, lines: lines.slice(from, to), start: total, oldLine: oldLine + from, newLine: newLine + from })
      total += to - from
    }
    if (kind === 'same' && count > context * 2) {
      if (oldLine > 1 || newLine > 1) keep(0, context)
      if (index < chunks.length - 1) keep(count - context, count)
    } else keep(0, count)
    if (added) plus += count
    else oldLine += count
    if (removed) minus += count
    else newLine += count
  }
  return { blocks, total, plus, minus, simplified: !parts }
}
