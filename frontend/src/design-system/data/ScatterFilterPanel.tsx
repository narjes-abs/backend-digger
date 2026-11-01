import { useMemo } from 'react'
import { Switch } from '../forms/Switch'
import { SwatchList } from './SwatchList'
import type { ScatterGroup, ScatterPoint, ScatterStatus, ScatterType } from './ScatterMap'
import { countBy, toggleFacet, toggleSwitch } from './scatter-logic'
import type { Facet, ScatterFilter } from './scatter-logic'

export interface ScatterFilterPanelProps {
  points: ScatterPoint[]
  groups: ScatterGroup[]
  types: ScatterType[]
  statuses: ScatterStatus[]
  filter: ScatterFilter
  onChange: (next: ScatterFilter) => void
  /** colour of a group's dot; must be the same one the map uses */
  groupColour: (g: ScatterGroup, index: number) => string
}

const on = (f: Facet, ids: string[]): ReadonlySet<string> => f ?? new Set(ids)

/** Left filter panel of the ScatterMap: Type chips, Category chips (colour = the map's group colour), Status chips with a "hide healthy" switch.
 *  Chip labels read "name (count)"; counts are over all points. The selected category set is the same `filter.groups` the map legend uses. */
export function ScatterFilterPanel({ points, groups, types, statuses, filter, onChange, groupColour }: ScatterFilterPanelProps) {
  const counts = useMemo(() => ({ type: countBy(points, 'type'), group: countBy(points, 'group'), status: countBy(points, 'status') }), [points])
  const typeIds = types.map((t) => t.id), groupIds = groups.map((g) => g.id), statusIds = statuses.map((s) => s.id)
  return (
    <aside className="ds-scatter-filters" aria-label="Map filters">
      <section className="ds-scatter-filters__sec">
        <h4 className="ds-scatter-filters__head">Type</h4>
        <SwatchList inline label="Type" selected={on(filter.types, typeIds)} onToggle={(id) => onChange({ ...filter, types: toggleFacet(filter.types, id, typeIds) })}
          items={types.map((t) => ({ id: t.id, label: `${t.label} (${counts.type.get(t.id) ?? 0})`, tone: 'muted', swatch: 'none' }))} />
      </section>
      <section className="ds-scatter-filters__sec">
        <h4 className="ds-scatter-filters__head">Category</h4>
        <SwatchList inline label="Category" selected={on(filter.groups, groupIds)} onToggle={(id) => onChange({ ...filter, groups: toggleFacet(filter.groups, id, groupIds) })}
          items={groups.map((g, i) => ({ id: g.id, label: `${g.label} (${counts.group.get(g.id) ?? 0})`, tone: g.tone, color: groupColour(g, i) }))} />
      </section>
      <section className="ds-scatter-filters__sec">
        <div className="ds-scatter-filters__row">
          <h4 className="ds-scatter-filters__head">Status</h4>
          <Switch label="hide healthy" checked={filter.hideHealthy} onChange={(hideHealthy) => onChange({ ...filter, hideHealthy })} />
        </div>
        <SwatchList inline label="Status" selected={on(filter.statuses, statusIds)} onToggle={(id) => onChange({ ...filter, statuses: toggleSwitch(filter.statuses, id, statusIds) })}
          items={statuses.map((s) => ({ id: s.id, label: `${s.label} (${s.count ?? counts.status.get(s.id) ?? 0})`, tone: 'muted', color: s.colour, swatch: s.hollow ? 'ring' : 'dot' }))} />
      </section>
    </aside>
  )
}
