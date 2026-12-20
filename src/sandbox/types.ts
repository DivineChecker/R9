import type { TestModules } from '../testing/modules.ts'

export type RunResult = { ok: boolean; stdout: string; stderr: string; pendingFiles?: number }
export type ExecInput = { language: 'python' | 'javascript'; code?: string; path?: string; files: Record<string, string | Uint8Array>; folders: string[]; unitTest?: true; compileOnly?: boolean; modules?: TestModules }
