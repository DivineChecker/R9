import { messageOf, own } from '../shared.ts'
import { cleanPath } from './paths.ts'
import { draftTree, MAX_FILE_CHARS, writeFile, writeFolder, type FileTree } from './writes.ts'
import { zipEntries } from './zipReader.ts'

export const FILE_LIMIT = 500
export const EXPANDED_LIMIT = 8 * 1024 * 1024
const ZIP_LIMIT = 16 * 1024 * 1024
const ENTRY_LIMIT = 10000
const FOLDER_LIMIT = 1000
const excluded = /(^|\/)(\.git|node_modules)(\/|$)/i
const binarySuffix = /\.(?:bin|exe|dll|wasm|so|dylib|o|class|pyc|pdf|docx?|xlsx?|pptx?|png|jpe?g|webp|gif|avif|bmp|ico|tiff?|woff2?|ttf|otf|mp[34]|wav|ogg|mov|webm|sqlite3?|gz|rar|7z|zip|tar|bz2|xz)$/i
export const isBinaryImportPath = (path: string) => binarySuffix.test(path)
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export type Source = { path: string; file?: File; folder?: boolean; issue?: string }
type Skipped = { path: string; reason: string }
export type ImportPlan = {
  before: FileTree; next: FileTree; added: string[]; overwrite: string[]
  folders: string[]; skipped: Skipped[]
}

function invalid(path: string) {
  try {
    if (cleanPath(path) !== path || path.split('/').some(part => part.trim() !== part) ||
      /[\u202a-\u202e\u2066-\u2069]|%(?:2e|2f|5c|00)/i.test(path)) return 'Unsafe path'
  } catch { return 'Unsafe path' }
  return excluded.test(path) ? 'Excluded directory' : ''
}

export function pickedFiles(files: FileList | File[]): Source[] {
  // A folder picker gives us a flat list, often with thousands of dependency
  // files. Report a single exclusion per ignored subtree, just like a drop.
  const ignored = new Set<string>()
  const inputs: Source[] = []
  for (const file of files) {
    const path = file.webkitRelativePath || file.name
    const match = excluded.exec(path)
    if (match) {
      const dir = path.slice(0, match.index + match[0].length).replace(/\/$/, '')
      if (!ignored.has(dir)) inputs.push({ path: dir, issue: 'Excluded directory' })
      ignored.add(dir)
    } else inputs.push({ path, file })
    if (inputs.length > ENTRY_LIMIT) break
  }
  return inputs
}

// DataTransfer is only readable during the synchronous part of the drop.
export function droppedFiles(data: DataTransfer): AsyncIterable<Source> {
  const roots = Array.from(data.items ?? []).filter(item => item.kind === 'file')
    .map(item => ({ entry: item.webkitGetAsEntry?.(), file: item.getAsFile() }))
  const fallback = roots.length ? [] : pickedFiles(data.files)
  return (async function* () {
    for (const { entry, file } of roots) {
      if (entry) yield* walk(entry, '')
      else if (file) yield { path: file.name, file }
      else yield { path: 'Dropped item', issue: 'Unreadable item. Try the folder picker.' }
    }
    yield* fallback
  })()
}

async function* walk(entry: FileSystemEntry, prefix: string): AsyncGenerator<Source> {
  const path = prefix + entry.name
  const issue = invalid(path)
  if (issue) { yield { path, issue }; return }
  if (entry.isDirectory) {
    yield { path, folder: true }
    const reader = (entry as FileSystemDirectoryEntry).createReader()
    while (true) {
      let batch: FileSystemEntry[]
      try { batch = await new Promise((ok, fail) => reader.readEntries(ok, fail)) }
      catch { yield { path, issue: 'Cannot read directory' }; return }
      if (!batch.length) return
      for (const item of batch) yield* walk(item, path + '/')
    }
  } else {
    try {
      const file = await new Promise<File>((ok, fail) => (entry as FileSystemFileEntry).file(ok, fail))
      yield { path, file }
    } catch { yield { path, issue: 'Cannot read file' } }
  }
}

class BatchLimit extends Error {}

