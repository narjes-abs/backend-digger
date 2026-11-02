# Design system

One import path: `import { Tile, TileGrid, Callout } from '<relative>/design-system'`.
Live catalogue: run the app, open `/dev/design-system`. Owner rules: `docs/ui-preferences.md`.

**Rule:** reuse from here. Need something new? Add it here first (component + row below + catalogue block), then use it.
No page-local copies of tiles, grids, fields, folds, legends, callouts or delete buttons. Colours only from tokens.

## Catalogue
| Component | Folder | Use for | Status |
|---|---|---|---|
| `TileGrid`, `Tile`, `tileAt(start, span, rows?)` | `layout/` | Puzzle grid: stacked < 880 px, 12 columns from 880 px, 3 balanced columns from 1100 px (`balanced`). `mode="spans"` + `tileAt(start, span)` for fixed placement | new (Pipeline, Ingest use it) |
| `AuthCard`, `authAppearance` | `layout/` | Centres Clerk's `<SignIn/>` / `<SignUp/>` (or a short notice such as a `Callout`) on the app background; `authAppearance` maps Clerk's colours to tokens | new (/sign-in, /sign-up, no-access notice) |
| `AccessPending` | `layout/` | Friendly "your request is in" card for an account the owner has not approved: icon, short message, three steps (requested / waiting for the owner / start), optional email, an `onCheck` ("Check again") button and an optional `onBack` ("Back to sign in") button. Goes inside `AuthCard` | new (waiting page) |
| `Hero` | `layout/` | Page opener: small `tag`, `title` (h1), paragraph (`children`), `actions` slot, optional `visual` slot (beside from 760 px of its own width, stacked below) | new (intro page) |
| `FeatureCard` | `layout/` | One short feature: `title`, text, optional `tone` 1..6 (`--chart-N`, none = accent) for the top bar and icon, optional `icon` slot | new (intro page) |
| `NumberField`, `CompactRow`, `AdvancedFold`, `InfoIcon` | `forms/` | Compact number fields with faint range, two-per-row layout, "Advanced (n)" fold, "i" help | extracted from `SchemaForm` |
| `Segmented` | `forms/` | Pill choice of one option out of a few (range, mode): `label`, `options`, `value`, `onChange`; always exactly one pressed. Same `dc-seg` look as the Pipeline retrieval mode | new (Playground mode) |
| `ds-dim` | root (`primitives.css`) | Class for a switched-off section: faded, not clickable. Always set `inert` on the same element so keyboard and screen readers skip it too | new (Playground mode) |
| `SchemaForm` | `forms/` | Settings form built from a schema | existing |
| `MetricTile`, `MetricRow` | `data/` | One summary number (label, value, hint, status tone, `children` under the value, `footer` under the hint) in an auto-fitting row | new (Data sources, Overview, Logs) |
| `SlideText` | `data/` | One line with ellipsis that slides sideways to show the full text while its `.ds-slide-host` row is hovered or focused (used by the chart legend) | new (Evaluation Compare) |
| `Fold` | `data/` | Collapsed details: muted title, `strong` inside a card, `boxed` for a stand-alone raised box (passes `data-*` and `onToggle`) | new (Overview, Data sources) |
| `SwatchList` | `data/` | Selectable rows (swatch, name, one tag, one number) whose swatches are the colour key of a chart; multi-select, hover callback, `inline` chips; item `color` overrides the tone, `swatch` = dot / ring / none; an item may carry `action` `{ label, onClick, disabled? }`, a small trash button beside the chip that never toggles it (`disabled` = the reason, shown as its title, switches it off) | new (Sources map) |
| `ScatterMap`, `ScatterFilterPanel`, `NO_FILTER`, `toggleFacet` | `data/` | Canvas scatter for thousands of points (`points` with `group`, optional `type` and `status`; `groups` with `colour`, `statuses`, `options`): zoom (wheel, + / - / Reset, double click, zoom box), pan, hover tip, selection (`selectedId` / `onSelect`), colour-by-group legend, group names at cluster centres, dots that scale with zoom; not-healthy statuses are drawn in their own colour (`hollow` = ring); a status may carry `count` to show a number in its chip other than its dots; optional `onRemoveGroup(groupId, label)` puts a remove button on each legend chip (none without the prop; `removeGroupDisabled` = reason text switches them all off). One `ScatterFilter` (groups, types, statuses, hide healthy) is the single source of truth: pass `filter` + `onFilterChange` to share it with `ScatterFilterPanel` (Type, Category, Status chips as `SwatchList` "name (count)" + hide-healthy `Switch`). Optional `freshIds` rings newly added chunks with a slow pulse (1.4 s, accent ring, still ring with reduced motion; no animation work when empty), optional `focus` `{ id, seq }` centres and zooms on a chunk. Pure maths in `scatter-logic.ts` (`freshPulse`, `centeredView`) | used by Data sources (the chunk map in `MapDiagram`, real chunks, fresh-dot animation) and the synthetic demo `/dev/map-demo` |
| `Switch` | `forms/` | Small labelled on/off switch (checkbox with `role="switch"`): `label`, `checked`, `onChange(checked)` | new (map filter panel "hide healthy") |
| `Checkbox` | `forms/` | Labelled checkbox for row selection and select-all: `label` (accessible name, `hideLabel` for table rows), `checked`, `indeterminate`, `onChange(checked)` | new (Data sources duplicate list) |
| `DetailPanel` | `data/` | Card for one selected item: `title`, small `kind` line, optional `onClose` button, body `children` (bars, text), `footer` slot for chips | new (Sources map) |
| `NodeChip` | `data/` | Small pill button: colour dot (`tone` 1..6 / ok / warn / bad / muted), `label`, optional `tag` text, `warn` border, optional `onClick` (inert without) | new (Sources map) |
| `StatusTag` | `data/` | One word of status as a tag (ok / warn / bad / neutral) | new (Sources map) |
| `RunLabel`, `runTitle` | `data/` | Which run a log line or log-derived row belongs to, as a pill `dev \| Ingest` / `usr \| Search` (who started it, what it was; old lines are named after their area; id when unnamed; dash when none). Optional `onClick` makes it a button. Takes the backend's `run_id`, `run_name`, `source` | new (Logs entries, raw log, top messages, errors by code, Failed files) |
| `Callout` | `data/` | Attention note with a coloured left bar (warn/ok/bad/info, `compact`) | new (Pipeline) |
| `ScrollList`, `useShown` | `data/` | The one list component. Data mode: `rows` + `columns` (+ optional `page` = records before "Show N more", `actions` = coloured-text actions column, `tableWidth` / column `width` = static layout). Own-markup mode: wrap a table and pass `moreCount` / `onMore` from `useShown`. Fixed-height box, sticky header; the "Show N more" button sits at the end of the scroll, not sticky | moved, extended |
| `Delta`, `CheckChip` | `data/` | Change arrow, check status chip | moved |
| `DeleteConfirm` | `actions/` | Trash icon, arm, Confirm, error line (controlled) | new (Evaluation still uses `RunDeleteControl`) |
| `ActionLink`, `RowActions`, `actionLinkClass` | `actions/` | Coloured text row actions (`actionLinkClass()` styles a real `<a>` / router `Link` the same) (tone accent / bad / ok / warn, no border), the cell that wraps them; also with `DeleteLink` for deletes. Used through `ScrollList actions` or on their own | new (Ingest rows) |
| `DeleteLink` | `actions/` | Red text "Delete" that asks in `ConfirmDialog` (owns its dialog state) | new (Evaluation Compare) |
| `ConfirmDialog` | `actions/` | Modal confirm (`danger` red button, `confirmDisabled` while something loads, `hideConfirm` for progress or result steps) | moved |
| `TypeToConfirmDialog` | `actions/` | `ConfirmDialog` that stays locked until the user types `expected` exactly (Enter confirms only on a match; the input clears when it closes). `requireTyping={false}` hides the gate for the later phases of one flow | new (Remove a source) |
| `ProgressBar` | `data/` | Bar with `label`, `value` of `max`, optional `detail` line; `role="progressbar"` with aria-valuenow/min/max; indeterminate (no valuenow) when `max` is 0 | new (Remove a source) |
| `LineChart`, `BarChart`, `StackedBar`, `Ring`, `Sparkline`, `StageStrip`, `ChartTip`, `Legend` | `charts/` | Charts and hover card; `StageStrip` wraps long stage labels onto two lines (full label in the hover card); `Legend` takes a colour tone, count, or a `faint` / `ring` swatch | moved |
| `ChartLegend` | `charts/` | Legend that is also the show/hide control: checkbox + colour + name per row, "n of N shown", All / None, scrolls in its own box (any number of series) | new (Evaluation) |
| `Radar`, `zoomRange`, `MIN_RADAR_AXES` | `charts/` | Radar: axis per metric (needs 3; fewer metrics use `MultiLineChart` or a table), polygon per series, winner glow, dashed yellow minimum, best ring, zoomed rings | new (Evaluation Compare: Winner per phase) |
| `MultiLineChart` (+ `columnAt`, `stepColumn`, `cardLeft`) | `charts/` | Line per series over groups (metrics), zoomed axis, yellow dashed minimum, winner glow, best ring, fading, optional hover card with arrow-key navigation | new (Compare lines, Evaluation "Overall and metrics by run", via `RunLines`) |
| `TrendChart` | `charts/` | One metric over runs with a target line and the best point ringed | moved (Evaluation Runs trends) |
| `PairedBars` | `charts/` | Run A next to run B per metric | moved (Evaluation run-vs-run compare) |
| `MetricChart`, `MetricChartGrid`, `ValuesTable`, `metricChartKind` | `charts/` | One box per set of metrics, chosen by their count with the same thresholds everywhere: 1 metric a compact table, 2 a line chart, 3+ a radar (`Δ` spread per axis, colour chips with trophy and total). Plain props (`axes`, `series`, `winner`, `format`), no knowledge of runs. `ValuesTable` alone for a table (best per column bold, lower-is-better raw). Grid puts every box inline, a table box too | new (Evaluation Compare: Winner per phase) |
| `ChartBoard`, `LegendPanel`, `LegendKeys`, `useSeriesVisibility` | `charts/` | A chart next to its panel (stacks when narrow). Panel: optional mode switch (e.g. Top scorer / Balanced), one summary line, show/hide `ChartLegend`, key rows (minimum line toggle, best ring, winner glow). The hook holds hidden / hot ids and All / None | new (Evaluation Compare) |
| `WinnerTile` | `data/` | Result tile: large title (green, `tone="warn"` yellow) with optional trophy, muted detail, one bold status line; place with `tileAt` | new (Evaluation Compare) |
| `HoverCard` | `charts/` | One transparent hover card per chart column: colour cube + value per series, optional tag, note, footer | new (Evaluation) |
| `seriesColor()`, `seriesStyle()` | `charts/chart-utils` | Generated colour for the i-th series, any count (golden-angle hue, theme saturation/lightness); classes `chart-series`, `chart__swatch--series` | new (Evaluation) |
| `dc-mono`, `dc-code` | root (`primitives.css`) | Code text: inline mono (`dc-mono--chip` boxed) and a block `<pre>` (set max-height per use) | new |
| `primitives.css` (`dc-card`, `dc-btn`, `dc-tag`, `dc-seg`, `dc-table`, `dc-field`, `dc-input`, `dc-kpi`, `dc-dialog`) | root | Base classes | moved out of `dev-console.css` unchanged |

