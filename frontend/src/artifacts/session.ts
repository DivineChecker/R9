import { uid } from '../shared'
import { artifactFilename, validateArtifact, type Artifact, type ArtifactKind, type Source } from './spec'
import type { FilesMap } from '../store/types'

export function artifactSession({ signal, keys, files, sources, attachments, add, previous }: {
  signal: AbortSignal; keys: string[]; files: () => FilesMap; sources: () => Source[]
  attachments: () => number; add: (artifact: Artifact) => void; previous?: Artifact
}) {
  return {
    revision: previous ? JSON.stringify({ kind: previous.kind, spec: previous.spec, sources: previous.sources }) : '',
    async create(kind: ArtifactKind, spec: unknown) {
      signal.throwIfAborted()
      if (attachments() >= 3) throw new Error('Attach up to 3 generated documents per task.')
      const artifact = validateArtifact(kind, spec, { id: uid(), sources: sources(), files: files(), keys, previous })
      const { preparedArtifact } = await import('./build')
      const output = await preparedArtifact(artifact, signal)
      signal.throwIfAborted()
      add(artifact)
      return { name: artifactFilename(artifact), format: kind === 'pdf' ? 'PDF' : 'PowerPoint',
        ...(kind === 'pdf' ? { pages: output.layout.pages.length } : { slides: output.layout.pages.length }),
        bytes: output.bytes.length, preview: 'Available under this reply for preview, revision and download.' }
    },
  }
}

export type ArtifactSession = ReturnType<typeof artifactSession>
