import './diagrams.css'
import { usePageContext } from '../../assistant/page-context'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import diagramFiles, { type DiagramFile } from 'virtual:diagram-files'
import pendingMd from '../../../../../../docs/diagrams/model/PENDING.md?raw'
import { formatAgo, formatDateTime } from '../../../../api/dev-logic'
import { ModulePage } from '../../components'
import { countPending } from './pending'
import { clampScale, fitView, zoomAt, type View } from './view'

// Files are served by the diagram-files plugin (vite.config.ts) under <base>diagram-files/.
const url = (name: string) => `${import.meta.env.BASE_URL}diagram-files/${name.split('/').map(encodeURIComponent).join('/')}`
const pages = diagramFiles.filter((f) => f.kind === 'html')
const images = diagramFiles.filter((f) => f.kind === 'png')
const sources = new Map(diagramFiles.filter((f) => f.kind === 'drawio').map((f) => [f.name, f]))
const baseName = (n: string) => n.split('/').pop() ?? n
const title = (n: string) => baseName(n).replace(/\.[^.]+$/, '').replace(/[-_]/g, ' ')
/** the matching .drawio source of a png, when it exists */
const sourceOf = (png: DiagramFile) => sources.get(png.name.replace(/\.png$/, '.drawio'))
// file times come from the real disk, so "ago" uses the real clock (not the mock clock)
const builtAgo = (f: DiagramFile) => `built ${formatAgo(f.modified, new Date())}`

function PendingBadge() {
  const n = countPending(pendingMd)
  return (
    <div className="dg-pending" role="status">
      <span className={n > 0 ? 'dc-tag dc-tag--warn' : 'dc-tag dc-tag--ok'}>{n > 0 ? `${n} diagram updates pending` : 'Diagrams are up to date'}</span>
      {n > 0 && <span className="dg-pending__hint">Rebuild with <code>./scripts/build_views.sh</code> (ask Claude to update the diagrams).</span>}
    </div>
  )
}

function Pages({ files, current, onPick }: { files: DiagramFile[]; current: DiagramFile; onPick: (n: string) => void }) {
  return (
    <>
      <div className="dg-bar">
        <div className="dc-tabs dg-list" role="tablist" aria-label="Interactive page">
          {files.map((f) => (
            <button key={f.name} type="button" role="tab" aria-selected={f === current} className="dc-tab" title={formatDateTime(f.modified)} onClick={() => onPick(f.name)}>
              {title(f.name)}<span className="dg-when">{builtAgo(f)}</span>
            </button>
          ))}
        </div>
        <a className="dc-btn dc-btn--sm" href={url(current.name)} target="_blank" rel="noreferrer">Open in new tab</a>
      </div>
      <iframe key={current.name} data-assist-id="diagrams-frame" className="dg-frame" src={url(current.name)} title={title(current.name)} />
      <p className="dc-faint">The system map needs internet: it loads its graph library from a CDN.</p>
    </>
  )
}

