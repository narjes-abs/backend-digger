import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC = fileURLToPath(new URL('..', import.meta.url))
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p] })
const files = walk(SRC).map((f) => ({ path: relative(SRC, f), text: readFileSync(f, 'utf8') }))
const sources = files.filter((f) => /\.(css|tsx?)$/.test(f.path) && !/\.test\./.test(f.path))

// Evaluation is migrated by its own thread; remove these entries when it is done.
const EVALUATION = /(^|\/)evaluation\//
const offenders = (pick: (f: { path: string; text: string }) => boolean, re: RegExp) =>
  sources.filter(pick).filter((f) => re.test(f.text)).map((f) => f.path)

describe('design system rules', () => {
  it('colour literals live only in tokens.css', () => {
    const hits = offenders((f) => f.path !== 'design-system/tokens.css' && f.path !== 'design-system/charts/chart-utils.ts' && !EVALUATION.test(f.path), /(?<![&\w])#[0-9a-fA-F]{3,8}\b(?!;\w)|\brgba?\(|\bhsla?\(/)
    expect(hits).toEqual([])
  })

  it('collapsed details use Fold, except the Feeds card and the assistant chat trace', () => {
    const allowed = /^design-system\/(data\/Fold|forms\/fields)\.tsx$|ingest\/FeedsCard\.tsx$|assistant\/AssistantPanel\.tsx$/
    const hits = offenders((f) => f.path.endsWith('.tsx') && !allowed.test(f.path) && !EVALUATION.test(f.path), /<details\b/)
    expect(hits).toEqual([])
  })

  it('metric tiles use MetricTile, never hand-written dc-kpi markup', () => {
    const hits = offenders((f) => f.path.endsWith('.tsx') && !f.path.startsWith('design-system/') && !EVALUATION.test(f.path), /className="dc-kpi\b/)
    expect(hits).toEqual([])
  })

  it('no code imports the old chart and form paths outside Evaluation', () => {
    const hits = offenders((f) => !f.path.startsWith('design-system/') && !f.path.startsWith('components/') && !EVALUATION.test(f.path), /from '[^']*components\/(charts|forms)/)
    expect(hits).toEqual([])
  })

  it('row actions are not hand-written dc-btn buttons inside table cells', () => {
    const hits = offenders((f) => f.path.endsWith('.tsx') && !f.path.startsWith('design-system/') && !EVALUATION.test(f.path), /<RowActions>[\s\S]{0,200}className="dc-btn/)
    expect(hits).toEqual([])
  })
})
