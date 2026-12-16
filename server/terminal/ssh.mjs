import { spawn, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const bridge = fileURLToPath(new URL('./pty.py', import.meta.url))
const aliasPattern = /^[a-z][a-z0-9-]{0,39}$/
const digest = data => createHash('sha256').update(data).digest('hex')
const env = { PATH: '/usr/bin:/bin', TERM: 'xterm-256color', LANG: 'C.UTF-8' }

function validate({ alias, host, port, user, hostKey }) {
  if (![alias, host, user, hostKey].every(field => typeof field === 'string') ||
      !aliasPattern.test(alias) || !Number.isInteger(port) || port < 1 || port > 65535 ||
      !/^[a-zA-Z_][a-zA-Z0-9_.-]{0,62}$/.test(user) || user.toLowerCase() === 'root' ||
      !host || host.length > 253 || (!isIP(host) && !host.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part))) ||
      !/^(ssh-ed25519|ecdsa-sha2-nistp256|ssh-rsa) [a-zA-Z0-9+/]{52,2048}={0,2}$/.test(hostKey))
    throw new Error('Check the alias, host, port, non-root username and public SSH host key.')
}

// Provisioning is deliberately local to the relay owner. No private key or
// arbitrary file path is accepted over HTTP or supplied in a model request.
export function provision(dir, target) {
  validate(target)
  const root = join(dir, target.alias)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  mkdirSync(root, { mode: 0o700 })
  try {
    const known = join(root, 'known_hosts')
    writeFileSync(known, target.alias + ' ' + target.hostKey + '\n', { mode: 0o600 })
    execFileSync('ssh-keygen', ['-lf', known], { env, stdio: 'ignore' })
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'rev9-' + target.alias, '-f', join(root, 'identity')], { env })
    writeFileSync(join(root, 'target.json'), JSON.stringify(target), { mode: 0o600 })
    return readFileSync(join(root, 'identity.pub'), 'utf8').trim()
  } catch {
    // mkdirSync above succeeded exclusively. Only remove our unfinished profile.
    rmSync(root, { recursive: true, force: true })
    throw new Error('Unable to create the SSH profile. Verify the host public key and ssh-keygen installation.')
  }
}

export function sshProfiles(dir) {
  if (!dir) return []
  if (!/^\/[a-zA-Z0-9_./-]+$/.test(dir)) throw new Error('Invalid SSH directory.')
  let names
  try { names = readdirSync(dir) } catch (e) { if (e.code === 'ENOENT') return []; throw e }
  return names.filter(name => aliasPattern.test(name)).sort().map(alias => {
    const root = join(dir, alias)
    const target = JSON.parse(readFileSync(join(root, 'target.json'), 'utf8'))
    validate(target)
    const { user, host, port, hostKey } = target
    if (alias !== target.alias || readFileSync(join(root, 'known_hosts'), 'utf8') !== alias + ' ' + hostKey + '\n')
      throw new Error('Pinned host key mismatch.')
    const publicKey = readFileSync(join(root, 'identity.pub'), 'utf8').trim()
    if (!/^ssh-ed25519 [a-zA-Z0-9+/]{68} rev9-[a-z0-9-]+$/.test(publicKey))
      throw new Error('Invalid client public key.')
    const id = digest(JSON.stringify([alias, user, host, port, hostKey, publicKey]))
    return { id, alias, user, host, port, publicKey }
  })
}

export function sshArgs(dir, target, command) {
  const root = join(dir, target.alias)
  return ['-F', '/dev/null', '-oBatchMode=yes', '-oIdentitiesOnly=yes', '-oIdentityAgent=none',
    '-oForwardAgent=no', '-oForwardX11=no', '-oClearAllForwardings=yes', '-oPermitLocalCommand=no',
    '-oStrictHostKeyChecking=yes', '-oGlobalKnownHostsFile=/dev/null', '-oUpdateHostKeys=no',
    '-oHostKeyAlias=' + target.alias, '-oUserKnownHostsFile=' + join(root, 'known_hosts'),
    '-oConnectTimeout=12', '-oServerAliveInterval=15', '-oServerAliveCountMax=2', '-e', 'none',
    '-i', join(root, 'identity'), '-p', String(target.port), '-l', target.user,
    command === undefined ? '-tt' : '-T', '--', target.host, ...(command === undefined ? [] : [command])]
}

export function makeSSH(dir) {
  const list = () => sshProfiles(dir)
  function target(id) {
    const profile = list().find(item => item.id === id)
    if (!profile) throw new Error('Unknown SSH target.')
    return profile
  }
  return {
    list,
    start(id) {
      const child = spawn('python3', ['-I', bridge, 'ssh', ...sshArgs(dir, target(id))], { env })
      return { process: child, stop: () => child.kill('SIGTERM') }
    },
    run(id, command, signal) {
      signal.throwIfAborted()
      if (typeof command !== 'string' || !command.trim() || Buffer.byteLength(command) > 16384 ||
          /[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(command)) throw new Error('Invalid command.')
      const child = spawn('ssh', sshArgs(dir, target(id), command), { env, stdio: ['ignore', 'pipe', 'pipe'] })
      return new Promise((resolve, reject) => {
        const chunks = []
        let bytes = 0
        const cancel = () => child.kill('SIGKILL')
        signal.addEventListener('abort', cancel, { once: true })
        function collect(chunk) {
          if (bytes < 65536) chunks.push(chunk.subarray(0, 65536 - bytes))
          bytes += chunk.length
        }
        child.stdout.on('data', collect)
        child.stderr.on('data', collect)
        child.once('error', reject)
        child.once('close', code => {
          signal.removeEventListener('abort', cancel)
          if (signal.aborted || code === null) return reject(new Error('SSH stopped.'))
          resolve({ code, output: Buffer.concat(chunks).toString('utf8') + (bytes > 65536 ? '\n[Output truncated]' : '') })
        })
      })
    },
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir, alias, host, user, port, key] = process.argv.slice(2)
  if (!dir || !alias || !host || !user || !port || !key)
    throw new Error('Usage: node server/terminal/ssh.mjs DIRECTORY ALIAS HOST USER PORT "HOST_PUBLIC_KEY"')
  const hostKey = key.trim().split(/\s+/).slice(0, 2).join(' ')
  console.log(provision(resolve(dir), { alias, host, user, port: Number(port), hostKey }))
}