export async function prepareImport(sources: AsyncIterable<Source> | Iterable<Source>, tree: FileTree, signal?: AbortSignal) {
  const before = { files: tree.files, folders: tree.folders }
  const next = draftTree(before)
  const plan: ImportPlan = { before, next, added: [], overwrite: [], folders: [], skipped: [] }
  const accepted = new Set<string>()
  let scanned = 0, files = 0, remaining = EXPANDED_LIMIT, archives = ZIP_LIMIT
  function skip(path: string, reason: string) {
    plan.skipped.push({ path: path.slice(0, 300), reason })
  }
  async function scan() {
    if (++scanned > ENTRY_LIMIT) throw new BatchLimit('Too many entries. Choose up to 10,000 files and directories to scan.')
    if (scanned % 100 === 0) await new Promise(resolve => setTimeout(resolve, 0))
    signal?.throwIfAborted()
  }
  function checkFolders() {
    if (next.folders.length - before.folders.length > FOLDER_LIMIT) throw new BatchLimit('Import exceeds 1,000 new folders.')
  }
  function stageFolder(path: string) {
    try { writeFolder(next, path) } catch (error) { return skip(path, messageOf(error)) }
    checkFolders()
  }
  async function stage(path: string, size: number, read: (budget: number) => Uint8Array | Promise<Uint8Array>) {
    if (++files > FILE_LIMIT) throw new BatchLimit('Import exceeds 500 files. Select a smaller batch.')
    if (accepted.has(path)) return skip(path, 'Duplicate in import')
    if (isBinaryImportPath(path)) return skip(path, 'Binary file or nested archive')
    if (size > remaining) throw new BatchLimit('Import exceeds 8 MiB of expanded data. Select a smaller batch.')
    if (size > MAX_FILE_CHARS * 3) return skip(path, 'Exceeds 750,000 characters')
    const bytes = await read(remaining)
    remaining -= bytes.length
    if (bytes.length !== size || remaining < 0) throw new BatchLimit('Unexpected file size. Import cancelled.')
    let content: string
    try { content = decoder.decode(bytes) } catch { return skip(path, 'Binary or non-UTF-8 file') }
    if (/[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(content)) return skip(path, 'Binary file')
    try { writeFile(next, path, content) } catch (error) { return skip(path, messageOf(error)) }
    accepted.add(path)
    if (!own(before.files, path)) plan.added.push(path)
    else if (content === before.files[path]) skip(path, 'Unchanged')
    else plan.overwrite.push(path)
    checkFolders()
  }

  for await (const { path, file, folder, issue } of sources) {
    await scan()
    const reason = invalid(path) || issue
    if (reason) { skip(path, reason); continue }
    if (folder) { stageFolder(path); continue }
    if (!file) { skip(path, 'Cannot read file'); continue }
    const zip = !path.includes('/') && /\.zip$/i.test(path)
    try {
      if (!zip) {
        await stage(path, file.size, async () => new Uint8Array(await file.arrayBuffer()))
        continue
      }
      archives -= file.size
      if (archives < 0) throw new BatchLimit('ZIP inputs exceed 16 MiB in total.')
      const data = new Uint8Array(await file.arrayBuffer())
      for (const entry of zipEntries(data)) {
        await scan()
        const dir = entry.name.endsWith('/')
        const name = dir ? entry.name.slice(0, -1) : entry.name
        const issue = invalid(name) || entry.issue
        if (issue) { skip(entry.name, issue); continue }
        if (dir) stageFolder(name)
        else await stage(name, entry.size, entry.read)
      }
    } catch (error) {
      if (error instanceof BatchLimit || signal?.aborted) throw error
      if (zip) throw new Error('Cannot safely read ' + path + '. Invalid or unsupported ZIP. Nothing imported.')
      skip(path, 'Cannot read file')
    }
  }
  signal?.throwIfAborted()
  plan.folders = next.folders.slice(before.folders.length)
  return plan
}

export function approvedTree(plan: ImportPlan, current: FileTree, overwrite: boolean) {
  if (current.files !== plan.before.files || current.folders !== plan.before.folders)
    throw new Error('Workspace changed during review. Select the files again.')
  const tree = draftTree(plan.next)
  if (!overwrite) for (const path of plan.overwrite) tree.files[path] = current.files[path]
  return tree
}
