export function webRoute(path: string): boolean
export function relayWeb(request: Request, options?: {
  client?: string
  readPage?: (url: URL, signal: AbortSignal) => Promise<unknown>
}): Promise<Response>
