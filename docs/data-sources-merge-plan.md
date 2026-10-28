# Plan: merge Vector map into Data sources

Status: built (uncommitted until the owner's yes). The "Added over time" lens named below was dropped; the shipped lenses are Document and Health, and the time range is a page-header control. The text below is kept as the audit history.

## A. Purpose audit

| Card | Purpose | Who uses it | Verdict |
|---|---|---|---|
| **Data sources** | | | |
| Summary (verdict + 5 KPIs) | Is the knowledge base healthy: documents, chunks, sources, stale, failing | Developer, first look | Keep. Becomes the one KPI row for the whole page (absorbs the Vector KPIs, see below) |
| Sources: "Per source (n)" table | Per source: documents, chunks, last indexed, status, Re-index | Developer | Keep (it is the Source lens table) |
| Sources: age BarChart "Days since last indexed" | Which source is stale | Developer | Merge into the Health lens (same fact as the stale share) and drop the separate chart |
| Add data | Upload files | Developer | Keep |
| Run progress (orb / panel) | Live view of the current run | Developer | Keep |
| Documents | File list with status, Re-index, Remove | Developer | Keep. This is where "Remove duplicate" lands (reuses existing Remove) |
| Failed and flagged files | Why files failed | Developer | Keep, untouched (own tab section) |
| Feeds (one per run) | History per run, files per feed | Developer | Keep. Gives the feed order for the "Added over time" lens |
| **Vector map** | | | |
| KPI Chunks | Number of chunks | Developer | Drop (same as Summary "Chunks") |
| KPI Sources | Number of sources | Developer | Drop (same as Summary "Sources") |
| KPI Near-duplicates | Pairs with cosine ≥ 0.97 | Developer | Keep, move into Summary as one tile (new fact) |
| KPI Stale share | % indexed over 7 days ago | Developer | Drop (Summary already shows stale count; the Health lens shows the share) |
| Callout "axes explain n %" | Warns that distances are rough | Developer | Merge into one caption line under the diagram |
| QueryBox "Place a question" | Puts a question on the map with top-k scores | Developer testing retrieval | Drop here. Test lab > Search compare already tests questions and links to a chunk; keep only the `?focus=<chunk>` link |
| Colour by (source / team / type / status) | Re-colours dots | Developer | Drop. Replaced by the lens control (Source, Added over time, Health). Team, type, status stay in the detail panel |
| Map (VectorCanvas) + Legend | Where chunks sit, similar = near | Developer | Keep, becomes the diagram |
| Chunk detail panel | Chunk text, badges, near-identical partners | Developer | Keep, restyled as the lens detail panel with neighbour chips |
| Chunk list (fold) | Scroll all chunks | Developer | Drop. The map plus the Documents list cover it; 1 600+ rows add little |

Result: 8 Vector cards become 1 diagram card (map, lens control, legend, caption, detail panel) and 1 KPI tile (near-duplicates).

## B. Data check

| Need | Found? | Where | Missing |
|---|---|---|---|
| Per-point time added | Yes | `VectorPoint.indexed_at` (`dev-real.ts`, `backend/core/retrieval/projection.py` META_FIELDS) | None |
| Per-point feed id | No | Chunk metadata has `run_id` and `doc_id` (`pipeline.py`) but `META_FIELDS` leaves them out | Optional one-line backend change: add `run_id`, `doc_id` to META_FIELDS. Not required: the front end can join `point.source` to Documents (name) and Feeds (files per run, `started_at`) |
| Near-duplicate pairs + score | Yes | `VectorMap.duplicates: {a, b, cosine}`, threshold `DUP_THRESHOLD = 0.97` | None |
| Stale share | Yes | Computed in `vectors-logic.ts` from `indexed_at` and a 7-day limit | None (same limit as `STALE_DAYS` in LiveIngest) |
| Delete | Document level only | `DELETE /ingest/documents/{doc_id}` removes all chunks of a document from the vector and keyword stores | No chunk-level delete exists |
| `console-map.json` | Targets `vectors-*` | `frontend/src/features/dev-console/assistant/console-map.json` | Update in phase 2 |

No backend change is required for the first build. The optional `run_id` makes the feed lens exact instead of derived.

## C. Actions

- Suggestions text per lens (no action): "n near-duplicate pairs, mostly between A and B", "x sources not indexed for over 7 days: re-index".
- ‼️ One action: **Remove duplicate**. It deletes a whole document from the vector store and the keyword index (irreversible; the original file is kept). Reuse the existing Remove flow and `ConfirmDialog` (danger), no new endpoint.
  - Offered only when most chunks of one document duplicate another document (proposed rule: at least 80 %), so no partial chunk deletion. Otherwise text only.
  - The confirm names the document, its chunk count, and the document it duplicates.
- ‼️ **Merge** needs re-embedding (paid calls) and a new backend flow. Stays out unless asked.
- ⚠️ A chunk-level delete would need a new endpoint and drifts the document records from the store. Not proposed.

## D. Design variants (recommendation first)

Shared: lens control with 3 lenses (Source, Added over time, Health), legend, one caption line per lens, click a node to focus and dim the rest, detail panel with neighbour chips (duplicate partners with cosine). Built on the existing 2D `VectorCanvas`.

1. **A. Map with growing nodes (recommended).** Same 2D map. "Added over time" adds a small time slider (play / scrub): nodes appear in feed order, newest feed ringed. Health colours ok / near-duplicate / stale. Compact grid: Summary tile row (6 tiles via `MetricRow`), then diagram tile (about 8 of 12 columns) beside the detail panel tile (4 columns), below it Sources, Add data + Run progress side by side, Documents, Failed, Feeds. Cheapest, no new dependency.
2. **B. Map plus timeline strip.** Same map; under it a strip of one bar per feed (chunks added, duplicates found in it). Click a bar to show only that feed's nodes. More informative about feeds, more new UI.
3. **C. three.js 3D, Mind graph style (option, with cost).** Glowing sized nodes, orbit camera. New dependency (about 600 KB), WebGL in light and dark, hand-built labels and picking, a rewrite of `VectorCanvas`. Roughly 3 times the effort of A and no extra data. Only if the owner asks.

Design-system fit:
- `Segmented`: not a component. Only the `dc-seg` CSS class exists in `primitives.css`, used inline in Overview. Add a small `Segmented` component for the lens control (catalogue row: `Segmented` | `data/` | one-of-few choice with a label, `aria-pressed` buttons | new).
- New: `DetailPanel` (`data/`; title, kind line, bars, chips, close) and `NodeChip` (`data/`; colour dot + name, optional warn border). Catalogue rows and blocks on `/dev/design-system`.
- Reused: `TileGrid` / `tileAt`, `MetricTile`, `MetricRow`, `Fold`, `ScrollList`, `Legend`, `Callout`, `ConfirmDialog`, `ActionLink`, `StatusTag`. Colours only from tokens (`--chart-1..6`, `--ok`, `--warn`, `--bad`, `--text-faint`); glow by token colour with opacity, checked in light and dark.

## E. Phase 2 plan

Tools: Sonnet subagents (pstack `/swarm`) for 3 independent pieces, browser preview for the check. No paid calls.

Files:
- Move `modules/vectors/VectorCanvas.tsx` and `vectors-logic.ts` (+ test) into `modules/ingest/map/`; `sources-map/SourcesMapPage.tsx` imports them, so update its imports. Delete the rest of `modules/vectors/`.
- `modules/ingest/index.tsx` / `LiveIngest.tsx`: `?tab=` sub-tabs (Overview, Map, Documents, Failures) like Overview, plus the new diagram tile and suggestions text; the mock page keeps no map.
- `legacy-routes.ts` + `DevConsole.tsx`: redirect `/dev/vectors` (with `?focus=`) to `/dev/ingest?tab=map`. Real route today is `/dev/ingest`, so the redirect target follows that, not `/dev/data-sources`.
- Other references: `registry.ts` (remove the module), `icons.tsx`, `dev-types.ts` (`ModuleId`), `console-map.json` (new targets), `assistant-logic.ts` + its test (module list), `pipeline/profile-logic.ts` href, `testlab/SearchCompare.tsx` link, link labels (no "Open Data sources" while on it), `docs/design-dev-console.md` §4.9, one line in `docs/diagrams/model/PENDING.md`.
- Design system: `Segmented`, `DetailPanel`, `NodeChip`, README rows, catalogue blocks.
- Check whether the backend sends `vectors` as a link module id and keep a mapping if so.

Steps: 1 design-system pieces, 2 move and redirect plumbing, 3 diagram lenses and suggestions, 4 "Remove duplicate" behind the confirm, 5 references and docs, 6 checks: `npx tsc -b`, `npx vitest run`, dead-code check, `/dev/ingest` in the browser in light and dark, wide and narrow.

Estimate: 50 to 70 minutes wall-clock, 3 subagents in parallel then one integration pass, about 500 000 to 800 000 tokens in total. Variant C would add about 90 minutes and a dependency.