## Tokens (`tokens.css`)
Surface `--ground --surface --surface-glass --surface-raised --scrim`; edge `--edge --edge-strong --line --glass-edge`; text `--text --text-muted --text-faint`;
accent `--accent --accent-strong --on-accent`; status `--ok --warn --bad` and text variants `--ok-text --warn-text --bad-text`; chunk status (map dots) `--status-failed --status-flagged --status-duplicate`; charts `--chart-1..6`;
shape `--radius-panel --radius-card`; scales (new) `--space-1..6`, `--fs-xs..xl`, `--tile-pad`.

## Known gaps (not done yet)
- Evaluation: the rules (shared pool, phases, overall, winner) stay in `modules/evaluation/compare-rules.ts`; the n-to-chart switch is `metricChartKind` here, which `chartFor` calls. `PhaseRadars`, `RunLines`, `RunSide` and `ValuesTable` (`modules/evaluation/`) are thin adapters from a comparison result to `MetricChart`, `MultiLineChart`, `LegendPanel`; no chart drawing code is left outside the design system.
- Pipeline "Suggested" (`StepWinner`) is one line of text, no chart or tile, so it uses none of these.
- Evaluation Runs tab is still on page-local styles (`modules/evaluation/RunsTab.tsx`): `eval-bento` (line 161) -> `TileGrid`, `eval-attn` (line 300) -> `Callout`, `eval-tiles` / `eval-tile` (lines 343-359) -> `MetricRow` / `MetricTile`; also `eval-legend` and `eval-fieldset-tile` in `evaluation.css`. Left for the owner of the Evaluation tab (behaviour-adjacent). The Compare tab uses the shared pieces.
- `ItemList` (dot, bold title, muted text): not extracted yet.
- Colour literals outside tokens: none (guarded by `rules.test.ts`). Theme-independent brand colours live in the helper block of `tokens.css`.
- Not switched, with reasons: Logs and Failed files (grouped or virtual rows, own-markup `ScrollList`), the Ingest failed-files links (real links, not actions).
- The old re-export paths `src/components/{charts,forms}/` and `dev-console/components/` (design-system re-exports, `delta-logic`) are deleted; import from `design-system`.
