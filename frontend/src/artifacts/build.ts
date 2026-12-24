import { loadFontBytes, typography, type FontBytes } from './fonts.ts'
import { planLayout } from './layout.ts'
import { validateArtifact, type Artifact } from './spec.ts'

export async function buildArtifact(artifact: Artifact, fonts?: FontBytes, signal?: AbortSignal) {
  const checked = validateArtifact(artifact.kind, artifact.spec, {
    id: artifact.id, files: {}, keys: [], sources: [], previous: artifact,
  })
  const type = typography(fonts ?? await loadFontBytes())
  signal?.throwIfAborted()
  const layout = planLayout(checked, type)
  const bytes = checked.kind === 'pdf'
    ? await (await import('./pdf.ts')).renderPdf(checked, layout, type, signal)
    : await (await import('./slides.ts')).renderSlides(checked, layout, signal)
  signal?.throwIfAborted()
  if (bytes.length > 16_000_000) throw new Error('The generated file exceeds 16 MB. Use smaller images or shorten the document.')
  return { bytes, layout }
}

const cache = new WeakMap<Artifact, ReturnType<typeof buildArtifact>>()
export function preparedArtifact(artifact: Artifact, signal?: AbortSignal) {
  let job = cache.get(artifact)
  if (!job) {
    job = buildArtifact(artifact, undefined, signal).catch(error => {
      cache.delete(artifact)
      throw error
    })
    cache.set(artifact, job)
  }
  return job
}
