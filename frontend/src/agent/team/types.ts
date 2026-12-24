export const agentRoles = ['explorer', 'coder', 'tester', 'reviewer'] as const
export type AgentRole = typeof agentRoles[number]
export type AgentReport = { did: string; changed: string[]; failed: string[] }
export type AgentStatus = {
  id: string; role: AgentRole; task: string
  status: 'queued' | 'running' | 'completed' | 'failed' | 'stopped' | 'conflict' | 'merged' | 'discarded'
  step: string; tokens: number; report?: AgentReport
}
export function agentLimit(configured: number | undefined) {
  return typeof configured === 'number' && Number.isInteger(configured) && configured >= 0 && configured <= 3 ? configured : 3
}
export const agentLabel = (agent: Pick<AgentStatus, 'role' | 'id'>) =>
  agent.role[0].toUpperCase() + agent.role.slice(1) + ' ' + agent.id
