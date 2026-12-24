import { strToU8, zipSync } from 'fflate'
import type { Chat, FilesMap } from '../store/types'
import { unpack } from './content.ts'
import { cleanPath, nameOf } from './paths.ts'

const credentialPath = /(^|\/)(?:\.env(?:\..*)?|\.npmrc|\.pypirc|\.netrc|id_(?:rsa|ecdsa|ed25519)|credentials(?:\.json)?|[^/]+\.(?:pem|p12|pfx|key))$/i
const credentialToken = /(?:\bcpt_[a-zA-Z0-9_-]{16,}|\bsk-(?:ant-|proj-|or-)?[a-zA-Z0-9_-]{10,}|tvly-[\w-]{8,}|AIza[\w-]{25,}|gh[pousr]_[\w]{20,}|github_pat_[\w]+|AKIA[A-Z0-9]{16}|xox[baprs]-[\w-]{10,})/g
const credentialValue = /(\b(?:[\w.-]{0,64}(?:api[ _-]?key|access[ _-]?key|private[ _-]?key|auth[ _-]?token|access[ _-]?token|client[ _-]?secret)|authorization|password|token)["']?[ \t]*[:=][ \t]*)("[^"\r\n]*"|'[^'\r\n]*'|[^\s,;&"'<>}]+)/gi

export const isCredentialPath = (path: string) => credentialPath.test(path)

export function redactKnownCredentials(text: string, keys: string[]) {
  for (const key of keys) if (key) {
    for (const form of new Set([key, encodeURIComponent(key), JSON.stringify(key).slice(1, -1)]))
      text = text.replaceAll(form, '[redacted]')
  }
  return text.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted]')
    .replace(credentialToken, '[redacted]')
}

export function redact(text: string, keys: string[]) {
  return redactKnownCredentials(text, keys)
    .replace(/\b(Bearer|Basic(?=[ \t]+[a-z0-9+/=]{12,}))[ \t]+[a-z0-9+_.~\/=-]+/gi, '$1 [redacted]')
    .replace(credentialValue, (whole, label: string, value: string) => {
      if (/^(?:process\.env\.|import\.meta\.env\.|os\.environ\b|os\.getenv\(|\$\{|(?:string|undefined|null|Bearer|Basic)$)/i.test(value)) return whole
      const quote = /^["']/.test(value) ? value[0] : ''
      return label + quote + '[redacted]' + quote
    })
}

export function chatMarkdown(chat: Chat[], keys: string[]) {
  return redact('# Rev9 Studio\n\n' + chat.map(({ role, text }) =>
    '## ' + (role === 'assistant' ? 'Rev9 agent' : 'You') + '\n\n' + text).join('\n\n') + '\n', keys)
}

const extensions = new Map(Object.entries({
  javascript: 'js', typescript: 'ts', python: 'py', bash: 'sh', shell: 'sh', powershell: 'ps1',
  markdown: 'md', plaintext: 'txt', text: 'txt', yaml: 'yaml', rust: 'rs', ruby: 'rb', 'c++': 'cpp',
  csharp: 'cs', 'c#': 'cs', kotlin: 'kt', dockerfile: 'dockerfile',
}))
export function snippetName(language: string) {
  const name = language.toLowerCase()
  return 'snippet.' + (extensions.get(name) ?? (/^[a-z0-9]{1,12}$/.test(name) ? name : 'txt'))
}

function safeName(path: string, keys: string[]) {
  return cleanPath(path) === path && !isCredentialPath(path) && redact(path, keys) === path &&
    !/[\u202a-\u202e\u2066-\u2069]/.test(path)
}

export function singleFile(path: string, content: string, keys: string[]) {
  if (!safeName(path, keys)) return null
  const value = unpack(content)
  if (typeof value === 'string') {
    const safe = redact(value, keys)
    return { name: nameOf(path), bytes: strToU8(safe), redacted: safe !== value }
  }
  // Redaction would corrupt a binary file. Omit it if it contains a credential.
  const scan = new TextDecoder().decode(value)
  if (redact(scan, keys) !== scan) return null
  return { name: nameOf(path), bytes: value, redacted: false }
}

export function zipFiles(files: FilesMap, folders: string[], keys: string[]) {
  const entries = Object.create(null) as Record<string, Uint8Array>
  let filtered = 0
  for (const path of folders) {
    if (safeName(path, keys)) entries[path + '/'] = new Uint8Array()
    else filtered++
  }
  for (const [path, content] of Object.entries(files)) {
    const file = singleFile(path, content, keys)
    if (!file) { filtered++; continue }
    if (file.redacted) filtered++
    entries[path] = file.bytes
  }
  if (!Object.keys(entries).length) throw new Error('No files available for safe export.')
  return { bytes: zipSync(entries), filtered }
}
