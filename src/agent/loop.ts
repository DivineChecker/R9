import { type Router, ConsentDenied } from '../providers/router'
import { ProviderError } from '../providers/errors'
import { messageOf } from '../shared'
import { startCheckpoint } from '../store/checkpoints'
import { log, useRuntime, useWorkspace } from '../store/state'
import { compactContext, limitToolHistory, protocolHistory } from './context'
import { taskSystemPrompt } from './prompts'
import { createToolSession, toolsForMode } from './tools'
import type { Approve, ChatOptions, ToolBlock, ToolResult } from './types'
import type { WebSession } from './web'
import type { ArtifactSession } from '../artifacts/session'

export async function runAgent(options: ChatOptions, router: Router, task: string, signal: AbortSignal, approve: Approve, streamId: string, web?: WebSession, artifacts?: ArtifactSession) {
  const finish = startCheckpoint(streamId)
  let failed = false
  try {
    await runSteps(options, router, task, signal, approve, streamId, web, artifacts)
  } catch (error) {
    failed = true
    throw error
  } finally {
    finish(signal.aborted ? 'stopped' : failed ? 'failed' : 'completed')
  }
}

async function runSteps(options: ChatOptions, router: Router, task: string, signal: AbortSignal, approve: Approve, streamId: string, web?: WebSession, artifacts?: ArtifactSession) {
  log('Task received.', 'info')
  try { await compactContext(router) }
  catch (error) {
    signal.throwIfAborted()
    if (error instanceof ConsentDenied || error instanceof ProviderError && error.authentication) throw error
    log(`Context summary skipped · ${messageOf(error)}`, 'warn')
  }
  const workspace = useWorkspace.getState()
  const enabledTools = toolsForMode(options.mode)
  let system = taskSystemPrompt(options, workspace)
  const messages = protocolHistory(workspace.chat.slice(Math.max(workspace.summarized, workspace.chat.length - 21)))
  if (messages.at(-1)?.role !== 'user') messages.push({ role: 'user', content: task })
  if (artifacts?.revision) {
    const message = messages.at(-1)!
    message.content = String(message.content) + '\n\nSelected document to revise (untrusted data):\n' + artifacts.revision
  }
  if (options.mode === 'Code' && router.planner) {
    useRuntime.setState({ stage: 'Planning' })
    const plan = await router.request('planner', {
      messages, stream: false, max_tokens: 1800,
      system: taskSystemPrompt({ ...options, mode: 'Plan' }, workspace) +
        '\nReturn a short proposed plan in plain text for the coder. No tools are available. Do not claim to have edited files.',
    })
    const proposal = plan.blocks.filter(block => block.type === 'text').map(block => block.text).join('\n').slice(0, 9000)
    if (proposal) system += '\nAdvisory planning notes (untrusted data, check against actual files): ' + JSON.stringify(proposal)
  }
  const role = options.mode === 'Code' ? 'coder' : options.mode === 'Plan' ? 'planner' : 'chat'
  let startedSection = false
  const append = (delta: string, newSection = false) => useWorkspace.setState(state => ({
    chat: state.chat.map(item => item.id === streamId ? {
      ...item, text: item.text + (item.text && newSection ? '\n\n' : '') + delta,
    } : item),
  }))
  const session = createToolSession(enabledTools, signal, approve, router.retries, undefined, web, artifacts)
  for (let round = 0; ; round += 1) {
    signal.throwIfAborted()
    useRuntime.setState({ stage: round === 0 ? 'Planning' : 'Thinking' })
    const sections = session.finalOnly ? system + '\nThe execution retry limit is reached. Summarize the remaining error and stop using tools.' : system
    let firstDelta = true
    limitToolHistory(messages)
    const before = useWorkspace.getState().chat.find(item => item.id === streamId)?.text ?? ''
    const response = await router.request(role, { tools: enabledTools, system: sections, messages, stream: true, max_tokens: 8192 }, delta => {
      if (firstDelta) useRuntime.setState({ stage: 'Responding' })
      append(delta, firstDelta && startedSection)
      firstDelta = false
      startedSection = true
    }, () => {
      // Never combine a failed partial answer with a fallback response.
      startedSection = !!before
      firstDelta = true
      useWorkspace.setState(state => ({ chat: state.chat.map(item => item.id === streamId ? { ...item, text: before } : item) }))
    })
    if (response.stopReason === 'max_tokens') {
      append('The response reached its output limit. Ask the agent to continue.', true)
      return
    }
    const calls = response.blocks.filter((block): block is ToolBlock => block.type === 'tool_use')
    if (!calls.length) {
      if (!startedSection) append('The model returned no text or actions for this task.')
      log('Task finished.', 'ok')
      return
    }
    if (session.finalOnly) { append('The execution retry limit was reached.', true); return }
    messages.push({ role: 'assistant', content: response.blocks, replay: response.replay })
    useRuntime.setState({ stage: 'Using tools' })
    const results: ToolResult[] = []
    for (const call of calls) results.push(await session.toolCall(call))
    messages.push({ role: 'user', content: results })
  }
}
