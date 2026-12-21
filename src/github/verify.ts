import { execute } from '../sandbox/runner'
import { discoverTests } from '../testing/discovery'
import { parentPaths } from '../workspace/paths'
import type { PushReview } from './push'

// Test the reviewed changes against the imported baseline. Excluded local
// edits must never accidentally supply a passing dependency.
export async function verifyPush(review: PushReview, signal: AbortSignal, run = execute) {
  const files = { ...review.source.baseline }
  for (const change of review.changes) {
    if (change.after === null) delete files[change.path]
    else files[change.path] = change.after
  }
  const tree = { files, folders: [...new Set(Object.keys(files).flatMap(parentPaths))] }
  const tests = discoverTests(files)
  for (const test of tests) {
    signal.throwIfAborted()
    const result = await run(test.language, test.path, undefined, signal,
      { tree, test: 'agent', isolated: true, label: 'GitHub review' })
    if (!result.ok) throw Error(test.path + ' failed. ' + (result.stdout + '\n' + result.stderr).slice(-750))
  }
  signal.throwIfAborted()
  return tests.length
}
