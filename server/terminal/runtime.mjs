import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const pty = fileURLToPath(new URL('./pty.py', import.meta.url))
export const image = 'rev9-workspace:2026-12'
export const volume = 'rev9-studio-workspace'
const prefix = 'rev9-studio-shell-'

export function containerOptions(name, network = 'none') {
  return [
    'run', '--rm', '--name', name, '--init', '--user', '1000:1000',
    '--security-opt', 'no-new-privileges', '--cap-drop', 'ALL', '--read-only',
    '--network', network, '--memory', '1536m', '--memory-swap', '1536m', '--cpus', '1.5', '--pids-limit', '192',
    '--mount', 'type=volume,source=' + volume + ',target=/workspace', '--workdir', '/workspace',
    '--tmpfs', '/tmp:rw,nosuid,nodev,size=256m',
    '--env', 'HOME=/workspace', '--env', 'TERM=xterm-256color',
    '--env', 'PATH=/workspace/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
  ]
}

export function makeDockerRuntime(network = 'none') {
  if (!['none', 'bridge'].includes(network)) throw new Error('Invalid terminal network setting.')
  return {
    start() {
      const name = prefix + randomUUID()
      const args = [...containerOptions(name, network), '-it', image,
        'timeout', '-k', '5s', '60m', '/bin/bash', '--noprofile', '--norc', '-i']
      const process = spawn('python3', ['-I', pty, 'docker', ...args], { stdio: ['pipe', 'pipe', 'pipe'] })
      let stopped = false
      const remove = () => execFile('docker', ['rm', '-f', name], { timeout: 5000 }, () => {})
      return {
        process,
        stop() {
          if (stopped) return
          stopped = true
          // Stop a live container and cover a disconnect during docker run.
          process.once('close', remove)
          process.kill('SIGTERM')
          remove()
        },
      }
    },
    copy(files) {
      const dir = 'rev9-import-' + Date.now() + '-' + randomUUID().slice(0, 8)
      const name = prefix + 'copy-' + randomUUID()
      return new Promise((resolve, reject) => {
        const process = spawn('docker', [...containerOptions(name), '-i', image,
          'timeout', '25s', 'python3', '-I', '/opt/rev9/copy-workspace.py', dir], { stdio: ['pipe', 'ignore', 'ignore'] })
        const limit = setTimeout(() => {
          process.kill('SIGTERM')
          execFile('docker', ['rm', '-f', name], { timeout: 5000 }, () => {})
        }, 27_000)
        process.stdin.on('error', () => {})
        process.once('error', () => { clearTimeout(limit); reject(new Error('Docker could not start.')) })
        process.once('close', code => {
          clearTimeout(limit)
          if (code === 0) resolve('/workspace/' + dir)
          else reject(new Error('Workspace copy could not be completed.'))
        })
        process.stdin.end(JSON.stringify(files))
      })
    },
  }
}
