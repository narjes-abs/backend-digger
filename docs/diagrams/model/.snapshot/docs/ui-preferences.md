# UI preferences checklist

Apply to any page. Rules come from owner decisions on the Pipeline config, Ingest, Compare, list and scrollbar work. "(inferred)" = not stated by the owner, derived from the code or notes.

## 1. Process
- [ ] Show 2-3 labelled options (A/B/C) running in the real app before building; the owner will not choose from words alone.
- [ ] Present options as a table: one row per page or part, one column per candidate, each cell only a link letter.
- [ ] Label parts (a, b, c) so feedback can be "drop d"; delete all demo scaffolding after the pick.
- [ ] Before building, show tools, time, cost and files; wait for a yes.
- [ ] One page at a time, most form-heavy first.
- [ ] Give a link to open the result; each branch runs on its own ports.
- [ ] Check wide (about 1500 px) and the narrow pane width before calling a page done.
- [ ] Keep replies short and action-first.

## 2. Grid layout (puzzle grid)
- [ ] Tiles of different sizes that fit together with no empty gaps; they need not be equal.
- [ ] One tile per concern, each with a short title.
- [ ] 12-column grid placed by a container query.
- [ ] The element with `container-type` is a parent of the grid, never the grid itself.
- [ ] Wide layout from about 880 px; below that, stack tiles in reading order.
- [ ] Long step lists may use three balanced CSS columns from about 1100 px; keep step order, no gaps.
- [ ] Tile padding about 12px 14px; tiles can shrink (`min-width: 0`).
- [ ] Minimum column width via `minmax(min(Npx, 100%), 1fr)`; about 280 px for cards, 150-220 px for field groups (inferred from CSS).
- [ ] Drop a summary tile when it only repeats data shown elsewhere.
- [ ] Wide content (Summary, Sources, Documents) takes the full width; related tiles sit side by side (Add data beside Run progress).
- [ ] No colour literals; use design tokens.

## 3. Fields and controls
- [ ] Number fields instead of sliders or progress lines; show the min-max range as faint text beside the field.
- [ ] Compact rows: two small fields per row; small switches in a wrapped row.
- [ ] Help is one sentence plus an "i" icon holding the full text.
- [ ] Show only the first 3 settings per tile; the rest sit in a collapsed "Advanced (n)".
- [ ] Advanced opens by itself when it holds an error or an unsaved change.
- [ ] Hide settings locked by the current slice.
- [ ] Exactly one of a few options is one radio row, not a multi-select plus a default select; picking it sets the dependent settings.
- [ ] One of many options is a select.
- [ ] The description under a control follows the selected option only.
- [ ] Rejected: dropdown checklists for switch groups.

## 4. Charts and hover cards
- [ ] One line per run across the compared settings; any number of runs (generated colours, `seriesStyle`).
- [ ] Mark the best point with a ring in the run's own colour; the winner's line is thick with a glow.
- [ ] Draw a minimum-acceptable line (yellow, dashed); metrics without a target use 60%.
- [ ] The value axis is zoomed to the data (nearest 10%), never user-zoomable.
- [ ] Sum chart: no hover card. Model or per-phase charts that need it use `HoverCard` (one, transparent, value and colour per series).
- [ ] A right section holds the legend: win type (Top scorer / Balanced), why the winner won, `ChartLegend` (checkbox to hide a line, colour cube, run name, judge subtitle `J: sgl · gpt-5-mini`, score), sorted winner first. Its height equals the chart; the list scrolls.
- [ ] The side panel is the design system's `LegendPanel` (+ `LegendKeys`, `useSeriesVisibility`); a metric box is `MetricChart` (1 metric table, 2 lines, 3+ radar, same thresholds everywhere via `metricChartKind`); the result tile is `WinnerTile`. No page-local copies.
- [ ] Winner rule: a run must pass every metric's minimum; Top scorer = most metric wins, Balanced = best weakest node. No run passes: draw the chart, no winner.
- [ ] Charts are scoped: All (best config), or one phase (Retrieval, Generation, Answer check). Phases and metrics come from the data, so new metrics appear on their own.
- [ ] One-line "Best: <run> · <score>"; the title and a one-line subtitle say what is compared.
- [ ] Saved runs listed newest first; run names are `<model> · <answerer>`; models shown short (`gpt-5-mini`, `jev/gpt-5-mini`).

