import { ArrowRight, ChevronDown, ChevronLeft, ChevronRight, Pencil, RotateCw, Sparkles } from 'lucide-react'
import { Fragment, type FormEvent, useEffect, useMemo, useRef, useState } from 'react'
import { Thinking } from './Thinking'
import { trackActivity, useActivity } from '../agent/activity'
import { inactivityTimer } from '../agent/inactivity'
import { ChatContent } from './ChatContent'
import { continuationOptions, CONTINUE_PROMPT, reviseChat, MAX_CHAT_PROMPT, revisionPrompt, type ChatRevision } from '../chat/threads'
import { DownloadContext, downloads } from './Downloads'
import { redact, redactKnownCredentials } from '../workspace/exports'
import { useEditor } from '../store/editor'
import { compactContext } from '../agent/context'
import { reloadConnection, takeReload, watchReload } from '../agent/recovery'
import type { CodePause } from '../store/types'
import { runAgent } from '../agent/loop'
import { createWebSession, emptyWebSettings, newWebTaskAccess, publicSourceURL, webModelPreference, webPreference, type WebSettings } from '../agent/web'
import { WebAccessSettings } from './WebSettings'
import { artifactSession } from '../artifacts/session'
import { safeSources, type Artifact } from '../artifacts/spec'
import { ArtifactCard, ArtifactPreview } from './Artifacts'
import { PauseRun, runAutopilot, runSummary, StopRun, workspaceVersion } from '../agent/autopilot'
import { account } from '../store/storage'
import { detachTemporary, needsSSH, sshApproval, useAccess } from '../access/session'
import { SSHLogin } from './SSHLogin'
import { agentApproval, serialApprovals, subagentTarget } from '../agent/team/routing'
import { agentLabel } from '../agent/team/types'
import type { OpenAgentRouter } from '../agent/team/delegation'
import { priceFor, refreshRates, useRates } from '../usage/pricing'
import { addEstimate } from '../usage/ledger'
import { emptyUsage, enforceLimits, LimitReached, RunPause, type BeforeSend } from '../agent/budget'
import { buildPolicy, saveBuildPolicy, newRun, saveAutopilot, updateRun, useAutopilot, type AutoRun, type RunStatus } from '../store/autopilot'
import { RunPanel, RunSettings } from './Autopilot'
import type { Approval, Approve, ChatOptions } from '../agent/types'
import { allModels } from '../providers/catalog'
import { useConnections } from '../providers/useConnections'
import { createRouter, primary } from '../providers/router'
import { displayName } from '../providers/directory'
import { messageOf, uid } from '../shared'
import { log, switchThread, switchVersion, useRuntime, useWorkspace } from '../store/state'
import { flushWorkspace, useProjects, useWorkspaceStorage } from '../store/workspaceStorage'
import { CHAT_OPTIONS_KEY, getSaved, setSaved } from '../store/storage'
import { prepareAutopilotCheckpoint, prepareCodeCheckpoint, saveAutopilotPause, startCheckpoint, useCheckpoints } from '../store/checkpoints'
import { TaskEstimate, UsageProfiles } from './Usage'
import { LineDiff, TaskChanges } from './Checkpoints'
import { PendingFiles } from './PendingFiles'
import { ChatHome } from './ChatHome'
import { Modal } from './common'
import { ModelPicker, modelTitle, QuickModels } from './Models'
import { ProviderSettings } from './ProviderSettings'
import { DRAFT } from '../studio/Landing'
import type { useAutopilotJob } from '../studio/useAutopilotJob'

type PromptState = Approval & { id: string; resolve: (answer: boolean) => void }

const useNoServerJob = () => undefined