function Viewer({ file, files, onPick }: { file: DiagramFile; files: DiagramFile[]; onPick: (n: string) => void }) {
  const stage = useRef<HTMLDivElement>(null)
  const [natural, setNatural] = useState({ w: 0, h: 0 })
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const drag = useRef<{ x: number; y: number } | null>(null)
  const src = sourceOf(file)
  const idx = files.indexOf(file)

  const box = () => ({ w: stage.current?.clientWidth ?? 0, h: stage.current?.clientHeight ?? 0 })
  const fit = useCallback(() => setView(fitView(box(), natural)), [natural])
  const zoom = useCallback((factor: number) => { const b = box(); setView((v) => zoomAt(v, factor, b.w / 2, b.h / 2)) }, [])
  const actual = useCallback(() => { const b = box(); setView((v) => zoomAt(v, 1 / v.scale, b.w / 2, b.h / 2)) }, [])
  const step = useCallback((d: number) => onPick(files[(idx + d + files.length) % files.length].name), [files, idx, onPick])

  // wheel zoom needs a non-passive listener to stop the page from scrolling
  useEffect(() => {
    const el = stage.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = el.getBoundingClientRect()
      setView((v) => zoomAt(v, Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target instanceof Element ? e.target : null
      if (e.metaKey || e.ctrlKey || e.altKey || t?.closest('input, textarea, select, [contenteditable]')) return
      if (e.key === 'ArrowRight') step(1)
      else if (e.key === 'ArrowLeft') step(-1)
      else if (e.key === '+' || e.key === '=') zoom(1.25)
      else if (e.key === '-' || e.key === '_') zoom(0.8)
      else if (e.key === '0') fit()
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [step, zoom, fit])

  return (
    <>
      <div className="dg-bar">
        <div className="dg-tools" role="toolbar" aria-label="Image zoom">
          <button type="button" className="dc-btn dc-btn--sm" onClick={() => zoom(0.8)} aria-label="Zoom out">-</button>
          <span className="dg-zoom" aria-live="polite">{Math.round(view.scale * 100)}%</span>
          <button type="button" className="dc-btn dc-btn--sm" onClick={() => zoom(1.25)} aria-label="Zoom in">+</button>
          <button type="button" className="dc-btn dc-btn--sm" onClick={fit}>Fit</button>
          <button type="button" className="dc-btn dc-btn--sm" onClick={actual}>100%</button>
        </div>
        <div className="dg-tools">
          <a className="dc-btn dc-btn--sm" href={url(file.name)} download={baseName(file.name)}>Download .png</a>
          {src && <a className="dc-btn dc-btn--sm" href={url(src.name)} download={baseName(src.name)} title="Open it in draw.io desktop">Download .drawio</a>}
        </div>
      </div>
      <div
        ref={stage}
        className={`dg-stage${dragging ? ' dg-stage--drag' : ''}`}
        tabIndex={0}
        aria-label={`${title(file.name)}: drag to pan, wheel to zoom`}
        onPointerDown={(e) => { drag.current = { x: e.clientX, y: e.clientY }; setDragging(true); e.currentTarget.setPointerCapture(e.pointerId) }}
        onPointerMove={(e) => {
          const d = drag.current
          if (!d) return
          drag.current = { x: e.clientX, y: e.clientY }
          setView((v) => ({ ...v, x: v.x + e.clientX - d.x, y: v.y + e.clientY - d.y }))
        }}
        onPointerUp={() => { drag.current = null; setDragging(false) }}
        onPointerCancel={() => { drag.current = null; setDragging(false) }}
        onDoubleClick={fit}
      >
        <img
          className="dg-img"
          src={url(file.name)}
          alt={title(file.name)}
          draggable={false}
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${clampScale(view.scale)})` }}
          // every newly loaded image starts fitted
          onLoad={(e) => {
            const n = { w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight }
            setNatural(n)
            setView(fitView(box(), n))
          }}
        />
      </div>
      <p className="dc-faint">{title(file.name)}, {builtAgo(file)}. Arrow keys switch image, + and - zoom, 0 fits.</p>
      <div className="dg-strip" role="group" aria-label="Images">
        {files.map((f) => (
          <button key={f.name} type="button" className="dg-thumb" aria-current={f === file} onClick={() => onPick(f.name)} title={f.name}>
            <img src={url(f.name)} alt="" loading="lazy" />
            <span>{title(f.name)}</span>
          </button>
        ))}
      </div>
    </>
  )
}

export default function Module() {
  const [params, setParams] = useSearchParams()
  const name = params.get('f')
  const picked = diagramFiles.find((f) => f.name === name && f.kind !== 'drawio')
  // tab is derived from the picked file; with nothing picked it opens on the first interactive page
  const tab: 'pages' | 'images' = picked ? (picked.kind === 'png' ? 'images' : 'pages') : pages.length ? 'pages' : 'images'
  const pick = useCallback((n: string) => setParams({ f: n }, { replace: true }), [setParams])
  usePageContext({
    tab,
    title: tab === 'pages' ? 'Interactive pages' : 'Images',
    context: { file: picked?.name ?? (tab === 'pages' ? pages[0]?.name : images[0]?.name), interactive_pages: pages.length, images: images.length },
  })
  const tabs = [
    { id: 'pages' as const, label: 'Interactive pages', files: pages },
    { id: 'images' as const, label: 'Images', files: images },
  ]
  return (
    <ModulePage title="Diagrams" subtitle="The system map, the user journey and the diagram images, as last built.">
      <PendingBadge />
      <div className="dc-tabs" data-assist-id="diagrams-kind-tabs" role="tablist" aria-label="Diagram kind" style={{ marginBottom: 12 }}>
        {tabs.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className="dc-tab" disabled={t.files.length === 0} onClick={() => pick(t.files[0].name)}>
            {t.label} <span className="dc-faint">{t.files.length}</span>
          </button>
        ))}
      </div>
      {diagramFiles.length === 0 && <p className="dc-empty">No diagram files yet. Run <code>./scripts/build_views.sh</code>.</p>}
      {tab === 'pages' && pages.length > 0 && <Pages files={pages} current={(picked?.kind === 'html' ? picked : undefined) ?? pages[0]} onPick={pick} />}
      {tab === 'images' && images.length > 0 && <Viewer file={(picked?.kind === 'png' ? picked : undefined) ?? images[0]} files={images} onPick={pick} />}
    </ModulePage>
  )
}
