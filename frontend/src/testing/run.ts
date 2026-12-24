import { execute } from '../sandbox/runner'
import { messageOf } from '../shared'
import { useRuntime, useWorkspace } from '../store/state'
import { useProjects } from '../store/workspaceStorage'
import { discoverTests, clipOutput, type TestFile, type TestResult } from './discovery'
import type { FileTree } from '../workspace/writes'

export type TestRun = {
  tree: FileTree
  results: Record<string, TestResult>
  batch: string[]
  current: string | null
  done: number
  running: boolean
}

let active: AbortController | undefined
export function stopTests() { active?.abort() }

export async function runTests(tests: TestFile[]) {
  if (active || useRuntime.getState().taskId || useProjects.getState().busy || !tests.length) return
  const controller = new AbortController()
  active = controller
  const { files, folders } = useWorkspace.getState()
  const tree = { files, folders }
  const previous = useRuntime.getState().testRun
  const results = previous?.tree.files === files && previous.tree.folders === folders ? { ...previous.results } : {}
  const batch = tests.map(item => item.path)
  for (const path of batch) delete results[path]
  const run: TestRun = { tree, results, batch, current: null, done: 0, running: true }
  const publish = (next: Partial<TestRun>) => {
    Object.assign(run, next)
    useRuntime.setState({ testRun: { ...run } })
  }
  publish({})
  try {
    for (const test of tests) {
      if (controller.signal.aborted) break
      publish({ current: test.path })
      const start = performance.now()
      const output = await execute(test.language, test.path, undefined, controller.signal, { test: 'panel', tree })
        .catch(error => ({ ok: false, stdout: '', stderr: messageOf(error) }))
      const result: TestResult = {
        ...test, ...output, duration: performance.now() - start,
        status: controller.signal.aborted ? 'stopped' : output.ok ? 'passed' : 'failed',
        stdout: clipOutput(output.stdout, 7000), stderr: clipOutput(output.stderr, 7000),
      }
      publish({ results: { ...run.results, [test.path]: result }, done: run.done + 1 })
    }
    const current = useWorkspace.getState()
    if (!controller.signal.aborted && current.files === files && current.folders === folders &&
      discoverTests(files).every(test => run.results[test.path]?.status === 'passed'))
      useWorkspace.setState({ lastPassing: { files, folders, active: current.active, created: Date.now() } })
  } finally {
    active = undefined
    publish({ current: null, running: false })
  }
}
