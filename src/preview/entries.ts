import type { FilesMap } from '../store/types'
import { binary } from '../workspace/content'

export function htmlEntries(files: FilesMap) {
  return Object.keys(files).filter(path => /\.html?$/i.test(path) && !binary(files[path])).sort((a, b) =>
    Number(b === 'index.html') - Number(a === 'index.html') || a.localeCompare(b))
}
