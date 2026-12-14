export const PYODIDE_VERSION = '0.27.7'
export const PYTHON_PACKAGES = { numpy: '2.0.2', pandas: '2.2.3', matplotlib: '3.8.4', pillow: '10.2.0' } as const
export const PYTHON_CORE = ['pyodide.js', 'pyodide.asm.js', 'pyodide.asm.wasm', 'python_stdlib.zip'] as const
export const PYTHON_LOCK = 'pyodide-lock.json'

type Wheel = { version: string; file_name: string; sha256: string; depends: string[] }
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// Use the locked dependency closure, and keep the original Pyodide metadata
// for each selected wheel so Pyodide can unpack and initialize it normally.
export function selectedPythonLock(raw: unknown) {
  if (!object(raw) || !object(raw.info) || raw.info.version !== PYODIDE_VERSION || !object(raw.packages))
    throw new Error('The Python package lock does not match Pyodide ' + PYODIDE_VERSION + '.')
  const available = raw.packages
  const packages: Record<string, Wheel> = Object.create(null)
  const filenames = new Set<string>()
  function include(name: string, version?: string) {
    if (Object.hasOwn(packages, name)) {
      if (version && packages[name].version !== version) throw new Error('Unexpected Python package version for ' + name + '.')
      return
    }
    const entry = available[name]
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(name) || !Object.hasOwn(available, name) || !object(entry) ||
      typeof entry.version !== 'string' || (version && entry.version !== version) ||
      typeof entry.file_name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,239}\.whl$/.test(entry.file_name) ||
      filenames.has(entry.file_name) || typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256) ||
      !Array.isArray(entry.depends) || !entry.depends.every(dep => typeof dep === 'string'))
      throw new Error('Invalid or missing pinned Python wheel for ' + name + '.')
    filenames.add(entry.file_name)
    packages[name] = { ...entry, version: entry.version, file_name: entry.file_name, sha256: entry.sha256, depends: entry.depends }
    entry.depends.forEach(dep => include(dep))
  }
  for (const [name, version] of Object.entries(PYTHON_PACKAGES)) include(name, version)
  return { info: raw.info, packages }
}
