import { account } from '../store/storage'
import { terminalBase } from './workspace'
export const builds = { build: 'npm run build', test: 'npm test', node: 'node --test', python: 'python3 -m unittest discover -v', typescript: 'tsc --noEmit' }
export type BuildKind = keyof typeof builds
export type Job = { id: string; kind: BuildKind | 'agent'; provider?: string; model?: string; started: number; status: 'running' | 'passed' | 'failed' | 'canceled'; output?: string; input?: number; outputTokens?: number }
export async function jobRequest(path: string, body: object = {}, signal?: AbortSignal) {
  const response = await fetch(terminalBase + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Rev9-Account': account },
    credentials: 'same-origin', redirect: 'error', cache: 'no-store', body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
  })
  if (!response.headers.get('content-type')?.includes('application/json')) throw Error('Open the private Weeny deployment to run background jobs.')
  const data = await response.json()
  if (!response.ok) throw Error(data.error || 'Job service unavailable.')
  return data
}

export async function approvedBuild(kind: BuildKind, files: object[], signal: AbortSignal) {
  await jobRequest('/session', {}, signal)
  const id = (await jobRequest('/jobs/start', { kind, files }, signal)).id
  const cancel = () => { void jobRequest('/jobs/cancel', { id }).catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    for (;;) {
      signal.throwIfAborted()
      const { jobs } = await jobRequest('/jobs', {}, signal)
      const job = jobs.find((item: Job) => item.id === id) as Job | undefined
      if (!job) throw Error('Build result unavailable. Check background jobs.')
      if (job.status !== 'running') return job
      await new Promise(resolve => setTimeout(resolve, 1800))
    }
  } finally { signal.removeEventListener('abort', cancel) }
}
