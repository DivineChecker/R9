import type { AgentRole } from '../agent/team/types'
import type { Format } from '../../server/providers.mjs'

import type { ModelPrice } from '../usage/pricing'

export type ModelInfo = { id: string; name?: string; price?: ModelPrice; contextLimit?: number; inputLimit?: number; outputLimit?: number }
export type Connection = { provider: string; format: Format; endpoint: string; model: string; retries: number; key: string; useRelay: boolean }
export type ModelPrefs = { prices?: Record<string, ModelPrice>; pinned?: string[]; list: ModelInfo[]; manual: string[]; hidden: string[]; model: string }

export type Profile = Connection & { id: string; label: string; remember: boolean; prefs: ModelPrefs }
export type Target = { id: string; model: string }
export type Role = 'planner' | 'coder' | 'summarizer'
export type Routing = { agentRoles?: Partial<Record<AgentRole, Target>>; roles: Partial<Record<Role, Target>>; fallbacks: Target[] }
export type Directory = Routing & { active: string; profiles: Profile[] }
export type CatalogStatus = { loading: boolean; error: string; fetched?: number }
