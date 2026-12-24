import { accountKey } from './storage.ts'
import type { ProjectHistory } from './projectTypes'

const database = accountKey('rev9-studio-checkpoints-v1')
const table = 'tasks'
const drafts = 'autopilot-baseline'

function accessLegacy(expected?: ProjectHistory): Promise<ProjectHistory> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(database, 2)
    let blocked = false
    open.onblocked = () => {
      blocked = true
      reject(new Error('Checkpoint storage is blocked. Close other Rev9 tabs and retry.'))
    }
    open.onupgradeneeded = () => {
      if (blocked) { open.transaction?.abort(); return }
      const db = open.result
      if (!db.objectStoreNames.contains(table)) db.createObjectStore(table, { keyPath: 'id' }).createIndex('byTime', 'created')
      if (!db.objectStoreNames.contains(drafts)) db.createObjectStore(drafts)
    }
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      try {
        if (blocked) return
        const tx = db.transaction([table, drafts], expected ? 'readwrite' : 'readonly')
        const tasks = tx.objectStore(table)
        const baseline = tx.objectStore(drafts)
        const items = tasks.getAll()
        const saved = baseline.get('current')
        const result = () => ({ tasks: items.result, baseline: saved.result })
        if (expected) saved.onsuccess = () => {
          if (JSON.stringify(result()) !== JSON.stringify(expected)) return
          tasks.clear()
          baseline.clear()
        }
        tx.oncomplete = () => resolve(result())
        tx.onabort = () => reject(tx.error ?? new Error('The checkpoint transaction was aborted.'))
      } catch (error) { reject(error) }
      finally { db.close() }
    }
  })
}

export const readLegacyCheckpoints = () => accessLegacy()
export const clearLegacyCheckpoints = (expected: ProjectHistory) => accessLegacy(expected)
