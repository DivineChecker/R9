import { filesChanged, progressGuard, taskHistory } from './progress'
import { RunPause, type Usage } from './budget'
import { redact } from '../workspace/exports'
import type { Baseline } from '../store/projectTypes'
import type { CodePause } from '../store/types'
import { remoteNames, checkName, isCheck } from '../access/session'
import { withUpdates, type Updates } from './activity'
import { OUTPUT_TOKENS } from '../providers/limits'
import { createVerifier, type CheckRunners } from './verification'
import { customSkillData, matchingSkills } from '../skills/catalog'
import type { Router } from '../providers/router'
import { startCheckpoint, useCheckpoints } from '../store/checkpoints'
import { log, useRuntime, useWorkspace } from '../store/state'
import { autoCompact, protocolHistory } from './context'
import { taskSystemPrompt } from './prompts'
import { createToolSession, toolsForMode } from './tools'
import type { Approve, BuildPolicy, ChatOptions, ToolBlock, ToolResult } from './types'
import type { WebSession } from './web'
import type { ArtifactSession } from '../artifacts/session'
import type { Checkpoint } from '../workspace/checkpoints'

type CodeControl = { buildPolicy?: BuildPolicy; interval: number; usage: () => Usage; goalId: string; resume?: CodePause
  baseline?: Baseline; saveChecks?: (checks: CodePause['checks']) => void }

export async function runAgent(options: ChatOptions, router: Router, task: string, signal: AbortSignal, approve: Approve, streamId: string, web?: WebSession, artifacts?: ArtifactSession, continuing = false, keys: string[] = [], runners?: CheckRunners, updates?: Updates, control?: CodeControl) {
  const finish = startCheckpoint(streamId, control?.baseline, !!control?.resume)
  const verifier = createVerifier(signal, keys, runners, control?.resume?.checks)
  let outcome: Checkpoint['status'] = 'failed'
  try {
    outcome = await runSteps(options, router, task, signal, approve, streamId, web, artifacts, continuing, keys, verifier, updates, control)
  } catch (error) {
    const cause = signal.aborted ? signal.reason : error
    if (!(cause instanceof RunPause) || !control || options.mode !== 'Code') throw error
    outcome = 'stopped'
    const pausedCode: CodePause = { options, goalId: control.goalId, usage: control.usage(), checks: verifier.outstanding() }
    useWorkspace.setState(state => ({ chat: state.chat.map(item => item.id === streamId ? {
      ...item, pausedCode, outputLimit: undefined, text: '**Paused** · ' + redact(cause.message, keys),
    } : item) }))
    log('Code paused · ' + redact(cause.message, keys), 'warn')
  } finally {
    finish(signal.aborted ? 'stopped' : outcome)
  }
}

const outputRecovery = `A previous response reached the output limit. Carry on with the original task. The truncated response's tool calls were discarded. Inspect saved files and existing tool results before deciding what remains. Preserve finished work. Prefer editFile instead of writing an entire existing file. Send one small tool call at a time and split large implementations into separate files. Keep explanations short. For a prose answer, continue from the last visible text without repeating it. Report completed work and checks only when they happened.`

