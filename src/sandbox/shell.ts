import { messageOf, own } from '../shared'
import { startExecution, terminal, useRuntime, useWorkspace } from '../store/state'
import { cleanPath, folderOf, nameOf } from '../workspace/paths'
import { binary } from '../workspace/content'
import { execute } from './runner'

// The terminal recognizes a small, read-only shell grammar. It has no process launcher.
function parseShell(line: string) {
  if (/[;&|<>\x60$]/.test(line)) throw new Error('Pipes, redirects and command chaining are unavailable in this shell.')
  const parts = line.match(/"[^"]*"|'[^']*'|[^\s"']+/g) ?? []
  if ((line.match(/"/g)?.length ?? 0) % 2 || (line.match(/'/g)?.length ?? 0) % 2) {
    throw new Error('Close the quoted argument.')
  }
  return parts.map(part => part.replace(/^["']|["']$/g, ''))
}

export async function executeShell(command: string, signal: AbortSignal) {
  startExecution()
  terminal(`$ ${command}`, 'command')
  try {
    const [verb, ...rest] = parseShell(command)
    const files = useWorkspace.getState().files
    let stdout = ''
    switch (verb) {
      case 'help': stdout = 'help  pwd  ls [folder]  cat <file>  echo <text>  python <file>  js <file>  clear'; break
      case 'pwd': stdout = '/project'; break
      case 'ls': {
        const dir = rest[0] && rest[0] !== '.' ? cleanPath(rest[0]) : ''
        if (dir && !useWorkspace.getState().folders.includes(dir)) throw new Error(`Folder not found: ${dir}`)
        stdout = [...useWorkspace.getState().folders.filter(path => folderOf(path) === dir).map(path => nameOf(path) + '/'),
          ...Object.keys(files).filter(path => folderOf(path) === dir).map(nameOf)].sort().join('\n')
        break
      }
      case 'cat': {
        const path = cleanPath(rest[0])
        if (!own(files, path)) throw new Error(`File not found: ${path}`)
        stdout = binary(files[path]) ? 'Binary file' : files[path]
        break
      }
      case 'echo': stdout = rest.join(' '); break
      case 'python':
      case 'js': return execute(verb === 'js' ? 'javascript' : 'python', cleanPath(rest[0]), undefined, signal)
      case 'clear': useRuntime.setState({ terminal: [] }); break
      default: throw new Error('Command unavailable. Enter help for available commands.')
    }
    if (stdout) terminal(stdout.slice(0, 64_000))
    return { ok: true, stdout: stdout.slice(0, 64_000), stderr: '' }
  } catch (error) {
    const stderr = messageOf(error)
    terminal(stderr, 'stderr')
    return { ok: false, stdout: '', stderr }
  }
}
