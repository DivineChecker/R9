export type Format = 'auto' | 'openai' | 'anthropic'
export const providers: Record<string, { name: string; base: string; format: Format }>
export function authHeaders(key: string, anthropic: boolean): Record<string, string>
