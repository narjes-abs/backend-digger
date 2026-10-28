import './diagrams.css'
import { usePageContext } from '../../assistant/page-context'
import { useCallback } from 'react'
import { useSearchParams } from 'react-router-dom'
import diagramFiles, { type DiagramFile } from 'virtual:diagram-files'
import pendingMd from '../../../../../../docs/diagrams/model/PENDING.md?raw'
import { formatAgo, formatDateTime } from '../../../../api/dev-logic'
import { ModulePage } from '../../components'
import { countPending } from './pending'

// Files are served by the diagram-files plugin (vite.config.ts) under <base>diagram-files/.
const url = (name: string) => `${import.meta.env.BASE_URL}diagram-files/${name.split('/').map(encodeURIComponent).join('/')}`
const pages = diagramFiles.filter((f) => f.kind === 'html')
const baseName = (n: string) => n.split('/').pop() ?? n
const title = (n: string) => baseName(n).replace(/\.[^.]+$/, '').replace(/[-_]/g, ' ')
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

export default function Module() {
  const [params, setParams] = useSearchParams()
  const picked = pages.find((f) => f.name === params.get('f'))
  const pick = useCallback((n: string) => setParams({ f: n }, { replace: true }), [setParams])
  usePageContext({
    tab: 'pages',
    title: 'Interactive pages',
    context: { file: picked?.name ?? pages[0]?.name, interactive_pages: pages.length },
  })
  return (
    <ModulePage title="Diagrams" subtitle="How it works, the system map and the user journey, as last built.">
      <PendingBadge />
      {pages.length === 0 ? (
        <p className="dc-empty">No diagram pages yet. Run <code>./scripts/build_views.sh</code>.</p>
      ) : (
        <Pages files={pages} current={picked ?? pages[0]} onPick={pick} />
      )}
    </ModulePage>
  )
}
