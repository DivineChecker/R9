import { create } from 'zustand'
import { useRuntime } from '../store/state'
import { redact } from '../workspace/exports'
import type { OnProgress } from '../providers/progress'
import type { ToolBlock, TextBlock, ToolResult } from './types'
import type { tools } from './tools'

// Some gateways only return function calls on tool turns. Give the model a
// public text channel without another request or any new tool permissions.
export function withUpdates(offered: typeof tools) {
  return offered.map(tool => {
    if (tool.name === 'finishGoal' || tool.name === 'requestSSH') return tool
    const schema = tool.input_schema
    return { ...tool, input_schema: { ...schema, properties: { ...schema.properties,
      progressUpdate: { type: 'string', maxLength: 480, description: 'Optional public progress note.' },
    } } }
  })
}

export type Action = { action: string; failed: boolean }
export type Entry = { text: string } | Action
type Step = { label: string; summary?: string }
type Activity = { steps: Step[]; updates: Entry[]; draft: string; started: number; ended?: number }
// Session UI only. Never add summaries to transcripts, exports, storage or prompts.
export const useActivity = create<Record<string, Activity>>(() => ({}))

const completed: Record<string, string> = {
  runBuild: 'Ran a build job', runFreestyle: 'Ran a Freestyle command', requestSSH: 'Requested SSH connection', runSSH: 'Ran SSH command', browserTab: 'Used shared tab',
  listSkills: 'Listed skills', useSkill: 'Read a skill', createSkill: 'Saved a skill', setPlan: 'Updated the plan',
  listFiles: 'Listed files', readFile: 'Read', editFile: 'Edited', writeFile: 'Wrote', createFile: 'Created',
  deleteFile: 'Deleted', runCode: 'Ran code', runCheck: 'Ran check', readPreviewConsole: 'Read preview console',
  searchMemory: 'Searched memory', webSearch: 'Searched the web', readPage: 'Read a page',
  createPdf: 'Created a PDF', createSlides: 'Created slides', spawnAgent: 'Delegated work',
  mergeAgentChanges: 'Reviewed changes', updateStep: 'Updated a step', readAgentChange: 'Read agent changes',
}

export type Updates = ReturnType<typeof trackActivity>['updates']
const actions: Record<string, string> = {
  runBuild: 'Running a build job', runFreestyle: 'Running in Freestyle', requestSSH: 'Waiting for SSH sign-in', runSSH: 'Working on the SSH server', browserTab: 'Using the shared tab',
  listSkills: 'Checking available skills', useSkill: 'Reading a skill', createSkill: 'Preparing a skill',
  setPlan: 'Updating the plan', listFiles: 'Checking workspace files', readFile: 'Reading a file',
  editFile: 'Editing a file', writeFile: 'Writing a file', createFile: 'Creating a file', deleteFile: 'Requesting deletion',
  runCode: 'Running code', runCheck: 'Running checks', readPreviewConsole: 'Checking preview output',
  searchMemory: 'Searching memory', webSearch: 'Searching the web', readPage: 'Reading a page',
  createPdf: 'Preparing a PDF', createSlides: 'Preparing slides', spawnAgent: 'Delegating work',
  mergeAgentChanges: 'Reviewing agent changes',
}

