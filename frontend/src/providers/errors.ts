import { providerName, safeError } from './connection'
import type { Connection } from './types'

export class ProviderError extends Error {
  status: number
  retryAfter: number
  authentication: boolean
  constructor(message: string, status: number, authentication = false, retryAfter = 0) {
    super(message)
    this.status = status
    this.retryAfter = retryAfter
    this.authentication = authentication || status === 401 || status === 403
  }
  get retryable() {
    return !this.authentication && (this.status === 429 || (this.status >= 500 && this.status < 600))
  }
}

export function providerFailure(config: Connection, body: any, status = 0, retry: string | null = null) {
  const error = body?.error ?? body
  const detail = typeof error === 'string' ? error : error?.message ?? body?.message ?? body?.detail ?? ''
  const code = [error?.type, error?.code, error?.status, body?.status, detail, JSON.stringify(body)].join(' ')
    .replace(/max[_ ](?:(?:completion|output)[_ ])?tokens\b/gi, 'output limit')
  const auth = /(?:\b401\b|\b403\b|unauthori[sz]ed|not.authori[sz]ed|access.denied|unauthenticated|authentication|permission.denied|forbidden|invalid.{0,16}(?:key|token|credential)|(?:key|token|credential).{0,20}(?:invalid|incorrect|expired|revoked|not.valid|missing|disabled|rejected|not.found)|(?:bad|incorrect|expired|missing).{0,12}(?:key|token|credential))/i.test(code)
  if (!status) {
    status = Number(error?.code) || Number(error?.status) || Number(body?.status) || (
      /rate.limit|resource.exhausted/i.test(code) ? 429 : /overloaded|unavailable|server_error|api_error|internal_error/i.test(code) ? 503 : 0)
  }
  const reason = auth || status === 401 || status === 403 ? 'Check your API key and access.' :
    /^\s*</.test(detail) ? '' : safeError(detail, config.key)
  const wait = retry && (/^\d+(\.\d+)?$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now())
  return new ProviderError(providerName(config) + (status ? ' returned HTTP ' + status : ' reported a streaming error') + '. ' + reason,
    status, auth, Math.max(0, Number(wait) || 0))
}
