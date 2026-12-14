import type { Checkpoint, Snapshot } from '../workspace/checkpoints'
import type { Workspace } from './types'

export const FIRST_PROJECT = 'current'
export const PROJECT_NAME_LIMIT = 80
export type Project = { id: string; name: string }
export type ProjectDirectory = { active: string; projects: Project[] }
export type Baseline = { id: string; created: number; before: Snapshot; paused?: Snapshot }
export type ProjectHistory = { tasks: Checkpoint[]; baseline?: Baseline }
export type ProjectChange =
  | { kind: 'open' | 'delete'; id: string }
  | { kind: 'rename' | 'duplicate'; id: string; name: string }
  | { kind: 'create'; name: string; workspace?: Workspace }

export const emptyWorkspace: Workspace = {
  files: {}, folders: [], active: '', chat: [], threads: [], memory: '', summarized: 0, tokens: { input: 0, output: 0 },
}

export function projectName(value: string) {
  const name = value.trim().replace(/\s+/g, ' ')
  if (!name || name.length > PROJECT_NAME_LIMIT) throw new Error('Enter a project name of up to ' + PROJECT_NAME_LIMIT + ' characters.')
  return name
}
