import type { execute } from '../../sandbox/runner'
import { checkedPath } from '../../sandbox/outputs'
import { messageOf, own } from '../../shared'
import { useEditor } from '../../store/editor'
import { useWorkspace } from '../../store/state'
import type { AutoRun } from '../../store/autopilot'
import type { FileChange } from '../../workspace/checkpoints'
import type { Router } from '../../providers/router'
import { fields, textParam } from '../tools'
import type { Approve, ToolBlock, ToolResult } from '../types'
import { runSubagent } from './subagent'
import { assignedWorkspace, planAgentMerge } from './workspace'
import { agentApproval } from './routing'
import { agentLabel, agentLimit, agentRoles, type AgentRole, type AgentStatus } from './types'

const string = { type: 'string' }
export const delegationTools = [
  { name: 'spawnAgent', description: 'Delegate an independent subtask. Send independent spawnAgent calls together to run in parallel. Assign exact file paths, including any files the subagent may need to create. Returns an ID and a structured report. Children cannot delegate.',
    input_schema: fields({ role: { type: 'string', enum: agentRoles }, task: string, files: { type: 'array', items: string, maxItems: 64 }, model: string }, ['role', 'task', 'files']) },
  { name: 'mergeAgentChanges', description: 'Apply a coder proposal if it does not conflict with live edits. Review returned conflict paths before making further edits. Run runCheck on the merged workspace.',
    input_schema: fields({ agentId: string }, ['agentId']) },
  { name: 'readAgentChange', description: 'Read proposed content for one changed path, including when a merge encounters a conflict.',
    input_schema: fields({ agentId: string, path: string, offset: { type: 'integer', minimum: 0 } }, ['agentId', 'path']) },
]
export type OpenAgentRouter = (agent: AgentStatus, model: string | undefined, step: (text: string) => void) => Router
const result = (call: ToolBlock, value: unknown, error = false): ToolResult => ({
  type: 'tool_result', tool_use_id: call.id, content: typeof value === 'string' ? value : JSON.stringify(value), ...(error ? { is_error: true } : {}),
})

