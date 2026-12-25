import type { BuildPolicy, ChatOptions } from '../agent/types'
import type { AgentStatus } from '../agent/team/types'
import { create } from 'zustand'
import { defaultLimits, emptyUsage, type Limits, type Usage } from '../agent/budget'
import { FIRST_PROJECT } from './projectTypes'
import { accountKey, getSaved, setSaved } from './storage'

const key = 'rev9-studio-autopilot-v1'
export type RunConfig = { limits: Limits; autoContinue?: boolean; spendLimit?: number; maxAgents?: number; allowDelete: boolean; allowWikipedia: boolean }
export const defaultConfig: RunConfig = { limits: defaultLimits, autoContinue: true, allowDelete: false, allowWikipedia: false }
export const stepStates = ['pending', 'running', 'done', 'blocked'] as const
export type Step = { title: string; status: typeof stepStates[number] }
export type Check = { name: string; ok: boolean; detail: string; version: string }
export type RunStatus = 'running' | 'paused' | 'stopped' | 'limited' | 'failed' | 'verified' | 'unverified'
export type AutoRun = {
  id: string; thread: string; goalId: string; config: RunConfig; detail: ChatOptions['detail']; effort?: ChatOptions['effort']
  status: RunStatus; reason: string; steps: Step[]; checks: Check[]; failures: Record<string, number>
  elapsedMs: number; usage: Usage; checkpointReady: boolean; agents?: AgentStatus[]
}

const defaults = { config: defaultConfig, run: null }
const globalSettings = () => getSaved<{ config: RunConfig; run: AutoRun | null }>(key, defaults)
// Build trust belongs to this account and project, never to shared run defaults
// or an imported chat. Read it again on resume so revocation takes effect.
const legacyBuildKey = (id: string) => key + ':builds:' + id
const buildKey = (id: string) => key + ':project-builds:' + id
export function buildPolicy(id: string, mode: 'Code' | 'Autopilot' = 'Code'): BuildPolicy {
  // Existing approvals only covered Autopilot. Extend them to Code only by explicit choice.
  const legacy = mode === 'Autopilot' ? getSaved<unknown>(legacyBuildKey(id), 'ask') : 'ask'
  const saved = getSaved<unknown>(buildKey(id), legacy)
  return saved === 'status' || saved === 'logs' ? saved : 'ask'
}
export const saveBuildPolicy = (id: string, policy: BuildPolicy) => setSaved(buildKey(id), policy)

const runKey = (id: string) => key + ':' + id
let projectId = FIRST_PROJECT

export const useAutopilot = create<{ config: RunConfig; run: AutoRun | null; storageLost: boolean }>(() => ({
  ...defaults, storageLost: false,
}))

export function activateAutopilot(id: string) {
  projectId = id
  const settings = globalSettings()
  const saved = id === FIRST_PROJECT ? settings.run : getSaved<AutoRun | null>(runKey(id), null)
  const run: AutoRun | null = saved?.status === 'running'
    ? { ...saved, status: 'paused', reason: 'Interrupted by reload. Resume to continue from the saved workspace.',
        agents: saved.agents?.map(agent => {
          if (agent.status === 'queued' || agent.status === 'running') return { ...agent, status: 'stopped', step: 'Interrupted by reload' }
          if ((agent.status === 'completed' || agent.status === 'conflict') && agent.report?.changed.length)
            return { ...agent, status: 'discarded', step: 'Unmerged changes discarded on reload' }
          return agent
        }),
      }
    : saved
  useAutopilot.setState({ config: settings.config, run, storageLost: false })
}

export function forgetAutopilot(id: string) {
  try {
    localStorage.removeItem(accountKey(buildKey(id)))
    localStorage.removeItem(accountKey(legacyBuildKey(id)))
    if (id === FIRST_PROJECT) setSaved(key, { ...globalSettings(), run: null })
    else localStorage.removeItem(accountKey(runKey(id)))
  } catch { /* The removed project's ID won't be reused. */ }
}

export function newRun(data: Pick<AutoRun, 'id' | 'thread' | 'goalId' | 'detail' | 'effort' | 'config'>): AutoRun {
  return {
    ...data, status: 'running', reason: '', steps: [], checks: [], failures: {},
    elapsedMs: 0, usage: emptyUsage, checkpointReady: false,
  }
}

export function saveAutopilot(data: Partial<Pick<ReturnType<typeof useAutopilot.getState>, 'run' | 'config'>>) {
  const { config, run } = { ...useAutopilot.getState(), ...data }
  const ok = projectId === FIRST_PROJECT
    ? setSaved(key, { config, run })
    : (!data.config || setSaved(key, { ...globalSettings(), config })) &&
      (!Object.hasOwn(data, 'run') || setSaved(runKey(projectId), run))
  useAutopilot.setState({ config, run, storageLost: !ok })
  return ok
}

export function updateRun(id: string, progress: Partial<AutoRun>) {
  const { run } = useAutopilot.getState()
  if (!run || run.id !== id) throw new Error('The Autopilot run is no longer active.')
  const next = { ...run, ...progress }
  if (!saveAutopilot({ run: next })) throw new Error('Browser storage could not save Autopilot progress.')
  return next
}
