import { createHash } from 'node:crypto'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

// Restores the bundled Python wheels when a checkout lacks them. Pyodide's own lock file supplies the checksums.
const folder = new URL('../vendor/pyodide/0.27.7/', import.meta.url).pathname
const wheels = [
  'contourpy-1.3.0-cp312-cp312-pyodide_2024_0_wasm32.whl',
  'cycler-0.12.1-py3-none-any.whl',
  'fonttools-4.51.0-py3-none-any.whl',
  'kiwisolver-1.4.5-cp312-cp312-pyodide_2024_0_wasm32.whl',
  'matplotlib-3.8.4-cp312-cp312-pyodide_2024_0_wasm32.whl',
  'matplotlib_pyodide-0.2.3-py3-none-any.whl',
  'numpy-2.0.2-cp312-cp312-pyodide_2024_0_wasm32.whl',
  'packaging-24.2-py3-none-any.whl',
  'pandas-2.2.3-cp312-cp312-pyodide_2024_0_wasm32.whl',
  'pillow-10.2.0-cp312-cp312-pyodide_2024_0_wasm32.whl',
  'pyparsing-3.1.2-py3-none-any.whl',
  'python_dateutil-2.9.0.post0-py2.py3-none-any.whl',
  'pytz-2024.1-py2.py3-none-any.whl',
  'six-1.16.0-py2.py3-none-any.whl',
]
const lock = JSON.parse(await readFile(join(dirname(createRequire(import.meta.url).resolve('pyodide')), 'pyodide-lock.json'), 'utf8'))
const hashes = new Map(Object.values(lock.packages).map(p => [p.file_name, p.sha256]))
await mkdir(folder, { recursive: true })
await Promise.all(wheels.map(async name => {
  if (await access(folder + name).then(() => true, () => false)) return
  const response = await fetch('https://cdn.jsdelivr.net/pyodide/v0.27.7/full/' + name)
  if (!response.ok) throw new Error(`Could not download ${name}: HTTP ${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (createHash('sha256').update(bytes).digest('hex') !== hashes.get(name)) throw new Error(name + ' failed its checksum.')
  await writeFile(folder + name, bytes)
}))