export function createDelegation({ get, update, signal, approve, openRouter, clean, runSandbox }: {
  get: () => AutoRun; update: (patch: Partial<AutoRun>) => void; signal: AbortSignal; approve: Approve
  openRouter: OpenAgentRouter; clean: (text: string) => string; runSandbox?: typeof execute
}) {
  const staged = new Map<string, FileChange[]>()
  const max = agentLimit(get().config.maxAgents)
  const rows = () => get().agents ?? []
  function amend(id: string, patch: Partial<AgentStatus>) {
    update({ agents: rows().map(agent => agent.id === id ? { ...agent, ...patch } : agent) })
  }

  async function batch(calls: ToolBlock[]) {
    if (!max || get().steps.length < 2)
      return calls.map(call => result(call, 'Work on this task directly. Delegation needs at least two independent plan steps and enabled subagents.', true))
    const answers: ToolResult[] = []
    const base = useWorkspace.getState()
    const queued = calls.flatMap((call, index) => {
      try {
        const role = agentRoles.find(role => role === call.input.role)
        const task = clean(textParam(call.input, 'task', 2500)).trim()
        if (!role || !task || !Array.isArray(call.input.files) || call.input.files.length > 64)
          throw new Error('Choose a role, a task and up to 64 assigned file paths.')
        const paths = [...new Set(call.input.files.map(checkedPath))]
        if (paths.some(path => clean(path) !== path)) throw new Error('Use assigned paths without sensitive values.')
        const model = call.input.model === undefined ? undefined : textParam(call.input, 'model', 250).trim()
        const reportLimit = get().config.autoContinue === false ? get().config.limits.rounds : 100
        if (rows().length >= reportLimit) throw new Error('The agent report limit was reached. Complete the rest directly.')
        const agent: AgentStatus = { id: String(rows().length + 1), role, task: task.slice(0, 180),
          status: 'queued', step: 'Waiting for a slot', tokens: 0 }
        update({ agents: [...rows(), agent] })
        return [{ index, call, agent, model, paths, task }]
      } catch (error) {
        answers[index] = result(call, clean(messageOf(error)), true)
        return []
      }
    })
    let next = 0
    const workers = Array.from({ length: Math.min(max, queued.length) }, async () => {
      while (next < queued.length) {
        const job = queued[next++]
        const { id, role } = job.agent
        const label = agentLabel(job.agent)
        const step = (text: string) => amend(id, { step: clean(text).slice(0, 220) })
        try {
          signal.throwIfAborted()
          amend(id, { status: 'running', step: 'Starting' })
          const router = openRouter(job.agent, job.model, step)
          const { report, changes } = await runSubagent({ role, task: job.task, paths: job.paths,
            workspace: assignedWorkspace(base, job.paths), interval: get().config.limits.rounds, label, router, signal, approve: agentApproval(approve, label),
            allowDelete: get().config.allowDelete, step, clean, runSandbox })
          signal.throwIfAborted()
          if (changes.length) staged.set(id, changes)
          amend(id, { status: 'completed', step: changes.length ? 'Changes ready to merge' : 'Report ready', report })
          answers[job.index] = result(job.call, { agentId: id, role, ...report })
        } catch (error) {
          const stopped = signal.aborted
          const report = { did: stopped ? 'Stopped' : 'Subtask did not complete', changed: [], failed: [clean(messageOf(error)).slice(0, 500)] }
          amend(id, { status: stopped ? 'stopped' : 'failed', step: report.failed[0], report })
          answers[job.index] = result(job.call, { agentId: id, role, ...report }, true)
        }
      }
    })
    const settled = await Promise.allSettled(workers)
    signal.throwIfAborted()
    const rejected = settled.find(item => item.status === 'rejected')
    if (rejected) throw rejected.reason
    return answers
  }

  function review(call: ToolBlock) {
    signal.throwIfAborted()
    try {
      const id = textParam(call.input, 'agentId', 12)
      const changes = staged.get(id)
      if (!changes) throw new Error('This agent has no unmerged changes.')
      if (call.name === 'readAgentChange') {
        const path = checkedPath(call.input.path)
        const change = changes.find(item => item.path === path)
        if (!change) throw new Error('The subagent did not change that path.')
        const offset = Number.isSafeInteger(call.input.offset) ? Math.max(0, Number(call.input.offset)) : 0
        return result(call, { path, deleted: change.after === null, offset, length: change.after?.length ?? 0,
          proposed: change.after === null ? null : clean(change.after.slice(offset, offset + 6000)) })
      }

      const current = useWorkspace.getState()
      const { tree, conflicts, applied } = planAgentMerge(current, useEditor.getState(), changes)
      if (!tree) {
        amend(id, { status: 'conflict', step: 'Merge requires review · ' + conflicts.slice(0, 5).join(', ') })
        return result(call, { agentId: id, conflicts, detail: 'Workspace unchanged. Read the current files and proposed changes before resolving.' }, true)
      }
      if (applied.length) {
        useWorkspace.setState({ ...tree, active: own(tree.files, current.active) ? current.active : '' })
        update({ checks: get().checks.map(check => ({ ...check, version: '' })) })
      }
      staged.delete(id)
      amend(id, { status: 'merged', step: applied.length ? 'Merged into workspace' : 'Changes already present' })
      return result(call, { agentId: id, merged: applied, rerunChecks: !!applied.length })
    } catch (error) { return result(call, clean(messageOf(error)), true) }
  }

  function close() {
    const pending = rows().map(agent => staged.has(agent.id) || agent.status === 'queued' || agent.status === 'running'
      ? { ...agent, status: staged.has(agent.id) ? 'discarded' as const : 'stopped' as const,
        step: staged.has(agent.id) ? 'Unmerged proposal discarded' : 'Run stopped' }
      : agent)
    if (staged.size || pending.some((agent, index) => agent !== rows()[index])) update({ agents: pending })
    staged.clear()
  }

  return { max, batch, review, close }
}
