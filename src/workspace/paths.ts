export const nameOf = (path: string) => path.split('/').at(-1) ?? path
export const folderOf = (path: string) => path.split('/').slice(0, -1).join('/')
export const matches = (path: string, base: string) => path === base || path.startsWith(base + '/')

export function cleanPath(raw: unknown) {
  const path = typeof raw === 'string' ? raw.trim() : ''
  if (!path || path.length > 240 || /[\\:\x00-\x1F]/.test(path) ||
      path.split('/').some(part => ['.', '..', '', '__proto__', 'constructor', 'prototype'].includes(part))) {
    throw new Error('Enter a relative workspace path, such as src/example.py.')
  }
  return path
}

export function parentPaths(path: string) {
  const parts = path.split('/')
  return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join('/'))
}

export function languageOf(path: string) {
  const ext = nameOf(path).split('.').pop()?.toLowerCase()
  return ({ py: 'python', js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
    ts: 'typescript', tsx: 'typescript', json: 'json', md: 'markdown', html: 'html',
    css: 'css', sh: 'shell', bash: 'shell', yaml: 'yaml', yml: 'yaml',
  } as Record<string, string>)[ext ?? ''] ?? 'plaintext'
}
