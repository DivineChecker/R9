import { account } from '../store/storage'
import { useRuntime } from '../store/state'
import { cleanPath } from '../workspace/paths'
import { terminalBase, prepareWorkspaceCopy } from './workspace'

export const builds = {
  build: 'npm run build', test: 'npm test', node: 'node --test', python: 'python3 -m unittest discover -v',
  typescript: 'tsc --noEmit', pytest: 'python3 -m pytest -q', install: 'Install dependencies', apk: 'Build Android debug APK',
}
export type BuildKind = keyof typeof builds
export type Job = { id: string; kind: BuildKind | 'agent'; provider?: string; model?: string; started: number; status: 'running' | 'passed' | 'failed' | 'canceled'; output?: string; input?: number; outputTokens?: number; filename?: string; size?: number; tested?: string[] }
export const requiresInstall = (kind: Job['kind']) => kind === 'install' || kind === 'apk'
export const availableBuilds = Object.keys(builds).filter(id => account === 'owner' || !requiresInstall(id as BuildKind)) as BuildKind[]

export function buildCopy(kind: BuildKind, files: Record<string, string>, keys: string[], directory: string, install: boolean) {
  const prefix = directory && directory !== '.' ? cleanPath(directory.replace(/\/$/, '')) + '/' : ''
  const selected = Object.entries(files).map(([path, data]) => {
    if (!path.startsWith(prefix)) throw Error('Select only files inside the project directory.')
    return [cleanPath(path.slice(prefix.length)), data]
  })
  const project = Object.fromEntries(selected)
  if (install) {
    const python = kind === 'python' || kind === 'pytest'
    if (kind === 'install' && !('package.json' in project || 'requirements.txt' in project))
      throw Error('Include package.json or requirements.txt in the project directory.')
    if (python && !('requirements.txt' in project)) throw Error('Include requirements.txt in the project directory.')
    if (!python && !requiresInstall(kind) && !('package.json' in project)) throw Error('Include package.json in the project directory.')
    for (const name of ['package-lock.json', 'npm-shrinkwrap.json']) {
      if (name in project && !('package.json' in project)) throw Error('Include package.json with ' + name + '.')
    }
  }
  const copy = prepareWorkspaceCopy(project, keys)
  if (copy.filtered) throw Error('Remove excluded files and credentials.')
  return copy.files
}

export function buildDescription(kind: BuildKind, install: boolean) {
  if (kind === 'apk') return 'Run trusted Gradle or Expo code with access to npm, Google, Maven Central and Gradle plugin servers. Requires the Android image. Debug APKs may need Metro.'
  if (kind === 'install') return 'Install package.json from npm and requirements.txt from PyPI in a disposable job. Download the generated npm lockfile here. Later jobs must install again.'
  if (!install) return kind === 'pytest'
    ? 'Run selected tests offline with preinstalled pytest. Enable dependency installation if your project imports extra packages.'
    : 'Run selected files in a temporary offline container with preinstalled tools only.'
  const source = kind === 'pytest' ? 'pytest and Python wheels from PyPI using requirements.txt'
    : kind === 'python' ? 'Python wheels from PyPI using requirements.txt'
    : 'npm packages with install scripts disabled, using npm ci with a lockfile or npm install without one'
  return 'Download ' + source + '. Then run project code offline in the same temporary container.'
}

async function request(path: string, body: object, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(path === '/jobs/download' ? 120000 : 15000)
  const response = await fetch(terminalBase + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Rev9-Account': account },
    credentials: 'same-origin', redirect: 'error', cache: 'no-store', body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  if (!response.ok && response.headers.get('content-type')?.includes('application/json'))
    throw Error((await response.json()).error || 'Job service unavailable.')
  return response
}

export async function jobRequest(path: string, body: object = {}, signal?: AbortSignal) {
  const response = await request(path, body, signal)
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) throw Error('Open the private Studio deployment to run background jobs.')
  return response.json()
}

export async function downloadJob(job: Job) {
  if (!job.filename || !['package-lock.json', 'app-debug.apk'].includes(job.filename)) throw Error('Unknown download.')
  const response = await request('/jobs/download', { id: job.id })
  if (!response.ok || response.headers.get('content-type') !== 'application/octet-stream') throw Error('Download unavailable.')
  const blob = await response.blob()
  if (!blob.size || blob.size !== job.size) throw Error('Incomplete download. Retry from Background jobs.')
  const url = URL.createObjectURL(blob)
  Object.assign(document.createElement('a'), { href: url, download: job.filename }).click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

export async function approvedBuild(kind: BuildKind, files: object[], signal: AbortSignal, install: boolean) {
  signal.throwIfAborted()
  useRuntime.setState({ stage: 'Starting build' })
  await jobRequest('/session', {}, signal)
  const id = (await jobRequest('/jobs/start', { kind, files, install }, signal)).id
  const cancel = () => { void jobRequest('/jobs/cancel', { id }).catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  const started = Date.now()
  try {
    for (;;) {
      signal.throwIfAborted()
      const { jobs } = await jobRequest('/jobs', {}, signal)
      const job = jobs.find((item: Job) => item.id === id) as Job | undefined
      if (!job) throw Error('Build result unavailable. Check background jobs.')
      if (job.status !== 'running') {
        useRuntime.setState({ stage: 'Build ' + job.status })
        return job
      }
      useRuntime.setState({ stage: 'Running build · ' + Math.floor((Date.now() - started) / 1000) + 's' })
      await new Promise(resolve => setTimeout(resolve, 1800))
    }
  } finally { signal.removeEventListener('abort', cancel) }
}
