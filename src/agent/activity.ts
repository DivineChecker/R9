import { create } from 'zustand'
import { useRuntime } from '../store/state'
import { redact } from '../workspace/exports'
import type { OnProgress } from '../providers/progress'

type Step = { label: string; summary?: string }
type Activity = { steps: Step[]; started: number; ended?: number }
// Session UI only. Never add summaries to transcripts, exports, storage or prompts.
export const useActivity = create<Record<string, Activity>>(() => ({}))

const actions: Record<string, string> = {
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
      started, ended, steps: steps.map(step => step.summary ? { label: step.label, summary: safe(step.summary) } : { ...step }),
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
    if (current.stage !== previous.stage && ['Verifying changes', 'Summarizing session context',
      'Continuing after output limit', 'Saving starting checkpoint', 'Autopilot is planning', 'Planning'].includes(current.stage))
      add(current.stage)
    const entry = current.log.at(-1)
    if (entry && entry !== previous.log.at(-1)) {
      const action = entry.text.split(' · ')[0]
      if (Object.hasOwn(actions, action)) add(actions[action])
      if (action === 'Requested approval') add('Waiting for approval')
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
      if (event.kind === 'text') add(prefix + 'Writing a response')
      else {
        if (event.tool) tool = Object.hasOwn(actions, event.tool) ? event.tool : ''
        add(prefix + (tool ? actions[tool] : 'Preparing a tool call'))
      }
    }
  }
  return {
    stream, add,
    finish() {
      ended = Date.now()
      unsubscribe()
      clearTimeout(pending)
      publish()
    },
  }
}
