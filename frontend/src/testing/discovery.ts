import { checkedPath } from '../sandbox/outputs.ts'
import type { RunResult } from '../sandbox/types.ts'
import type { FilesMap } from '../store/types.ts'
import { binary } from '../workspace/content.ts'
import { nameOf } from '../workspace/paths.ts'

export type TestLanguage = 'python' | 'javascript'
export type TestFile = { path: string; language: TestLanguage }
export type TestResult = TestFile & RunResult & { status: 'passed' | 'failed' | 'stopped'; duration: number }

export function testLanguage(path: string, content: string | undefined): TestLanguage | undefined {
  if (content === undefined || binary(content) || /(^|\/)(?:node_modules|\.git|__pycache__|\.venv|venv)(\/|$)/.test(path)) return
  try { checkedPath(path) } catch { return }
  const name = nameOf(path)
  if (/\.py$/i.test(name) && (/^(?:test.*|.*_test)\.py$/i.test(name) ||
    (/^\s*(?:import unittest\b|from unittest(?:\.|\s+import\b))/m.test(content) && /\bTestCase\b/.test(content)))) return 'python'
  if (/^test(?:[._-].+)?\.[cm]?js$/i.test(name) ||
    /[._-](?:test|spec)\.[cm]?js$/i.test(name) ||
    (/\.[cm]?js$/i.test(name) && /(^|\/)__tests__\//.test(path))) return 'javascript'
}

export function discoverTests(files: FilesMap): TestFile[] {
  return Object.keys(files).sort((a, b) => a.localeCompare(b)).flatMap(path => {
    const language = testLanguage(path, files[path])
    return language ? [{ path, language }] : []
  })
}

export function clipOutput(value: string, limit: number) {
  return value.length > limit ? '… earlier output omitted …\n' + value.slice(-limit) : value
}
