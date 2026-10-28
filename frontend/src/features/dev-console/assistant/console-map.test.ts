import { describe, expect, it } from 'vitest'
import { DEV_MODULES } from '../registry'
import { CONSOLE_MAP, findMapTarget, routeLabel, targetRoute } from './console-map'
import { describeMissing, describePending, describeUiAction } from './ui-action-model'

describe('console map', () => {
  const files = import.meta.glob('../**/*.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
  const mapIds = new Set<string>()
  for (const m of CONSOLE_MAP.modules) {
    m.targets.forEach((t) => mapIds.add(t.id))
    m.tabs.forEach((t) => t.targets.forEach((x) => mapIds.add(x.id)))
  }
  const source = Object.values(files).join('\n')

  it('has one Playground page with a mode choice, no tabs, and routes search targets to the custom mode', () => {
    const m = CONSOLE_MAP.modules.find((x) => x.module === 'testlab')
    expect(m?.label).toBe('Playground')
    expect(m?.tabs).toEqual([])
    expect(findMapTarget('playground-mode')).toBeDefined()
    expect(targetRoute('search-modes')).toBe('/dev/testlab?mode=custom')
    expect(targetRoute('playground-trace')).toBe('/dev/testlab?mode=profile')
    expect(routeLabel('/dev/testlab?mode=custom')).toBe('Playground')
  })
  it('lists every console module with a route', () => {
    expect(CONSOLE_MAP.modules.map((m) => m.module)).toEqual(['overview', 'ingest', 'pipeline', 'testlab', 'evaluation', 'logs', 'diagrams'])
    for (const m of CONSOLE_MAP.modules) {
      expect(m.route).toBe(`/dev/${m.module}`)
      for (const t of m.tabs) expect(t.route).toBe(`${m.route}?${t.query}`)
    }
  })
  it('has kebab-case ids, labels and descriptions', () => {
    for (const m of CONSOLE_MAP.modules) for (const t of [...m.targets, ...m.tabs.flatMap((x) => x.targets)]) {
      expect(t.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
      expect(t.label.length).toBeGreaterThan(0)
      expect(t.description?.length).toBeGreaterThan(0)
    }
    expect(findMapTarget('eval-verdict')?.label).toBe('Verdict')
  })
  it('every data-assist-id in the code is in the map (dynamic ones by prefix)', () => {
    const literal = [...source.matchAll(/(?:data-assist-id|noteAssistId)="([a-z0-9-]+)"/g)].map((m) => m[1])
    const dynamic = [...source.matchAll(/data-assist-id=\{`([a-z0-9-]*)\$\{/g)].map((m) => m[1])
    expect(literal.length).toBeGreaterThan(30)
    for (const id of literal) expect(mapIds.has(id), `${id} missing from console-map.json`).toBe(true)
    for (const prefix of dynamic) expect([...mapIds].some((id) => id.startsWith(prefix)) || prefix === 'eval-run-', `no id with prefix ${prefix}`).toBe(true)
  })
  it('every id in the map exists in the code', () => {
    const literal = new Set([...source.matchAll(/(?:data-assist-id|noteAssistId)="([a-z0-9-]+)"/g)].map((m) => m[1]))
    const dynamic = [...source.matchAll(/data-assist-id=\{`([a-z0-9-]*)\$\{/g)].map((m) => m[1])
    for (const id of mapIds) expect(literal.has(id) || dynamic.some((p) => id.startsWith(p)), `${id} is in the map but not in the code`).toBe(true)
  })
})

describe('targets in sub-views declare the route params they need', () => {
  it('faithfulness tile lives in an opened run: run=latest', () => {
    expect(targetRoute('eval-tile-faithfulness')).toBe('/dev/evaluation?tab=runs&run=latest')
    expect(targetRoute('eval-run-detail')).toBe('/dev/evaluation?tab=runs&run=latest')
  })
  it('ingest documents and failed files have their own tabs', () => {
    expect(targetRoute('ingest-failed-files')).toBe('/dev/ingest?tab=failures')
    expect(targetRoute('ingest-documents')).toBe('/dev/ingest?tab=documents')
    expect(routeLabel('/dev/ingest?tab=failures')).toBe('Data sources › Failures')
  })
  it('compare rows need the compare tab; plain targets keep their page', () => {
    expect(targetRoute('eval-metric-faithfulness')).toBe('/dev/evaluation?tab=compare')
    expect(targetRoute('kpi-chunks')).toBe('/dev/overview')
    expect(targetRoute('no-such-target')).toBeUndefined()
  })
  it('chip text makes no claim until the element is found', () => {
    const a = { action: 'highlight' as const, target: 'eval-tile-faithfulness', label: 'Faithfulness' }
    expect(describePending(a)).toBe('Looking for Faithfulness...')
    expect(describeUiAction(a)).toBe('Highlighted Faithfulness')
    expect(describeMissing(a)).toBe('Could not find Faithfulness on this page')
  })
})

describe('console map against the module registry', () => {
  it('has exactly the registered modules, in rail order', () => {
    expect(CONSOLE_MAP.modules.map((m) => m.module)).toEqual(DEV_MODULES.map((m) => m.id))
  })
  it('uses each module\'s label and route from the registry', () => {
    for (const dev of DEV_MODULES) {
      const entry = CONSOLE_MAP.modules.find((m) => m.module === dev.id)
      expect(entry?.label, `label of ${dev.id}`).toBe(dev.label)
      expect(entry?.route, `route of ${dev.id}`).toBe(`/dev/${dev.route}`)
      for (const tab of entry?.tabs ?? []) expect(tab.route.startsWith(`/dev/${dev.route}?`), `tab route ${tab.route}`).toBe(true)
    }
  })
})
