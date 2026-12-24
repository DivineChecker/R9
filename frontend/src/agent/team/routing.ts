import type { Approve } from '../types'
import { enabled, routeTarget } from '../../providers/directory'
import { primary } from '../../providers/router'
import type { Directory } from '../../providers/types'
import type { AgentRole } from './types'

export function subagentTarget(directory: Directory, role: AgentRole, model?: string) {
  const preferred = directory.agentRoles?.[role] ?? primary(directory, 'coder')
  if (!model) return routeTarget(directory, { id: preferred.id, model: preferred.model })
  const options = directory.profiles.filter(profile => profile.key && enabled(profile).some(item => item.id === model))
  const profile = options.find(profile => profile.id === preferred.id) ?? (options.length === 1 ? options[0] : undefined)
  if (!profile) throw new Error('Use an enabled model on the role’s connection or an enabled model unique to one connected provider.')
  return routeTarget(directory, { id: profile.id, model })
}

export function serialApprovals(approve: Approve): Approve {
  let tail = Promise.resolve()
  return (request, signal) => {
    const next = tail.then(() => signal?.aborted ? false : approve(request, signal))
    tail = next.then(() => {}, () => {})
    return next
  }
}

export function agentApproval(approve: Approve, label: string): Approve {
  return (request, signal) => approve({ ...request, title: label + ' · ' + request.title }, signal)
}
