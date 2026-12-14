import type { FilesMap } from '../store/types'
import { singleFile } from '../workspace/exports'

export const terminalBase = '/api/remote-terminal'
export const terminalUrlStorage = 'rev9-studio-weeny-terminal-url'

export function weenyOrigin(value: string) {
  const url = new URL(value.trim())
  if (url.protocol !== 'https:' || !/^[a-z0-9-]+\.onweeny\.com$/i.test(url.hostname) ||
      url.username || url.password || url.port || url.pathname !== '/' || url.search || url.hash)
    throw new Error('Enter the private https://…onweeny.com address for your Rev9 deployment.')
  return url.origin
}

function base64(bytes: Uint8Array) {
  let encoded = ''
  for (let i = 0; i < bytes.length; i += 24_576) encoded += btoa(String.fromCharCode(...bytes.subarray(i, i + 24_576)))
  return encoded
}

export function prepareWorkspaceCopy(files: FilesMap, keys: string[]) {
  const rows: { path: string; data: string }[] = []
  let filtered = 0
  let size = 0
  for (const [path, content] of Object.entries(files)) {
    if (/(^|\/)(?:\.git|node_modules)(\/|$)/i.test(path)) { filtered++; continue }
    let allowed: ReturnType<typeof singleFile>
    try { allowed = singleFile(path, content, keys) } catch { filtered++; continue }
    if (!allowed) { filtered++; continue }
    if (allowed.redacted) filtered++
    size += allowed.bytes.length
    if (rows.length >= 300 || size > 2_000_000 || allowed.bytes.length > 750_000)
      throw new Error('The saved workspace exceeds the terminal copy limit of 300 files and 2 MB.')
    rows.push({ path, data: base64(allowed.bytes) })
  }
  if (!rows.length) throw new Error('There are no eligible saved files to copy.')
  return { files: rows, filtered, size }
}