## 5. Colours and legends
- [ ] Use theme tokens only; check light and dark (inferred).
- [ ] Attention notes are a `Callout` with a coloured left bar, no bullet, at the bottom of the summary tile.
- [ ] Itemised lists use one style: dot, bold title, muted text.
- [ ] Legend entries double as the hide/show control (`ChartLegend`).
- [ ] Best option outlined by the deciding metric.

## 6. Lists and scrollbar
- [ ] Long lists use the shared scroll list: fixed-height box, sticky header, "Show N more".
- [ ] One shared scrollbar style in `index.css`: thin, transparent track, subtle thumb that brightens on hover.

## 7. Delete controls
- [ ] Evaluation lists: red text "Delete" (`DeleteLink`) that asks "are you sure" in the shared confirm dialog. Elsewhere: the minimal trash icon (`DeleteConfirm`), first click arms it, second Confirm deletes.
- [ ] Show an error line if the delete fails.
- [ ] Row actions in any list: pass `actions` to `ScrollList` (coloured text: `ActionLink` accent / warn, `DeleteLink` or `tone="bad"` for delete). Paging (`page`) and fixed widths (`tableWidth`, column `width`) are optional per use.

## 8. Analytics and comparison
- [ ] Every view with results lets the owner compare (modes, profiles, runs, models).
- [ ] Order: summary row, best-by-metric highlight, charts, folded details with "Show details".

## 9. Wording
- [ ] Short tile titles; one-sentence help; the full text behind an "i".
- [ ] Say what is compared in chart titles; calls are listed as what, how many per question, who does it.
- [ ] Plain words, no jargon in labels (inferred).

## 10. Where each rule lives (design system)
Components: `frontend/src/design-system/` (catalogue: its README.md and the live page `/dev/design-system`). Statuses: exists / new / duplicated / missing.

| Rule | Use this | Status |
|---|---|---|
| Puzzle grid, tile, 12 cols, 880 / 1100 px | `TileGrid`, `Tile`, `tileAt()` | new; Evaluation `eval-bento` still a copy |
| Number field + faint range | `NumberField showRange` | extracted |
| Compact rows, small switches | `CompactRow` (`.sf`) | extracted |
| "i" icon + one-sentence help | `InfoIcon`, `.sf__hint` | extracted |
| Advanced (n), opens on error/change | `AdvancedFold forceOpen` | extracted |
| One-of-few radio row | `.dc-seg` | exists |
| Long list | `ScrollList`, `useShown` | moved |
| Scrollbar | global rules in `src/index.css` | exists |
| Line chart, best ring, hover card | `LineChart`, `ChartTip` | moved |
| Legend = toggle | `ChartLegend` | exists; plain colour key = `Legend` |
| Delete: trash, arm, Confirm, error | `DeleteConfirm` | new; Evaluation still `RunDeleteControl` |
| Callout, coloured left bar | `Callout` | new; `eval-attn` still a copy |
| Item list: dot, bold title, muted | none | missing |
| Metric tile | `MetricTile`, `MetricRow` | new; Evaluation `.eval-tile` still a copy |
| Fold (collapsed details) | `Fold` | new |

Tokens: `design-system/tokens.css` is the only place for colours, plus scales `--space-*`, `--fs-*`, `--tile-pad`. Breakpoints: 880 px wide grid, 1100 px three columns, check at 1500 px and the narrow pane.

Adding a component: check the table, build it in `design-system/` with tokens only, export it from `index.ts`, add a catalogue row and block, append one line to `docs/diagrams/model/PENDING.md`, then use it.

Open questions for the owner (the "(inferred)" items): do legend entries double as hide/show toggles everywhere? Is "plain words, no jargon" a hard rule? Must a hover card always stay inside the chart?