export function App({ useServerJob }: { useServerJob?: typeof useAutopilotJob } = {}) {
  // The owner-key deployment has no Clerk session or hosted job API.
  const useJob = useServerJob ?? useNoServerJob
  const [options, setOptions] = useState<ChatOptions>(() => {
    const saved = getSaved<ChatOptions>(CHAT_OPTIONS_KEY, { mode: useServerJob ? 'Autopilot' : 'Code', detail: 'Standard' })
    if (!useServerJob) return saved
    if (getSaved('autopilot-default', false)) return saved
    setSaved('autopilot-default', true)
    return { ...saved, mode: 'Autopilot' }
  })
  useEffect(() => { setSaved(CHAT_OPTIONS_KEY, options) }, [options])
  const chat = useWorkspace(state => state.chat)
  const memory = useWorkspace(state => state.memory)
  const summarized = useWorkspace(state => state.summarized)
  const versions = useWorkspace(state => state.chatVersions?.[state.chat[0]?.id])
  const ledger = useWorkspace(state => state.usage)
  const runtime = useRuntime()
  const liveActivity = useActivity(state => runtime.taskId ? state[runtime.taskId] : undefined)
  const { config, run, storageLost } = useAutopilot()
  const [runSettings, setRunSettings] = useState(false)
  const checkpoints = useCheckpoints(state => state.tasks)
  const manager = useConnections(notify)
  const feed = useRates(state => state.feed)
  const usageProfiles = useMemo(() => manager.directory.profiles.map(profile => ({
    id: profile.id, provider: profile.provider, label: displayName(profile),
    model: profile.model, endpoint: profile.endpoint, prefs: profile.prefs,
  })), [manager.directory.profiles, feed])
  useEffect(() => {
    void refreshRates()
    const timer = setInterval(() => void refreshRates(), 60000)
    return () => clearInterval(timer)
  }, [])
  const connection = manager.active
  const [settings, setSettings] = useState(false)
  const [webOpen, setWebOpen] = useState(false)
  const [webSettings, setWebSettings] = useState<WebSettings>(() => {
    const saved = getSaved<Pick<WebSettings, 'target' | 'autoSearch'> | null>(webModelPreference, null)
    return { ...emptyWebSettings, target: saved?.target,
      autoSearch: saved?.target ? saved.autoSearch === true : getSaved<boolean>(webPreference, false) === true }
  })
  const webTask = useRef<{ id: string; access: ReturnType<typeof newWebTaskAccess> } | null>(null)
  const [picker, setPicker] = useState<'all' | 'enabled' | null>(null)
  const [managedId, setManagedId] = useState('')
  const managed = manager.directory.profiles.find(p => p.id === managedId) ?? connection
  const status = manager.status[managed.id]
  const target = primary(manager.directory, (options.mode === 'Code' || options.mode === 'Autopilot') ? 'coder' : options.mode === 'Plan' ? 'planner' : 'chat')
  const destination = manager.directory.profiles.find(p => p.id === target.id) ?? connection
  const [approval, setApproval] = useState<PromptState | null>(null)
  const pendingApproval = useRef<PromptState | null>(null)
  const projectId = useProjects(state => state.active)
  const projects = useProjects(state => state.projects)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const draft = drafts[projectId] ?? (useServerJob ? sessionStorage.getItem(DRAFT) : null) ?? ''
  const setDraft = (text: string) => setDrafts(current => ({ ...current, [projectId]: text }))
  useEffect(() => {
    setDrafts(current => {
      const ids = new Set(projects.map(project => project.id))
      if (Object.keys(current).every(id => ids.has(id))) return current
      return Object.fromEntries(Object.entries(current).filter(([id]) => ids.has(id)))
    })
  }, [projects])
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  const [artifactPreview, setArtifactPreview] = useState<string | null>(null)
  const [artifactEdit, setArtifactEdit] = useState<{ artifact: Artifact; text: string } | null>(null)
  const [job, setJob] = useState<'agent' | 'autopilot' | 'compact' | ''>('')
  const [continuingFrom, setContinuingFrom] = useState<string>()
  const activeJob = useRef<AbortController | null>(null)
  const [notice, setNotice] = useState('')
  const composer = useRef<HTMLTextAreaElement>(null)
  const chatScroll = useRef<HTMLDivElement>(null)
  const noticeTimer = useRef<number | undefined>(undefined)
  const prefs = useRef({ chat: true })
  const modelTrigger = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    return () => {
      activeJob.current?.abort()
      if (noticeTimer.current) clearTimeout(noticeTimer.current)
    }
  }, [])
  useEffect(() => {
    if (prefs.current.chat && chatScroll.current) chatScroll.current.scrollTop = chatScroll.current.scrollHeight
  }, [chat, runtime.stage, checkpoints, liveActivity])
  useEffect(() => {
    useActivity.setState({}, true)
    prefs.current.chat = true
    const transcript = chatScroll.current
    if (transcript) transcript.scrollTop = transcript.scrollHeight
  }, [projectId])
  function notify(text: string) {
    setNotice(text)
    if (noticeTimer.current) clearTimeout(noticeTimer.current)
    noticeTimer.current = window.setTimeout(() => setNotice(''), 2700)
  }
  function showSettings() {
    if (job) { notify('Finish or stop the task before changing connections.'); return }
    setPicker(null)
    setSettings(true)
  }
  function showModels() {
    if (picker) { setPicker(null); return }
    setPicker('enabled')
    manager.refreshStale()
  }
  function manage(id: string) {
    setManagedId(id)
    setSettings(false)
    setPicker('all')
  }

  const approve: Approve = (request, signal) => new Promise(resolve => {
    if (signal?.aborted || pendingApproval.current) { resolve(false); return }
    const finish = (answer: boolean) => {
      if (pendingApproval.current !== prompt) return
      signal?.removeEventListener('abort', abort)
      pendingApproval.current = null
      setApproval(null)
      resolve(answer)
    }
    const abort = () => finish(false)
    const prompt = { ...request, id: uid(), resolve: finish }
    pendingApproval.current = prompt
    setApproval(prompt)
    signal?.addEventListener('abort', abort, { once: true })
  })
  const keys = [...manager.directory.profiles.map(p => p.key), webSettings.searchKey, webSettings.relayToken].filter(Boolean)
  const stop = () => activeJob.current?.abort(new StopRun('Stopped by the user.'))
  const pause = () => activeJob.current?.abort(new PauseRun('Paused by the user.'))

  function inThread(item: AutoRun) {
    if (useWorkspace.getState().chat[0]?.id !== item.thread) switchThread(item.thread)
    return useWorkspace.getState().chat.find(msg => msg.id === item.goalId)?.text
  }
  function replaceAnswer(id: string, text: string) {
    useWorkspace.setState(state => ({
      chat: state.chat.map(item => item.id === id ? { ...item, text } : item),
    }))
  }
  async function summarize(current: AutoRun, status: RunStatus, reason: string, diff?: ReturnType<ReturnType<typeof startCheckpoint>>) {
    replaceAnswer(current.id, runSummary(status, reason, current, diff, await workspaceVersion()))
  }

  async function agent(prompt = draft, resume?: AutoRun, revision?: ChatRevision, documentRevision?: Artifact, continueFrom?: string, reloadApproved = false) {
    const workspace = useWorkspace.getState()
    const last = workspace.chat.at(-1)
    const previous = continueFrom && last?.id === continueFrom ? last : undefined
    const codeResume = previous?.pausedCode
    const continuation = previous && continuationOptions(previous, options)
    if (continueFrom && !continuation) return
    if (codeResume) prompt = workspace.chat.find(item => item.id === codeResume.goalId && item.role === 'user')?.text ?? ''
    else if (continuation) prompt = CONTINUE_PROMPT
    if (revision?.kind === 'regenerate') prompt = revisionPrompt(workspace.chat, revision)?.message.text ?? ''
    const activeOptions = continuation ?? (documentRevision ? { ...options, mode: 'Ask' as const } : options)
    const text = (resume || activeOptions.mode === 'Autopilot' ? redact(prompt, keys) : redactKnownCredentials(prompt, keys)).trim()
    if (!text || text.length > MAX_CHAT_PROMPT || activeJob.current || useProjects.getState().busy) return
    if (useRuntime.getState().testRun?.running) { notify('Stop or finish the tests before starting an agent task.'); return }
    if (useAutopilot.getState().run?.status === 'paused' && !resume) {
      notify('Resume or stop the paused Autopilot run first.')
      return
    }
    const compact = !revision && !resume && !documentRevision && !continuation && text === '/compact'
    if (compact && workspace.summarized >= workspace.chat.length) {
      notify('No new messages to compact.')
      return
    }
    const isAuto = !compact && (!!resume || activeOptions.mode === 'Autopilot')
    const route = primary(manager.directory, compact ? 'summarizer' : isAuto || activeOptions.mode === 'Code' ? 'coder' : activeOptions.mode === 'Plan' ? 'planner' : 'chat')
    const coder = manager.directory.profiles.find(p => p.id === route.id)
    if (!coder?.key) { if (!compact && !resume && !revision && !documentRevision && !continuation) setDraft(prompt); showSettings(); return }
    if (!route.model) {
      if (!compact && !resume && !revision && !documentRevision && !continuation) setDraft(prompt)
      if (editing || documentRevision) showSettings()
      else setPicker('enabled')
      return
    }
    const streamId = resume?.id ?? (codeResume ? previous!.id : uid())
    const newGoalId = resume?.goalId ?? codeResume?.goalId ?? uid()
    const revised = revision && reviseChat(workspace, revision, text, newGoalId, streamId)
    const goalId = revised?.chat.at(-2)?.id ?? newGoalId
    if (revision && !revised) { notify('This message is no longer available.'); return }
    const controller = new AbortController()
    activeJob.current = controller
    setContinuingFrom(continueFrom)
    setJob(compact ? 'compact' : isAuto ? 'autopilot' : 'agent')
    const live = () => useAutopilot.getState().run!
    const settings = resume?.config ?? config
    const limits = settings.limits
    const coding = !compact && (isAuto || activeOptions.mode === 'Code')
    const autoContinue = coding && settings.autoContinue !== false
    const spendLimit = coding ? settings.spendLimit : undefined
    let started = Date.now()
    let ordinaryUsage = codeResume?.usage ?? emptyUsage
    let unwatch: (() => void) | undefined
    let keepApproval = reloadApproved
    // Recovered access must not extend to a later task in the new document.
    const consent = reloadApproved ? new Set([route.id]) : manager.consent
    let codeStarted = false
    let pendingChecks = codeResume?.checks ?? { failed: [], rejected: [], external: [], execution: false }
    const saveCode = (checks: CodePause['checks'] = pendingChecks) => {
      pendingChecks = checks
      const pausedCode: CodePause = { interrupted: true, goalId, options: activeOptions, usage: ordinaryUsage, checks }
      useWorkspace.setState(state => ({ chat: state.chat.map(item => item.id === streamId ? { ...item, pausedCode } : item) }))
    }
    let ticker: ReturnType<typeof setInterval> | undefined
    let idle: ReturnType<typeof inactivityTimer> | undefined
    let activity: ReturnType<typeof trackActivity> | undefined
    let baseline: Awaited<ReturnType<typeof prepareAutopilotCheckpoint>> | undefined
    let finishCheckpoint: ReturnType<typeof startCheckpoint> | undefined
    const elapsed = () => (resume?.elapsedMs ?? 0) + Math.max(0, Date.now() - started)
    try {
      if (!compact && (isAuto || activeOptions.mode === 'Code') && account === 'owner' && !useAccess.getState().ssh && needsSSH(text)) {
        if (!await approve(sshApproval, controller.signal) || controller.signal.aborted) return
        started = Date.now()
      }
      if (isAuto) {
        const next = resume ? { ...resume, status: 'running' as const, reason: '' } :
          newRun({ id: streamId, goalId, thread: revised?.chat[0]?.id ?? workspace.chat[0]?.id ?? goalId, config, detail: options.detail, effort: options.effort })
        if (!saveAutopilot({ run: next })) throw new Error('Browser storage must be available to start or resume Autopilot.')
      }
      if (revised) {
        useWorkspace.setState(revised)
        useRuntime.setState({ log: [], terminal: [], lastResult: null })
        setEditing(null)
      } else if (codeResume) {
        useWorkspace.setState(state => ({ chat: state.chat.map(item => item.id === streamId
          ? { ...item, text: '', pausedCode: undefined } : item) }))
      } else if (!resume && !compact) {
        if (documentRevision) setArtifactEdit(null)
        else if (!continuation) setDraft('')
        useWorkspace.setState(state => ({
          chat: [...state.chat, { id: goalId, role: 'user', text }, { id: streamId, role: 'assistant', text: '' }],
        }))
      }
      prefs.current.chat = true
      if (!compact) activity = trackActivity(streamId, [...keys, import.meta.env.VITE_ANTHROPIC_API_KEY ?? ''], () => idle?.touch(), resume?.elapsedMs)
      useRuntime.setState(compact ? { taskId: streamId, stage: 'Summarizing session context' }
        : { taskId: streamId, plan: [], stage: isAuto ? 'Saving starting checkpoint' : 'Planning' })
      if (isAuto) {
        baseline = await prepareAutopilotCheckpoint(streamId, !!resume?.checkpointReady)
        finishCheckpoint = startCheckpoint(streamId, baseline)
        updateRun(streamId, { checkpointReady: true })
        controller.signal.throwIfAborted()
        if (!await flushWorkspace()) throw new Error('Browser storage cannot save the workspace.')
        controller.signal.throwIfAborted()
      } else if (coding) {
        codeStarted = true
        saveCode()
        baseline = await prepareCodeCheckpoint(streamId, !!codeResume, !!codeResume?.interrupted).catch(() => {
          notify('Could not save the starting files for recovery.')
          return undefined
        })
        await flushWorkspace()
        controller.signal.throwIfAborted()
      }
      if (coding && baseline) {
        unwatch = watchReload({ id: streamId, goalId, project: projectId, mode: isAuto ? 'Autopilot' : 'Code' }, route,
          () => !controller.signal.aborted && !pendingApproval.current && useWorkspaceStorage.getState().phase === 'saved',
          () => keepApproval && consent.has(route.id) ? reloadConnection(coder) : undefined)
      }

      // A spending cap needs rates before dispatch. Other tasks can display
      // the estimate as soon as a slow catalog finishes loading.
      if (!priceFor({ ...destination, model: target.model })) {
        if (spendLimit !== undefined) await refreshRates()
        else await Promise.race([refreshRates(), new Promise(resolve => setTimeout(resolve, 1500))])
      }
      controller.signal.throwIfAborted()
      const updateElapsed = () => {
        if (!isAuto || controller.signal.aborted) return
        try { updateRun(streamId, { elapsedMs: elapsed() }) }
        catch (error) { controller.abort(error) }
      }
      const startIdle = () => inactivityTimer(limits.seconds * 1000, () => controller.abort(
        coding ? new RunPause('No activity for ' + limits.seconds + ' seconds. Check the connection before resuming.')
          : new LimitReached('No model activity for ' + limits.seconds + ' seconds. The task stopped.')))
      idle = startIdle()
      const taskApproval: Approve = async (request, signal) => {
        idle?.stop()
        if (unwatch && request.kind === 'provider' && request.providerId === route.id && coder.remember) {
          request = { ...request, onReloadConsent: allow => { keepApproval = allow } }
        }
        try { return await approve(request, signal) }
        finally { if (!controller.signal.aborted) idle = startIdle() }
      }
      if (isAuto) ticker = setInterval(updateElapsed, 1000)
      const budget = enforceLimits(limits, () => isAuto ? live().usage : ordinaryUsage, usage => {
        if (isAuto) updateRun(streamId, { usage, elapsedMs: elapsed() })
        else {
          ordinaryUsage = usage
          if (codeStarted) saveCode()
        }
      }, {
        autoContinue, spendLimit,
        onExceeded: error => controller.abort(error),
        record: (profile, estimate, previous, agent) => {
          if (agent && isAuto) {
            const diff = estimate.input + estimate.output - (previous ? previous.input + previous.output : 0)
            updateRun(streamId, { agents: live().agents?.map(row =>
              row.id === agent ? { ...row, tokens: row.tokens + diff } : row) })
          }
          const secrets = [...keys, import.meta.env.VITE_ANTHROPIC_API_KEY ?? '']
          const target = { id: profile.id, provider: profile.provider, label: redact(displayName(profile), secrets), model: redact(profile.model, secrets) }
          useWorkspace.setState(state => ({ usage: {
            ...state.usage, [streamId]: addEstimate(state.usage?.[streamId], target, estimate, previous),
          } }))
          if (coding) void flushWorkspace()
        },
      })
      const beforeSend: BeforeSend = (profile, payload, agent) => {
        controller.signal.throwIfAborted()
        idle?.touch()
        if (!agent) activity?.add('Waiting for the model')
        const effort = resume ? resume.effort : activeOptions.effort
        try { return budget(profile, { ...payload, effort }, agent) }
        catch (error) {
          if (agent && error instanceof RunPause) controller.abort(error)
          throw error
        }
      }
      const queuedApproval = serialApprovals(taskApproval)
      if (compact) {
        const summarizer = createRouter(manager.directory, consent, queuedApproval, controller.signal, log,
          undefined, undefined, beforeSend, undefined, () => idle?.touch())
        const count = await compactContext(summarizer, 'summarizer', true)
        setDrafts(current => current[projectId]?.trim() === '/compact' ? { ...current, [projectId]: '' } : current)
        notify('Compacted ' + count + ' messages. Full chat retained.')
        return
      }
      const taskMessage = () => useWorkspace.getState().chat.find(item => item.id === streamId)
      const documents = artifactSession({
        signal: controller.signal, keys, previous: documentRevision,
        files: () => useWorkspace.getState().files, sources: () => taskMessage()?.webSources ?? [],
        attachments: () => taskMessage()?.artifacts?.length ?? 0,
        add: artifact => useWorkspace.setState(state => ({
          chat: state.chat.map(item => item.id === streamId ? { ...item, artifacts: [...item.artifacts ?? [], artifact] } : item),
        })),
      })
      if (webTask.current?.id !== streamId) webTask.current = { id: streamId, access: newWebTaskAccess() }
      const web = createWebSession({
        task: text, settings: webSettings, profiles: manager.directory.profiles, keys, signal: controller.signal, access: webTask.current.access,
        approve: isAuto ? agentApproval(queuedApproval, 'Main agent') : queuedApproval,
        onSource: source => useWorkspace.setState(state => ({
          chat: state.chat.map(item => item.id !== streamId || (item.webSources?.length ?? 0) >= 20 ||
              item.webSources?.some(saved => saved.url === source.url) ? item :
            { ...item, webSources: [...item.webSources ?? [], source],
              ...(item.artifacts && { artifacts: item.artifacts.map(artifact => ({
                ...artifact, sources: safeSources([...artifact.sources, source], keys),
              })) }) }),
        })),
      })
      const router = createRouter(manager.directory, consent, isAuto ? agentApproval(queuedApproval, 'Main agent') : queuedApproval, controller.signal, message => {
        log(message)
        useRuntime.setState({ stage: message })
      }, undefined, undefined, beforeSend, undefined, activity?.stream())
      const consents = new Map<string, Promise<void>>()
      const openAgentRouter: OpenAgentRouter = (agent, model, step) => {
        const target = subagentTarget(manager.directory, agent.role, model)
        const label = agentLabel(agent)
        return createRouter(manager.directory, consent, agentApproval(queuedApproval, label), controller.signal, message => {
          step(message)
          log(label + ' · ' + message)
        }, undefined, undefined, beforeSend, { target, agent: agent.id, consents }, activity?.stream(label))
      }

      if (isAuto) {
        const outcome = await runAutopilot({ goal: text, buildPolicy: buildPolicy(projectId, 'Autopilot'), router, signal: controller.signal, approve: queuedApproval, get: live, openAgentRouter,
          update: progress => { updateRun(streamId, progress) }, keys, web, artifacts: documents, updates: activity?.updates })
        clearInterval(ticker)
        idle.stop()
        const current = { ...live(), ...outcome, elapsedMs: elapsed() }
        const diff = finishCheckpoint?.(outcome.status === 'verified' ? 'completed' :
          outcome.status === 'paused' || outcome.status === 'stopped' || outcome.status === 'limited' ? 'stopped' : 'failed')
        if (outcome.status === 'paused' && baseline) {
          try { await saveAutopilotPause(baseline) } catch { notify('The paused checkpoint could not record later edits.') }
        }
        saveAutopilot({ run: current })
        await summarize(current, outcome.status, outcome.reason, diff)
      } else {
        await runAgent(activeOptions, router, text, controller.signal, taskApproval, streamId, web, documents,
          !!continuation && !codeResume, keys, undefined, activity?.updates,
          coding ? { buildPolicy: buildPolicy(projectId, 'Code'), interval: limits.rounds, usage: () => ordinaryUsage, goalId, resume: codeResume, baseline, saveChecks: saveCode } : undefined)
      }
    } catch (error) {
      const cause = controller.signal.aborted ? controller.signal.reason : error
      const reason = messageOf(cause)
      log(reason, 'warn')
      if (compact) notify(reason)
      else if (isAuto && live()?.id === streamId) {
        const status: RunStatus = cause instanceof PauseRun || cause instanceof RunPause ? 'paused' : cause instanceof StopRun ? 'stopped' : cause instanceof LimitReached ? 'limited' : 'failed'
        const current = { ...live(), status, reason, elapsedMs: elapsed() }
        const diff = finishCheckpoint?.(status === 'failed' ? 'failed' : 'stopped')
        if (status === 'paused' && baseline) {
          try { await saveAutopilotPause(baseline) } catch { notify('The paused checkpoint could not record later edits.') }
        }
        saveAutopilot({ run: current })
        await summarize(current, status, reason, diff)
      } else {
        const before = useWorkspace.getState().chat.find(item => item.id === streamId)?.text
        replaceAnswer(streamId, [before, reason].filter(Boolean).join('\n\n'))
      }
    } finally {
      unwatch?.()
      // A real RunPause writes its own resumable record. Only clear the
      // live recovery snapshot on a normal return, Stop or failure.
      if (codeStarted) useWorkspace.setState(state => ({ chat: state.chat.map(item =>
        item.id === streamId && item.pausedCode?.interrupted ? { ...item, pausedCode: undefined } : item) }))
      if (!compact) detachTemporary()
      clearInterval(ticker)
      idle?.stop()
      activity?.finish()
      await flushWorkspace()
      activeJob.current = null
      setJob('')
      setContinuingFrom(undefined)
      useRuntime.setState({ taskId: null, stage: '' })
    }
  }
  useEffect(() => {
    // Let a development StrictMode remount settle before consuming the ticket.
    let disposed = false
    queueMicrotask(() => {
      if (disposed) return
      const route = primary(manager.directory, 'coder')
      const profile = manager.directory.profiles.find(p => p.id === route.id)
      const task = takeReload(projectId, useWorkspace.getState().chat, useAutopilot.getState().run, route, profile)
      if (!task || activeJob.current || useWorkspaceStorage.getState().temporary) return
      if (task.mode === 'Autopilot') void agent(task.goal, task.run, undefined, undefined, undefined, task.approved)
      else void agent('', undefined, undefined, undefined, task.id, task.approved)
    })
    return () => { disposed = true }
  }, [])

  function resumeRun() {
    if (!run || run.status !== 'paused' || activeJob.current || useProjects.getState().busy || useRuntime.getState().testRun?.running) return
    const goal = inThread(run)
    if (!goal) { notify('The saved Autopilot goal is unavailable.'); return }
    void agent(goal, run)
  }
  async function stopRun() {
    if (activeJob.current) { stop(); return }
    if (run?.status !== 'paused' || useProjects.getState().busy || useRuntime.getState().testRun?.running) return
    const controller = new AbortController()
    activeJob.current = controller
    setJob('autopilot')
    try {
      inThread(run)
      const snapshot = run.checkpointReady ? await prepareAutopilotCheckpoint(run.id, true) : undefined
      const diff = snapshot ? startCheckpoint(run.id, snapshot)('stopped') : undefined
      const stopped = { ...run, status: 'stopped' as const, reason: 'Stopped by the user.' }
      saveAutopilot({ run: stopped })
      await summarize(stopped, stopped.status, stopped.reason, diff)
    } catch (error) { notify(messageOf(error)) }
    finally { activeJob.current = null; setJob('') }
  }
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (useEditor.getState().visible || event.defaultPrevented || document.querySelector('dialog[open]') || (event.target instanceof Element && event.target.closest('.workspace-panel')) || picker) return
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault()
        if (draft.trim()) void agent()
        else composer.current?.focus()
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  })
  const autopilotJob = useJob(() => { sessionStorage.removeItem(DRAFT); setDraft('') })
  function send(event: FormEvent) {
    event.preventDefault()
    if (autopilotJob && options.mode === 'Autopilot') autopilotJob.start(draft)
    else void agent()
  }
  const visibleRun = run && (chat.some(message => message.id === run.id) || job === 'autopilot') ? run : null
  const panel = visibleRun || (!autopilotJob && options.mode === 'Autopilot')
    ? <RunPanel run={visibleRun} busy={!!job} pause={pause} stop={() => void stopRun()} resume={resumeRun}
        storageLost={storageLost} stage={runtime.stage} settings={() => setRunSettings(true)} />
    : null
  const messageActionsDisabled = Boolean(job) || runtime.testRun?.running || run?.status === 'paused'
  const lastChatMessage = chat.at(-1)
  const canContinue = lastChatMessage && continuationOptions(lastChatMessage, options)
  const openArtifact = artifactPreview && chat.flatMap(item => item.artifacts ?? []).find(artifact => artifact.id === artifactPreview)
  function editArtifact(artifact: Artifact) {
    setArtifactPreview(null)
    setArtifactEdit({ artifact, text: '' })
  }
  const transcript = (
    <div className="chat-scroll" ref={chatScroll} onScroll={event => {
              const el = event.currentTarget
              prefs.current.chat = el.scrollHeight - el.scrollTop - el.clientHeight < 50
            }}>
              {chat.map((item, index) => {
                const task = item.role === 'assistant' && checkpoints.find(record => record.id === item.id)
                const streaming = job !== '' && runtime.taskId === item.id
                // The ledger includes live reservations. Only show settled task totals.
                const pending = streaming || continuingFrom === item.id ||
                  (run?.id === item.id && (run.status === 'running' || run.status === 'paused'))
                const estimate = item.role === 'assistant' && !pending && (item.text || item.outputLimit) && ledger?.[item.id]
                const showContinue = !streaming && canContinue && item.id === lastChatMessage?.id
                const sources = item.role === 'assistant' && Array.isArray(item.webSources)
                  ? item.webSources.slice(0, 20).flatMap(row => {
                    const url = publicSourceURL(row?.url)
                    return url && typeof row.title === 'string' ? [{ title: row.title, url }] : []
                  }) : []
                return <Fragment key={item.id}>
                  {item.role === 'assistant' && <Thinking id={item.id} />}
                  {(item.text || item.outputLimit || (!streaming && item.pausedCode)) && <article className={'chat-message ' + item.role}>
                    <div className="message-label">{item.role === 'assistant' ? <><Sparkles size={13} />Rev9 agent</> : 'You'}</div>
                    {item.text && <ChatContent text={item.text} user={item.role === 'user'} streaming={streaming} />}
                    {!streaming && item.pausedCode?.interrupted && <p>Code was interrupted. Resume from the saved files.</p>}
                    {!streaming && item.outputLimit && <p>The model reached its output limit. Any completed file changes are saved.</p>}
                    {!streaming && <div className="chat-message-tools">
                      {showContinue && <button type="button" className="cp-action" disabled={messageActionsDisabled}
                        onClick={() => void agent('', undefined, undefined, undefined, item.id)}><ArrowRight size={14} />{item.pausedCode ? 'Resume' : 'Continue'}</button>}
                      {showContinue && item.pausedCode && <button type="button" className="cp-action" disabled={messageActionsDisabled}
                        onClick={() => setRunSettings(true)}>Run limits</button>}
                      {item.role === 'user'
                        ? <button type="button" className="cp-action" title="Edit and resend in this chat" disabled={messageActionsDisabled}
                            onClick={() => setEditing({ id: item.id, text: item.text })}><Pencil size={13} />Edit</button>
                        : revisionPrompt(chat, { kind: 'regenerate', messageId: item.id }) && <button type="button" className="cp-action"
                            title="Regenerate in this chat" disabled={messageActionsDisabled}
                            onClick={() => void agent('', undefined, { kind: 'regenerate', messageId: item.id })}><RotateCw size={14} />Regenerate</button>}
                    </div>}
                  </article>}
                  {item.role === 'assistant' && item.artifacts?.map(artifact => <ArtifactCard key={artifact.id} artifact={artifact}
                    preview={() => setArtifactPreview(artifact.id)} revise={() => editArtifact(artifact)} disabled={messageActionsDisabled} />)}
                  {!!sources.length && <details className="task-sources" open={!job}>
                    <summary>Web sources · {sources.length}</summary>
                    <ul>{sources.map(({ title, url }) => <li key={url.href}>
                      <a href={url.href} target="_blank" rel="noopener noreferrer">{title || url.hostname}</a>
                      <small>{url.hostname}</small>
                    </li>)}</ul>
                  </details>}
                  {estimate && <TaskEstimate usage={estimate} />}
                  {task && <TaskChanges task={task} busy={Boolean(job)} />}
                  {item.role === 'assistant' && <PendingFiles taskId={item.id} busy={Boolean(job)} notify={notify}
                    label={task && (task.changes.length || task.addedFolders.length || task.deletedFolders.length) ? 'Review sandbox files' : undefined} />}
                  {index + 1 === summarized && memory && <details className="task-sources context-notes">
                    <summary>Context compacted · {summarized} messages</summary>
                    <p>{memory}</p>
                  </details>}
                </Fragment>
              })}
              {job === 'compact' && <div className="chat-versions" role="status">Compacting context…</div>}
              {versions && <nav className="chat-versions" aria-label="Chat versions">
                <button type="button" className="icon-button" aria-label="Previous chat version"
                  disabled={messageActionsDisabled || versions.index === 0} onClick={() => switchVersion(versions.index - 1)}><ChevronLeft size={16} /></button>
                <span aria-live="polite">Version {versions.index + 1} of {versions.others.length + 1}</span>
                <button type="button" className="icon-button" aria-label="Next chat version"
                  disabled={messageActionsDisabled || versions.index === versions.others.length} onClick={() => switchVersion(versions.index + 1)}><ChevronRight size={16} /></button>
              </nav>}
              {runtime.stage && <div className="sr-only" role="status">{runtime.stage}</div>}
            </div>
  )
  return (
    <div className="home-shell">
      <DownloadContext.Provider value={downloads(keys, notify)}>
      <UsageProfiles.Provider value={usageProfiles}>
      <ChatHome key={projectId} profile={{ ...destination, model: target.model }} options={options} setOptions={setOptions} draft={draft}
        setDraft={setDraft} send={send} compact={() => void agent('/compact')} stop={stop} job={job} runPanel={panel} pausedThread={run?.status === 'paused' ? run.thread : undefined}
        openLimits={() => setRunSettings(true)} previewKeys={keys} showSettings={showSettings}
        openWebSettings={() => job ? notify('Finish or stop the task before changing web access.') : setWebOpen(true)}
        composer={composer} transcript={transcript} notify={notify}
        effortModel={modelTitle(allModels(destination.prefs).find(model => model.id === target.model) ?? { id: target.model }) || 'Choose model'}
        chooseModel={target === connection ? showModels : showSettings}
        autopilotJob={autopilotJob} connectionPrompt={approval?.kind === 'provider' && <section className="chat-box connect-inline" aria-label="Provider access"
          onKeyDown={event => { if (event.key === 'Escape') approval.resolve(false) }}>
          <div aria-live="polite">
            <strong>{approval.title}</strong>
            <div className="connect-destination">{approval.detail.split('\n').join(' · ')}</div>
            <p>{approval.description}</p>
            {approval.onReloadConsent && <label className="check-label" key={approval.id}>
              <input type="checkbox" onChange={event => approval.onReloadConsent?.(event.target.checked)} />
              Keep this approval for this task if I reload this tab
            </label>}
          </div>
          <div className="connect-actions">
            {job === 'autopilot' && <button type="button" onClick={pause}>Pause</button>}
            <button type="button" autoFocus onClick={() => approval.resolve(false)}>Cancel</button>
            <button type="button" onClick={() => approval.resolve(true)}>{approval.confirm}<ArrowRight size={15} /></button>
          </div>
        </section>}
        selector={<button type="button" className="home-model" title="Choose model" ref={modelTrigger} disabled={!!job} aria-expanded={picker === 'enabled'} aria-haspopup="dialog" onClick={showModels}>
          <span>{modelTitle(allModels(connection.prefs).find(model => model.id === connection.model) ?? { id: connection.model }) || 'Choose model'}</span><ChevronDown size={16} />
        </button>} />
      {runSettings && <RunSettings key={projectId}
        builds={account && (run?.status === 'paused' || options.mode === 'Autopilot' || options.mode === 'Code')
          ? { code: buildPolicy(projectId, 'Code'), autopilot: buildPolicy(projectId, 'Autopilot') } : undefined}
        config={run?.status === 'paused' ? run.config : config}
        autopilot={run?.status !== 'paused' && options.mode === 'Autopilot'} close={() => setRunSettings(false)}
        save={(next, policy) => {
          if (policy && !saveBuildPolicy(projectId, policy)) notify('Could not save build permissions. The previous setting still applies.')
          const current = useAutopilot.getState().run
          const saved = current?.status === 'paused' ? saveAutopilot({ run: { ...current, config: {
            ...current.config, limits: next.limits, autoContinue: next.autoContinue, spendLimit: next.spendLimit,
          } } }) : saveAutopilot({ config: next })
          if (!saved) notify('Settings are available in this tab only.')
        }} />}
      {autopilotJob?.dialog}
      {notice && <div className="toast" role="status">{notice}</div>}
      {picker === 'enabled' && <QuickModels trigger={modelTrigger} manager={manager}
        close={() => setPicker(null)} manage={manage} configure={showSettings} />}
      {editing && <Modal title="Edit and resend" close={() => setEditing(null)}>
        <form onSubmit={event => {
          event.preventDefault()
          void agent(editing.text, undefined, { kind: 'edit', messageId: editing.id })
        }}>
          <p className="modal-copy">Resend from this turn using your current workspace. You can return to the previous version in this chat.</p>
          <label className="form-label">Message
            <textarea className="chat-edit-box" autoFocus required maxLength={MAX_CHAT_PROMPT} value={editing.text}
              onChange={event => setEditing({ ...editing, text: event.target.value })}
              onKeyDown={event => {
                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  event.currentTarget.form?.requestSubmit()
                }
              }} />
          </label>
          <div className="modal-actions">
            <button type="button" className="secondary-button" onClick={() => setEditing(null)}>Cancel</button>
            <button type="submit" className="primary-button" disabled={messageActionsDisabled || !editing.text.trim() || editing.text.length > MAX_CHAT_PROMPT}>Resend</button>
          </div>
        </form>
      </Modal>}
      {settings && <ProviderSettings manager={manager} close={() => setSettings(false)} manage={manage} />}
      {openArtifact && <ArtifactPreview key={openArtifact.id} artifact={openArtifact} close={() => setArtifactPreview(null)}
        revise={() => editArtifact(openArtifact)} disabled={messageActionsDisabled} />}
      {artifactEdit && <Modal title="Revise with agent" close={() => setArtifactEdit(null)}>
        <form onSubmit={event => {
          event.preventDefault()
          const { artifact, text } = artifactEdit
          if (text.trim()) void agent('Revise this ' + (artifact.kind === 'pdf' ? 'PDF' : 'PowerPoint deck') + '.\n\n' + text, undefined, undefined, artifact)
        }}>
          <p className="modal-copy">{artifactEdit.artifact.spec.title}. The revision creates a new attachment in this chat.</p>
          <label className="form-label">Requested changes
            <textarea className="chat-edit-box" autoFocus required maxLength={4000} value={artifactEdit.text}
              onChange={event => setArtifactEdit({ ...artifactEdit, text: event.target.value })} />
          </label>
          <div className="modal-actions">
            <button type="button" className="secondary-button" onClick={() => setArtifactEdit(null)}>Cancel</button>
            <button type="submit" className="primary-button" disabled={messageActionsDisabled || !artifactEdit.text.trim()}>Send revision</button>
          </div>
        </form>
      </Modal>}
      {webOpen && <WebAccessSettings profiles={manager.directory.profiles} settings={webSettings} close={() => setWebOpen(false)} save={next => {
        webTask.current = null
        setWebSettings(next)
        const saved = setSaved(webModelPreference, next.target ? { target: next.target, autoSearch: next.autoSearch } : null)
        if (!saved || !setSaved(webPreference, !next.target && next.autoSearch)) notify('Web settings are available in this tab only.')
      }} />}
      {picker === 'all' && <ModelPicker connection={managed} prefs={managed.prefs}
        change={(prefs, activate) => manager.change(managed.id, prefs, activate)} refreshing={!!status?.loading}
        error={status?.error ?? ''} refresh={() => void manager.refresh(managed)} configure={showSettings} manage
        close={() => { setPicker(null); requestAnimationFrame(() => composer.current?.focus()) }} />}
      {approval?.kind === 'ssh' && <SSHLogin resolve={approval.resolve} />}
      {approval && !approval.kind && <Modal key={approval.id} title={approval.title} close={() => approval.resolve(false)}>
        <p className="modal-copy">{approval.description}</p>
        <pre className="approval-detail">{approval.detail}</pre>
        {approval.diff && <div className="editor-conflict"><LineDiff file={approval.diff} /></div>}
        <form onSubmit={event => {
          event.preventDefault()
          const answers = new FormData(event.currentTarget)
          approval.onBuildApproval?.(answers.has('retry'), answers.has('logs'))
          approval.resolve(true)
        }}>
          {approval.onBuildApproval && <>
            <label className="check-label"><input type="checkbox" name="retry" defaultChecked />Allow retries for this build and these files after edits until the task pauses or ends</label>
            <label className="check-label"><input type="checkbox" name="logs" />Share redacted build logs with the model</label>
            <p className="modal-copy">The model always gets the result and download details. Redacted logs may still contain sensitive data. Change automatic builds in Run limits.</p>
          </>}
          <div className="modal-actions approval-actions">
            {job === 'autopilot' && <>
              <button type="button" className="secondary-button" onClick={pause}>Pause</button>
              <button type="button" className="secondary-button" onClick={stop}>Stop</button>
            </>}
            <button type="button" autoFocus className="secondary-button" onClick={() => approval.resolve(false)}>{approval.decline ?? 'Deny'}</button>
            <button type="submit" className={'primary-button ' + (approval.danger ? 'danger-button' : '')}>{approval.confirm}</button>
          </div>
        </form>
      </Modal>}
      </UsageProfiles.Provider>
      </DownloadContext.Provider>
    </div>
  )
}
