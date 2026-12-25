import type { Usage } from '../agent/budget'
import type { PendingChecks } from '../agent/verification'
import type { Skill } from '../skills/catalog'
import type { GitHubSource } from '../github/repository'

import type { UsageLedger } from '../usage/ledger'
import type { Artifact } from '../artifacts/spec'
import type { ChatOptions } from '../agent/types'

export type FilesMap = Record<string, string>
export type CodePause = { interrupted?: true; options: ChatOptions; usage: Usage; checks: PendingChecks; goalId: string }
export type Chat = {
  pausedCode?: CodePause
  id: string; role: 'user' | 'assistant'; text: string
  webSources?: { title: string; url: string }[]; artifacts?: Artifact[]; outputLimit?: ChatOptions
}
export type PlanStep = { action: string; target: string }
export type LogItem = { id: string; at: string; text: string; kind: 'ok' | 'warn' | 'error' | 'info' }
export type TermItem = { id: string; text: string; kind: 'command' | 'stdout' | 'stderr' | 'meta' | 'ok' }

export type Workspace = {
  files: FilesMap; folders: string[]; active: string
  lastPassing?: { files: FilesMap; folders: string[]; active: string; created: number }
  projectNotes?: string
  skills?: Skill[]
  autoSkills?: boolean
  usage?: UsageLedger
  titles?: Record<string, string>
  chatVersions?: Record<string, { index: number; others: Thread[] }>
  github?: GitHubSource
  threads: Thread[]; chat: Chat[]; memory: string; summarized: number; tokens: { input: number; output: number }
}

export type ChatTree = Pick<Workspace, 'files' | 'folders' | 'active' | 'github' | 'lastPassing'>
export type Thread = { chat: Chat[]; memory: string; summarized: number; tree?: ChatTree; fileId?: string }
