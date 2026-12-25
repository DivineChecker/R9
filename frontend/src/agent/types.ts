import type { FileChange } from '../workspace/checkpoints'
export type ToolBlock = { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
export type TextBlock = { type: 'text'; text: string }
export type ToolResult = { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean }
export type Replay = { source: string; message: Record<string, unknown> }
export type ApiMessage = { replay?: Replay; role: 'user' | 'assistant'; content: string | (ToolBlock | TextBlock | ToolResult)[] }
export type BuildPolicy = 'ask' | 'status' | 'logs'
export type Approval = {
  providerId?: string; onReloadConsent?: (allow: boolean) => void
  onBuildApproval?: (retry: boolean, shareLogs: boolean) => void
  kind?: 'provider' | 'ssh'; title: string; description: string; detail: string; confirm: string; danger?: boolean; diff?: FileChange; decline?: string
}
export type Approve = (approval: Approval, signal?: AbortSignal) => Promise<boolean>
export type AgentMode = 'Code' | 'Ask' | 'Plan' | 'Autopilot'
export type Detail = 'Quick' | 'Standard' | 'Deep'
export type Effort = 'auto' | 'low' | 'medium' | 'high' | 'xhigh'
export type ChatOptions = { mode: AgentMode; detail: Detail; effort?: Effort }