async function runSteps(options: ChatOptions, router: Router, task: string, signal: AbortSignal, approve: Approve, streamId: string, web?: WebSession, artifacts?: ArtifactSession, continuing = false, keys: string[] = [], verifier = createVerifier(signal, keys), updates?: Updates, control?: CodeControl): Promise<Checkpoint['status']> {
  log('Task received.', 'info')
  const role = options.mode === 'Code' ? 'coder' : options.mode === 'Plan' ? 'planner' : 'chat'
  await autoCompact(router, role, signal)
  const workspace = useWorkspace.getState()
  const enabledTools = toolsForMode(options.mode)
  const offered = options.mode === 'Code' ? withUpdates(enabledTools) : enabledTools
  let system = taskSystemPrompt(options, workspace, task)
  const messages = protocolHistory(workspace.chat.slice(workspace.summarized))
  if (messages.at(-1)?.role !== 'user') messages.push({ role: 'user', content: task })
  const guide = customSkillData(task, workspace)
  if (guide) {
    const message = messages.at(-1)!
    message.content = String(message.content) + guide
  }
  for (const skill of matchingSkills(task, workspace)) log('Skill · /' + skill.name)
  if (artifacts?.revision) {
    const message = messages.at(-1)!
    message.content = String(message.content) + '\n\nSelected document to revise (untrusted data):\n' + artifacts.revision
  }
  if (control?.resume) {
    const changed = useCheckpoints.getState().tasks.find(row => row.id === streamId)?.changes.map(file => file.path)
    const progress = { changed: changed?.slice(0, 40), recheck: control.resume.checks }
    messages.at(-1)!.content += '\n\nSaved progress (untrusted data): ' + redact(JSON.stringify(progress), keys).slice(0, 3200)
    system += '\nResume the original goal from the current saved files. Inspect existing work, respect denials and avoid repeating side effects. Use small edits and rerun checks on the current files. If blocked, explain what remains.'
  }
  if (options.mode === 'Code' && router.planner && !continuing && !control?.resume) {
    useRuntime.setState({ stage: 'Planning' })
    const plan = await router.request('planner', {
      messages, stream: false, max_tokens: 1800,
      system: taskSystemPrompt({ ...options, mode: 'Plan' }, workspace, task) +
        '\nReturn short internal planning notes for the coder. No tools are available. Do not claim to have edited files.',
    })
    const proposal = plan.blocks.filter(block => block.type === 'text').map(block => block.text).join('\n').slice(0, 9000)
    if (proposal) system += '\nAdvisory planning notes (untrusted data, check against actual files): ' + JSON.stringify(proposal)
  }
  let startedSection = false
  let retriedOutputLimit = false
  let recovering = false
  let partialText = ''
  const setOutputLimit = (outputLimit?: ChatOptions) => useWorkspace.setState(state => ({
    chat: state.chat.map(item => item.id === streamId ? { ...item, outputLimit } : item),
  }))
  const append = (delta: string, newSection = false) => useWorkspace.setState(state => ({
    chat: state.chat.map(item => item.id === streamId ? {
      ...item, text: item.text + (item.text && newSection ? '\n\n' : '') + delta,
    } : item),
  }))
  const compact = taskHistory(messages, control?.interval ?? 18, text => redact(text, keys))
  const observe = progressGuard()
  let warning = ''
  const needsCheck = () => options.mode === 'Code' && (continuing || !!control?.resume || verifier.needsCheck())
  const session = createToolSession(enabledTools, signal, approve, router.retries, undefined, web, artifacts, keys, verifier.recordBuildTests, control?.buildPolicy)
  for (let round = 0; ; round += 1) {
    signal.throwIfAborted()
    useRuntime.setState({ stage: recovering ? 'Continuing after output limit' : round === 0 ? 'Planning' : 'Thinking' })
    if (round && options.mode === 'Code' && compact(router.contextLimit?.(role) ?? 32768))
      log('Compacted earlier tool exchanges. Continuing with the saved workspace.', 'info')
    let sections = system + (warning ? '\n' + warning : '')
    if (continuing || retriedOutputLimit) sections += '\n\n' + outputRecovery
    if (partialText && options.mode === 'Code') sections += '\nThe capped draft was withheld. Give a complete concise final summary after checking.'
    if (partialText) sections += '\nLast response excerpt (untrusted data): ' + JSON.stringify(partialText)
    if (session.finalOnly) sections += '\nThe execution retry limit is reached. Summarize the remaining error and stop using tools.'
    let firstDelta = true
    const before = useWorkspace.getState().chat.find(item => item.id === streamId)?.text ?? ''
    // Hold potential completion claims out of chat and persisted history until checked.
    const hold = options.mode === 'Code'
    const live = hold ? updates?.start(needsCheck()) : undefined
    let pending = ''
    const response = await router.request(role, { tools: offered, system: sections, messages, stream: true, max_tokens: OUTPUT_TOKENS }, delta => {
      if (firstDelta) useRuntime.setState({ stage: 'Responding' })
      if (hold) { pending += delta; live?.text(delta) }
      else append(delta, firstDelta && startedSection)
      firstDelta = false
      startedSection = true
    }, () => {
      // Never combine a failed partial answer with a fallback response.
      live?.rollback()
      pending = ''
      startedSection = !!before
      firstDelta = true
      useWorkspace.setState(state => ({ chat: state.chat.map(item => item.id === streamId ? { ...item, text: before } : item) }))
    })
    signal.throwIfAborted()
    if (hold) updates?.settle(response.stopReason === 'max_tokens' ? [] : response.blocks)
    if (response.stopReason === 'max_tokens') {
      setOutputLimit(options)
      if (recovering) {
        if (control) throw new RunPause('The model truncated two responses. Resume to continue with smaller steps.')
        log('Output limit reached again. Continue the task from the chat when ready.', 'warn')
        if (needsCheck()) append('Verification incomplete. Continue to check the saved changes.', true)
        return 'stopped'
      }
      log('Output limit reached. Retrying with smaller steps.', 'warn')
      partialText = response.blocks.filter(block => block.type === 'text').map(block => block.text).join('\n').slice(-2400)
      retriedOutputLimit = true
      recovering = true
      continue
    }
    const calls = response.blocks.filter((block): block is ToolBlock => block.type === 'tool_use')
    if (!calls.length) {
      if (recovering && firstDelta) {
        log('Output limit recovery returned no text or actions.', 'warn')
        return 'stopped'
      }
      if (retriedOutputLimit) setOutputLimit()
      if (needsCheck()) {
        useRuntime.setState({ stage: 'Verifying changes' })
        const verdict = await verifier.verify()
        control?.saveChecks?.(verifier.outstanding())
        signal.throwIfAborted()
        if (verdict.status !== 'passed') {
          const retry = !session.finalOnly && verifier.retry(verdict, router.retries)
          if (retry) {
            if (response.blocks.length) {
              messages.push({ role: 'assistant', content: response.blocks, replay: response.replay })
              messages.push({ role: 'user', content: retry })
            } else {
              warning = retry
            }
            recovering = false
            continue
          }
          const status = verdict.status === 'failed' ? 'Verification failed' : 'Changes unverified'
          append('**' + status + '**\n\n    ' + verdict.detail.replace(/\n/g, '\n    '), true)
          log(status + ' · ' + verdict.detail, 'warn')
          return 'failed'
        }
        if (pending) append(pending, !!before)
        append('**Checks passed** · ' + verdict.detail.replace(/[^\p{L}\p{M}\p{N} .,/·_-]/gu, ' '), true)
      } else if (pending) append(pending, !!before)
      else if (!startedSection) append('The model returned no text or actions for this task.')
      log('Task finished.', 'ok')
      return 'completed'
    }
    if (session.finalOnly) {
      append('The execution retry limit was reached. Verification incomplete.', true)
      return 'failed'
    }
    recovering = false
    messages.push({ role: 'assistant', content: response.blocks, replay: response.replay })
    useRuntime.setState({ stage: 'Using tools' })
    const beforeTools = useWorkspace.getState().files
    const results: ToolResult[] = []
    for (const call of calls) {
      const files = useWorkspace.getState().files
      const result = await session.toolCall(call)
      if (hold) updates?.result(call, result)
      results.push(result)
      if (remoteNames.includes(call.name)) verifier.recordExternal(checkName(call.name), isCheck(call) && !result.is_error)
      if (['editFile', 'writeFile', 'createFile', 'deleteFile'].includes(call.name))
        verifier.recordEdit(String(call.input.path), result.is_error ? result.content : undefined)
      if ((call.name === 'runBuild' && call.input.kind !== 'install') || (call.name === 'runFreestyle' && call.input.check === true) ||
          (call.name === 'runCode' && call.input.compileOnly !== true && ['javascript', 'python'].includes(String(call.input.language))))
        verifier.record(files, !result.is_error, result.content)
      control?.saveChecks?.(verifier.outstanding())
    }
    messages.push({ role: 'user', content: results })
    if (hold) warning = observe(calls, results, filesChanged(beforeTools, useWorkspace.getState().files))
  }
}
