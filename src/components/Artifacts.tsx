import { ChevronLeft, ChevronRight, Download, FileText, Presentation, Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'
import { artifactFilename, imageURL, type Artifact } from '../artifacts/spec'
import { chartColors, palettes, type ChartBox, type Layout } from '../artifacts/layout'
import { messageOf } from '../shared'
import { Modal } from './common'
import { useDownloads } from './Downloads'

export function ArtifactCard({ artifact, preview, revise, disabled }: {
  artifact: Artifact; preview: () => void; revise: () => void; disabled: boolean
}) {
  const Icon = artifact.kind === 'pdf' ? FileText : Presentation
  return <div className="artifact-card">
    <Icon size={20} aria-hidden />
    <span className="artifact-name">{artifactFilename(artifact)}</span>
    <button className="cp-action" type="button" onClick={preview}>Preview</button>
    <ArtifactDownload artifact={artifact} />
    <button className="cp-action" type="button" disabled={disabled} onClick={revise}><Sparkles size={14} />Revise</button>
  </div>
}

function ArtifactDownload({ artifact }: { artifact: Artifact }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const download = useDownloads()
  async function save() {
    setBusy(true)
    setError('')
    try {
      const { preparedArtifact } = await import('../artifacts/build')
      const { bytes } = await preparedArtifact(artifact)
      download.artifact(artifactFilename(artifact), bytes, artifact.kind)
    } catch (error) { setError(messageOf(error)) }
    finally { setBusy(false) }
  }
  return <>
    <button className="cp-action" type="button" disabled={busy} onClick={() => void save()}><Download size={14} />{busy ? 'Preparing…' : 'Download'}</button>
    {error && <span role="alert" className="artifact-error">{error}</span>}
  </>
}

function ChartPreview({ item, theme }: { item: ChartBox; theme: Layout['theme'] }) {
  const { x, y, width, height, data } = item
  const palette = palettes[theme]
  const values = data.series.flatMap(series => series.values)
  const low = Math.min(0, ...values)
  const high = Math.max(0, ...values)
  const start = x + 58
  const w = width - 82
  const h = height - 60
  const spacing = w / data.labels.length
  const column = spacing * 0.72 / data.series.length
  const plotY = (value: number) => y + 16 + (high - value) / (high - low || 1) * h
  const plotX = (index: number) => start + spacing * (index + 0.5)
  const baseline = plotY(0)
  return <g aria-label={data.title}>
    <title>{data.title + ': ' + data.series.map(series => series.name + ' ' + series.values.join(', ')).join('; ')}</title>
    <path d={`M ${start} ${y + 16} V ${y + 16 + h} M ${start} ${baseline} H ${start + w}`} stroke={'#' + palette.border} fill="none" />
    {[...new Set([high, 0, low])].map(value => <text key={value} x={start - 8} y={plotY(value) + 4} textAnchor="end"
      fontSize="11" fill={'#' + palette.muted}>{value.toLocaleString(undefined, { notation: 'compact' })}</text>)}
    {data.series.map((series, s) => data.style === 'line' ? <g key={s} fill={'#' + chartColors[s]}>
      <polyline points={series.values.map((value, i) => `${plotX(i)},${plotY(value)}`).join(' ')} stroke={'#' + chartColors[s]} strokeWidth={3} fill="none" />
      {series.values.map((value, i) => <circle key={i} cx={plotX(i)} cy={plotY(value)} r="4" />)}
    </g> : <g key={s} fill={'#' + chartColors[s]}>
      {series.values.map((value, i) => <rect key={i} x={plotX(i) - spacing * 0.36 + s * column}
        y={Math.min(baseline, plotY(value))} width={column - 3} height={Math.abs(plotY(value) - baseline)} />)}
    </g>)}
    {data.labels.map((label, i) => <text key={i} x={plotX(i)} y={y + height - 26} textAnchor="middle" fontSize="11" fill={'#' + palette.ink}>{label}</text>)}
    {data.series.length > 1 && data.series.map((series, i) => <text key={i} x={start + i * w / data.series.length}
      y={y + height - 7} fontSize="12" fill={'#' + chartColors[i]}>{series.name}</text>)}
  </g>
}

function PreviewPage({ layout, index, kind }: { layout: Layout; index: number; kind: Artifact['kind'] }) {
  const page = layout.pages[index]
  const palette = palettes[layout.theme]
  return <svg className="artifact-sheet" viewBox={`0 0 ${layout.width} ${layout.height}`}
    style={{ maxWidth: kind === 'pdf' ? 650 : 850 }} aria-label={`${kind === 'pdf' ? 'Page' : 'Slide'} ${index + 1}`}>
    <rect width={layout.width} height={layout.height} fill={'#' + palette.background} />
    {kind === 'slides' && <rect x={48} y={26} width={30} height={4} fill={'#' + palette.accent} />}
    {page.items.map((item, i) => {
      if (item.type === 'text') {
        const line = <text x={item.x} y={item.y + item.size * 1.05} fontSize={item.size}
          fontWeight={item.bold ? 700 : 400} fill={'#' + palette[item.color]}
          textDecoration={item.url ? 'underline' : undefined}>{item.text}</text>
        return item.url ? <a key={i} href={item.url} target="_blank" rel="noopener noreferrer">{line}</a> : <g key={i}>{line}</g>
      }
      if (item.type === 'image') return <image key={i} href={imageURL(item.asset)} x={item.x} y={item.y} width={item.width}
        height={item.height} aria-label={item.alt}><title>{item.alt}</title></image>
      if (item.type === 'chart') return <ChartPreview key={i} item={item} theme={layout.theme} />
      let y = item.y
      return <g key={i}>{item.rows.map((row, r) => {
        const top = y
        const w = item.width / row.lines.length
        y += row.height
        return <g key={r}>{row.lines.map((lines, col) => <g key={col}>
          <rect x={item.x + col * w} y={top} width={w} height={row.height}
            fill={'#' + palette[row.header ? 'fill' : 'background']} stroke={'#' + palette.border} strokeWidth=".6" />
          {lines.map((line, n) => <text key={n} x={item.x + col * w + item.padding}
            y={top + item.padding + item.fontSize * 1.05 + n * item.lineHeight} fontSize={item.fontSize}
            fontWeight={row.header ? 700 : 400} fill={'#' + palette[row.header ? 'accent' : 'ink']}>{line}</text>)}
        </g>)}</g>
      })}</g>
    })}
    <text x={kind === 'pdf' ? layout.width / 2 : layout.width - 48} y={layout.height - 27}
      textAnchor={kind === 'pdf' ? 'middle' : 'end'} fontSize={kind === 'pdf' ? 9 : 11} fill={'#' + palette.muted}>
      {kind === 'pdf' ? `Page ${index + 1} of ${layout.pages.length}` : index + 1}
    </text>
  </svg>
}

export function ArtifactPreview({ artifact, close, revise, disabled }: {
  artifact: Artifact; close: () => void; revise: () => void; disabled: boolean
}) {
  const [index, setIndex] = useState(0)
  const [layout, setLayout] = useState<Layout>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    void import('../artifacts/build').then(({ preparedArtifact }) => preparedArtifact(artifact))
      .then(result => { if (active) setLayout(result.layout) })
      .catch(error => { if (active) setError(messageOf(error)) })
    return () => { active = false }
  }, [artifact])
  const at = Math.min(index, (layout?.pages.length ?? 1) - 1)
  const unit = artifact.kind === 'pdf' ? 'Page' : 'Slide'
  return <Modal title={artifact.spec.title} close={close}>
    <div className="artifact-preview-actions">
      <ArtifactDownload artifact={artifact} />
      <button className="cp-action" type="button" disabled={disabled} onClick={revise}><Sparkles size={14} />Revise with agent</button>
      {layout && <div className="artifact-pager">
        <button type="button" className="cp-action" aria-label={`Previous ${unit.toLowerCase()}`} disabled={at === 0} onClick={() => setIndex(at - 1)}><ChevronLeft size={17} /></button>
        <span role="status">{unit} {at + 1} of {layout.pages.length}</span>
        <button type="button" className="cp-action" aria-label={`Next ${unit.toLowerCase()}`} disabled={at === layout.pages.length - 1} onClick={() => setIndex(at + 1)}><ChevronRight size={17} /></button>
      </div>}
    </div>
    {error ? <p role="alert" className="artifact-error">{error}</p> : layout ? <>
      <div className="artifact-preview-frame" tabIndex={0}><PreviewPage layout={layout} index={at} kind={artifact.kind} /></div>
      {layout.pages[at].notes && <details className="artifact-notes"><summary>Speaker notes</summary><p>{layout.pages[at].notes}</p></details>}
    </> : <p role="status">Preparing preview…</p>}
  </Modal>
}
