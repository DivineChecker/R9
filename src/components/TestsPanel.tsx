import { CheckCircle2, Circle, CircleX, FlaskConical, LoaderCircle, Play, Sparkles, Square } from 'lucide-react'
import { useMemo } from 'react'
import { useRuntime, useWorkspace } from '../store/state'
import { discoverTests, type TestResult } from '../testing/discovery'
import { testFixPrompt } from '../testing/fix'
import { runTests, stopTests } from '../testing/run'
import { redact } from '../workspace/exports'

type Status = TestResult['status'] | 'running' | 'queued' | 'idle'
const icons = { passed: CheckCircle2, failed: CircleX, stopped: Square, running: LoaderCircle, queued: Circle, idle: Circle }
const labels = { passed: 'Passed', failed: 'Failed', stopped: 'Stopped', running: 'Running', queued: 'Queued', idle: 'Not run' }

export function TestsPanel({ busy, fixBlocked, keys, openSource, requestFix }: {
  busy: boolean; fixBlocked: boolean; keys: string[]; openSource: (path: string) => void; requestFix: (text: string) => boolean
}) {
  const files = useWorkspace(state => state.files)
  const folders = useWorkspace(state => state.folders)
  const run = useRuntime(state => state.testRun)
  const tests = useMemo(() => discoverTests(files), [files])
  const running = !!run?.running
  const stale = !!run && (run.tree.files !== files || run.tree.folders !== folders)
  const blocked = busy || running
  const credentials = [...keys, import.meta.env.VITE_ANTHROPIC_API_KEY ?? '']
  const batch = run ? run.batch.map(path => run.results[path]) : []
  const passed = batch.filter(result => result?.status === 'passed').length
  const failed = batch.filter(result => result?.status === 'failed').length
  const summary = !run ? tests.length + (tests.length === 1 ? ' test file' : ' test files') :
    running ? 'Running tests · ' + run.done + ' of ' + run.batch.length :
    passed + ' passed · ' + failed + ' failed' + (passed + failed < batch.length ? ' · ' + (batch.length - passed - failed) + ' stopped' : '')

  return <section className="test-panel" aria-label="Workspace tests">
    <header className="test-panel-head">
      <div><h2>Tests</h2><span role="status">{summary}</span></div>
      {running
        ? <button className="secondary-button" type="button" onClick={stopTests}><Square size={14} />Stop</button>
        : <button className="primary-button" type="button" disabled={blocked || !tests.length}
            onClick={() => void runTests(tests)}><Play size={15} />Run all</button>}
    </header>
    {stale && <p className="test-stale">The saved workspace changed. Rerun the tests for current results.</p>}
    {!tests.length ? <div className="workspace-empty">
      <div className="workspace-empty-icon"><FlaskConical size={22} /></div>
      <h2>No tests found</h2>
      <p>Save a Python unittest file such as test_main.py or a JavaScript file such as main.test.js.</p>
    </div> : <ul className="test-list">
      {tests.map(test => {
        const { path } = test
        const result = run?.results[path]
        const status: Status = running && run.current === path && !result ? 'running' :
          result?.status ?? (running && run.batch.includes(path) ? 'queued' : 'idle')
        const Icon = icons[status]
        return <li key={path} className="test-row">
          <div className="test-row-main">
            <button type="button" className="test-path" onClick={() => openSource(path)} title={path}
              aria-label={'Open ' + path}><bdi>{path}</bdi></button>
            <span className={'test-status ' + status}><Icon size={14} aria-hidden="true" />{labels[status]}</span>
            <button type="button" className="cp-action" aria-label={'Run ' + path} disabled={blocked}
              onClick={() => void runTests([test])}><Play size={14} />Run</button>
          </div>
          {result && <div className="test-result">
            <details open={result.status === 'failed'}>
              <summary>Output <span>{(result.duration / 1000).toFixed(2)}s</span></summary>
              {(result.stdout || result.stderr) ? <pre tabIndex={0} aria-label={'Output for ' + path}>
                {result.stdout && <span>{redact(result.stdout, credentials)}</span>}
                {result.stderr && <span className="test-error">{redact(result.stderr, credentials)}</span>}
              </pre> : <p>No output.</p>}
            </details>
            {result.status === 'failed' && <button className="cp-action test-fix" type="button" disabled={blocked || stale || fixBlocked}
              onClick={() => requestFix(testFixPrompt(result, credentials))}><Sparkles size={14} />Fix with agent</button>}
          </div>}
        </li>
      })}
    </ul>}
  </section>
}
