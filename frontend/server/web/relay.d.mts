export function webRoute(path: string): boolean
export function relayWeb(request: Request, options?: {
  client?: string
  readPage?: (url: URL, signal: AbortSignal) => Promise<unknown>
}): Promise<Response>
export function boundedBytes(stream: ReadableStream<Uint8Array> | null, max: number, signal: AbortSignal): Promise<Uint8Array>
export function publicURL(value: unknown): URL