export function trackActivity(id: string, keys: string[], touch: () => void, elapsed = 0) {
  const started = Date.now() - elapsed
  const steps: Step[] = [...(useActivity.getState()[id]?.steps ?? [])]
  const entries: Entry[] = [...(useActivity.getState()[id]?.updates ?? [])]
  let draft = ''
  let guarded = false
  let pending: ReturnType<typeof setTimeout> | undefined
  let ended: number | undefined
  const secrets = keys.filter(Boolean).flatMap(key => [key, encodeURIComponent(key), JSON.stringify(key).slice(1, -1)])
  function safe(value: string) {
    // Withhold a credential prefix split across successive summary chunks.
    const clean = redact(value, keys)
    let cutoff = clean.length
    for (const key of secrets) {
      const tail = clean.slice(Math.max(0, clean.length - key.length + 1))
      for (let i = tail.indexOf(key[0]); i !== -1; i = tail.indexOf(key[0], i + 1)) {
        if (key.startsWith(tail.slice(i))) { cutoff = Math.min(cutoff, clean.length - tail.length + i); break }
      }
    }
    return clean.slice(0, cutoff)
  }
  function publish() {
    pending = undefined
    const recent = Object.entries(useActivity.getState()).filter(([key]) => key !== id).slice(-19)
    useActivity.setState({ ...Object.fromEntries(recent), [id]: {
      started, ended, updates: entries.slice(), draft: guarded ? '' : safe(draft), steps: steps.map(step => step.summary ? { label: step.label, summary: safe(step.summary) } : { ...step }),
    } }, true)
  }
  function schedule() {
    if (pending === undefined) pending = setTimeout(publish, 120)
  }
  function add(label: string) {
    const last = steps.at(-1)
    if (last?.label === label) return last
    if (last && ['Preparing task', 'Waiting for the model'].includes(last.label)) steps.pop()
    const step: Step = { label }
    steps.push(step)
    if (steps.length > 40) steps.shift()
    schedule()
    return step
  }
  add(elapsed ? 'Resuming task' : 'Preparing task')
  const unsubscribe = useRuntime.subscribe((current, previous) => {
    if (current.taskId !== id) return
    if (current.stage !== previous.stage && current.stage.startsWith('Running build · ')) {
      touch()
      const last = steps.at(-1)
      if (last?.label.startsWith('Running build · ')) { last.label = current.stage; schedule() }
      else add(current.stage)
    }
    if (current.stage !== previous.stage && ['Starting build', 'Build passed', 'Build failed', 'Build canceled', 'Build status unavailable'].includes(current.stage))
      add(current.stage)
    if (current.stage !== previous.stage && ['Verifying changes', 'Summarizing session context',
      'Continuing after output limit', 'Saving starting checkpoint', 'Autopilot is planning', 'Planning'].includes(current.stage))
      add(current.stage)
    const entry = current.log.at(-1)
    if (entry && entry !== previous.log.at(-1)) {
      const action = entry.text.split(' · ')[0]
      if (Object.hasOwn(actions, action)) add(actions[action])
      if (action === 'Requested approval') add('Waiting for approval')
      if (action === 'Approved' || action === 'Denied') {
        if (steps.at(-1)?.label === 'Waiting for approval') steps.pop()
        add(action)
      }
    }
  })
  function stream(agent = ''): OnProgress {
    const prefix = agent ? agent + ' · ' : ''
    let tool = ''
    let summary: Step | undefined
    return event => {
      if (ended !== undefined) return
      touch()
      if (event.kind === 'usage') return
      if (event.kind === 'thinking') {
        if (!summary || !steps.includes(summary) || steps.at(-1)?.label === 'Waiting for the model')
          summary = add(prefix + 'Thinking')
        if (event.summary && (summary.summary?.length ?? 0) < 4000) {
          summary.summary = ((summary.summary ?? '') + event.summary).slice(0, 4000)
          schedule()
        }
        return
      }
      summary = undefined
      if (!agent && event.kind === 'tool' && guarded && event.tool && event.tool !== 'finishGoal') {
        guarded = false
        schedule()
      }
      if (event.kind === 'text') add(prefix + 'Writing a response')
      else {
        if (event.tool) tool = Object.hasOwn(actions, event.tool) ? event.tool : ''
        add(prefix + (tool ? actions[tool] : 'Preparing a tool call'))
      }
    }
  }
  function push(entry: Entry) {
    entries.push(entry)
    if (entries.length > 60) entries.shift()
    schedule()
  }
  function reset() {
    draft = ''
    guarded = false
    schedule()
  }
  function note(value: string) {
    const text = redact(value, keys).trim().slice(0, 8000)
    if (text) push({ text })
  }
  const updates = {
    note,
    start(hold: boolean) {
      reset()
      guarded = hold
      return {
        text(delta: string) {
          if (draft.length >= 8000) return
          draft += delta.slice(0, 8000 - draft.length)
          schedule()
        },
        rollback() { reset(); guarded = hold },
      }
    },
    // Only retain public prose from complete tool turns. Final answers go
    // through the normal verification path, never through the live feed.
    settle(blocks: (ToolBlock | TextBlock)[]) {
      reset()
      const calls = blocks.filter(block => block.type === 'tool_use')
      if (!calls.length || calls.some(call => call.name === 'finishGoal')) return
      const text = blocks.filter(block => block.type === 'text').map(block => block.text).join('\n').trim()
      if (text) note(text)
      else for (const call of calls) {
        const update = call.input?.progressUpdate
        if (typeof update === 'string' && update.length <= 480 && update.trim()) { note(update); break }
      }
    },
    result(call: ToolBlock, result: ToolResult) {
      if (!Object.hasOwn(completed, call.name)) return
      const target = call.name === 'runCheck' ? call.input.name : call.input.path
      const suffix = typeof target === 'string' ? ' ' + redact(target, keys).slice(0, 140) : ''
      push({ action: (result.is_error ? call.name + ' failed' : completed[call.name]) + suffix, failed: !!result.is_error })
    },
  }
  return {
    stream, add, updates,
    finish() {
      draft = ''
      if (steps.at(-1)?.label === 'Waiting for approval') steps.pop()
      ended = Date.now()
      unsubscribe()
      clearTimeout(pending)
      publish()
    },
  }
}
