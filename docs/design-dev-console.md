# Developer console: design spec for the demo

Status: demo built on mocks (2026-10-20). The **developer** side of Backend Digger: everything needed to make the product run,
configure its steps, test it and see reports on the whole ecosystem. The user chat page is separate
(`design-chat-page.md`). Marks: **[owner]** decided by the owner; **[call]** Claude's call; **[later]** not in demo.

## 1. Why

The developer feeds and tunes the knowledge base. Today that would mean reading logs and editing code. The console
makes it **modular, easy for the common case, flexible when needed**, and turns logs into **charts and a short
briefing**, with **direct access to the raw log file** behind every number. **[owner]**

Anti-goals: a log dump; settings scattered over screens; a number you cannot trace to its source.

**Analytics principle [owner, 2026-10-22]:** comparing is a must everywhere (modes, profiles, runs, models). Every
comparison reads like real analytics: summary first (totals, averages, one-line verdict), the **best option
highlighted by the metric that decides it** (with the metric named), then charts; details (per question, per chunk,
raw scores, logs) stay folded behind "Show details" / drill-down links, never hidden for good.

## 2. Frame **[call]**

- Same app as the chat page, own route **`/dev`** (the chat page stays at `/`). A link "Developer console" in the
  chat top bar and "Open chat" in the console.
- Layout: left **module rail** (icon + name), top bar (brand, environment tag "mock", theme switch, search),
  main area for the active module. Each module has its own URL (`/dev/overview`, `/dev/ingest`, ...).
- Style: same `tokens.css` and themes as the chat page: only **Glass dark** (default) and **Glass light** (one
  shared theme list in `src/styles/themes.ts`). **[owner]** Calmer than the graph: thin edges, no glow, except the
  brain mark in the brand. Charts use token colours only.
- Phone: rail becomes a top menu button; modules stack; tables scroll inside their card.

## 3. Modular by design **[owner + call]**

- **Module registry**: one list (`id, label, icon, route, component, slice`) drives the rail and routes. Adding a
  module = one entry + one folder.
- **Settings from a schema**: every configurable step is described as data (`key, label, type: number | select |
  toggle | text | range, default, min/max/options, help`). One generic form renders it. Adding a setting = one
  schema line, no new screen.
- **Charts kit**: small hand-written SVG components (line, bar, stacked bar, donut/ring, sparkline, stage strip)
  shared by all modules. No chart library.
- **Every chart and briefing line links to its source**: "Open raw log" opens the matching file from
  `mocks/logs/` in a new tab (served as plain text), with the time range in view.

## 4. Modules (all six in the demo) **[owner: demo all]**

Plus **4.7 Diagrams** (added after the demo, owner request) and **4.8 Evaluation** (owner decision 2026-10-22; sits after Playground in the rail).

### 4.1 Overview
Split by time scope (2026-10-28, the former Reports tab merged in as "System health"): **Overview** = now plus trends over a chosen
range, **Logs** = single events and error aggregates, **Data sources** = sources and their age. Four sub-tabs
(`?tab=now|usage|answers|gaps`, default Now; the 24 h / 7 d / 30 d picker `?range=` shows on all but Now). Old `/dev/reports` links
redirect: usage, answers and gaps to the same Overview tab, errors to Logs, freshness to Data sources.
- **Now** (below): briefing, key numbers (3 + 3), error line, questions per day, last index run.
- **Usage**, **Answers** (answer check), **API gaps**: see 4.5.
- **Briefing** (3-5 lines, generated text in mocks): e.g. "Index healthy. 2 sources stale (> 7 days). 3 files
  failed in the last run. Top missing API: refund with saved card."
- **KPI tiles**: documents, chunks, sources, answers with a source (%), median answer time, cost this week.
- **Charts**: questions per day (14 days), last index run as a verdict line (stages folded, opened when one failed or is running). One line gives the error and warning count of the last 7 days with a link to Logs (the "Errors by area" chart is gone; Logs owns errors).
- **Needs attention** list: each item links to the module that fixes it.
- **Real data** (`GET /analytics/overview`, `core/analytics/`): KPIs come from the records store, the agent log and eval runs; the briefing is rule-based (no LLM), 3-5 lines, each with a module link and a raw-log link; needs-attention is the same findings as a list; KPI tiles link to their module and log. Falls back to the mock when the backend is offline.
- **Answer KPIs** (2026-10-25, appended after the six above, from the feedback store): "Passed first try",
  "Needed a retry", "Partial answers" (percent of checked chat turns, 7 days; checked = check status pass, retried
  or partial) and "Helpful (thumbs up)" (percent up of all ratings, hint "N ratings"). Each carries
  `compare: { prev, better: higher | lower, unit: pp }` against the 7 days before (left out when either week has no
  data; no data at all shows "-"). Evaluation sessions are left out.

### 4.2 Data sources & ingest
- **Sources list** (the right card of the Overview's last row, beside Add data): kind (file upload, Swagger/Postman URL, git repo **[later: real git]**), name, documents,
  last indexed, status; actions: re-index, pause, remove (confirm dialog).
- **Add data**: drop files (json, latex, text, pdf), or add a Swagger/Postman URL.
  Real mode also has a 'Slow motion' checkbox (here and in the Re-index confirm; not saved): a real upload or re-index waits 1.2 s between progress events (`?slow=true` on upload, `slow` in the re-index body; `step_delay_s` in `run_ingest`) so the orb, run panel and map can be watched. No extra cost.
- **Run progress** per file and stage (received, loading, chunking, embedding, writing_vectors, saving) exactly as
  in `contract.md` "How the add-data panel shows progress"; failed stage shows reason + Retry; one bad file never
  stops the rest. Mock: a scripted run with one failure.
- **Documents table**: name, source, chunks, status, last update; filter by status.
- **Failed and flagged files** (real API, `GET /ingest/failed`): summary (failed, flagged, bar chart by error code), table with "Open original / error.json / flagged.json" links; raw JSON folded behind "Show details"; offline notice when the backend is down.

### 4.3 Pipeline config
- One **settings card per step**, in pipeline order: Loaders, Chunking (size, overlap, strategy), Embedding (model,
  batch size, max parallel), Storage (vector store, BM25 on/off), Retrieval (mode semantic | hybrid, top-k, fusion
  weight), Generation (model, temperature, max tokens, system prompt), Guards (input checks, prompt-injection
  filter, max length), Tools (on/off per tool).
- Each card shows which **slice** it belongs to (S1-S6) and greys out settings of later slices with a tag.
- **LLM step** (replaces Generation; step id stays `generation`, label "LLM"): a **"Use for"** selector
  (`group_selector`: User chat, Corrective RAG, Evaluation answer, Evaluation judge, Assistant) shows the three
  settings of that use (settings carry `group`; settings without `group` always show): **Model** and **Backup model**
  (selects over the 5 registry models, price in the label "GPT-5 mini ($0.25 / $2.00 per 1M)") and **Reasoning
  effort**. The backup is used only when the model's provider fails (down, timeout, rate limit); saving a backup equal
  to its model is refused with a clear message. Prices come only from the registry (`GET /retrieval/config` returns
  `models: [{id, label, price_in, price_out}]`, also under `prices.models`; the flat price fields stay for older
  clients); Playground and Overview > Usage price each turn by the model that answered (`done.model`, turn line `model=`).
- **Profiles**: named sets of settings ("default", "hybrid-test"); switch, duplicate, rename; **diff** vs another
  profile; "unsaved changes" bar with Save / Discard.
- **Test this profile**: runs the test set (4.4) against it.

### 4.4 Playground (module id `testlab`, route `/dev/testlab`)
One page, no tabs. A **Profile / Custom** choice (`Segmented`, `?mode=profile|custom`; the old `?tab=search` link opens Custom) sits at the top. Only the chosen mode is shown; the other is hidden (kept mounted, so its question and results stay) until chosen. **Profile** = the playground below, **Custom** = the search compare below.
- **Playground**: chat on a chosen profile with a **debug trace** per answer: retrieved chunks (score, source),
  tool calls (args, result, ms), prompt size, tokens, latency per stage. The answer is shown like in the user chat
  (the structured `answer` event through the chat's `AnswerBubble`, read-only; plain text when there is none; the
  offline sample has the same shape) and, while it loads, with the chat's progress lines (`ProgressLines`). The trace
  is a dense grid: Timeline (stage labels wrap, answer check in its head), Tool calls, then Retrieved sources and
  Results side by side as fixed-height scroll lists.
- Scored test-set runs moved to **Evaluation** (4.8). The Playground is "try it": Profile and Custom modes only. The old mock Test set tab is gone (its mock data files stay).
- **Custom** mode (formerly the Search compare tab; real API, `POST /retrieval/search`): question + one search mode at a time (semantic, keyword or hybrid; the same pill choice as the Pipeline retrieval mode) + k + filters (folded as "Filters (n active)"). Result: a one-line summary (mode, hits, top score, top source, time), the "no good match" callout when it applies, then the hits in one `ScrollList` (rank, score bar, source with a map link and a folded Details row, and exact / weak / hybrid-contribution tags); the raw report is folded. The old best-mode badge, summary table and overlap line are gone, since there is only one mode per search. The Playground trace shows time, tools, sources, tokens and cost once (in the fold title); empty source and result tiles are hidden.

### 4.5 Usage, answers and API gaps (Overview tabs; formerly the Reports module)
- Overview sub-tabs: **Usage** (questions per day, tokens, cost, tool calls), **Answers** (answer check), **API gaps** (APIs needed vs existing,
  most asked missing). The other two Reports tabs moved: **Errors** (by code, over time, backup-model use) is the fold "Errors by code and over time"
  under the area chart in Logs; **Freshness** is the age per source chart inside the "Per source" fold of Data sources (stale and last indexed were already there).
- Each tab: a briefing line, 1-3 charts, a table, "Open raw log".
- Time range picker: 24 h, 7 d, 30 d.
- **Real data** (`GET /analytics/reports/{usage|freshness|errors|gaps}?range=`): each tab opens with summary tiles and a best/worst line by metric, then charts; tables are folded; every number links to its module or raw log line. Usage counts chat turns from `agent.log` (evaluation sessions are shown apart; cost per turn by its `model=`, older lines at the chat model's price), the errors slice adds `fallbacks: {count, by_use: [{use, count}], last_log}` from the `model_fallback` WARN lines (calls answered by a backup model; `last_log` points at the agent log when there are none), API gaps join `suggest_missing_api` calls to the retrieval-log search of the same instant plus eval-run rows. Quality trends moved to Evaluation.
- **Answers tab** (2026-10-25, `GET /analytics/reports/answers?range=`, `core/analytics/answers.py`, data from the
  feedback store `<db_dir>/feedback.sqlite`, not logs): `totals` and `previous` (same keys over the previous equal
  window: turns, checked, pass_first, retried, partial, skipped, thumbs_up, thumbs_down, avg_extra_ms = mean
  check + retry ms of retried turns), `rates` / `previous_rates` (percent, 0.0 when empty), `points` per bucket (same
  buckets and `label` format as the other tabs), `reasons` (count per check reason with its phase: generation,
  retrieval or other, and a raw-log link around its latest turn), `feedback` (the newest 50 ratings in range,
  thumbs-down first: question, headline, check status, reasons, APIs named, comment, log link), plus the usual
  `briefing`. Evaluation sessions are left out. `GET /feedback?rating=up|down&limit=1-500` (default 50) returns
  `{ rows }` of the same row shape over all time: the newest `limit` chat ratings, thumbs-down first, each group
  newest first. A message rated more than once counts with its latest rating in the totals and the KPI.

### 4.6 Logs
- **Areas**: ingest, retrieval, agent, api, guards, eval. Per area: briefing line, events-per-hour chart with error
  share (it follows the search: with a query it counts only matching entries), latest entries, one search box.
- **Latest entries** sit in a box of fixed height (about 420 px on desktop, 60 % of the screen height on a phone) with its
  own scroll, a sticky header, skeleton rows while loading and a centred empty state, so the page never jumps. "Show N more"
  is inside the box. Above the table one summary line: "142 entries match · 3 errors · fastest 1 ms, slowest 56,687 ms".
- **Open raw file** per area and per entry (jumps to that line via `#L<n>` where possible).
- **Click a value** in a row (level, area, any `key=value` pill) to add it as a filter; Shift-click leaves it out; click it again to undo.

**Search language** (backend `core/logs/query.py`, mirrored by `modules/logs/query-lang.ts`; both are tested with the same
examples in `modules/logs/query-cases.json`; the same table is in the "? Syntax" help of the search box):

| Write | Meaning | Example |
|---|---|---|
| `word` | free text: appears in the message (any case); several terms must all match | `timeout retry` |
| `"exact phrase"` | the phrase as written; `\"` and `\\` inside | `"turn failed"` |
| `field:value`, `field=value` | field equals value, any case; `*` is a wildcard | `session:eval-*` |
| `ms>1000` `ms<=50` | numbers: `>` `>=` `<` `<=`; a row without that field (or a non-number) does not match | `ms>1000` |
| `field!=value`, `-term`, `NOT term` | leave matches out (a missing field counts as "not equal") | `-level:debug` |
| `a OR b`, `( )` | either side; parentheses group | `(level:error OR level:warn) ms>500` |
| `a b`, `a AND b` | both; implicit AND binds tighter than OR, so `a OR b c` is `a OR (b c)` | `tool:search* ms>500` |
| `level:` | `debug` `info` `warn` `error`; comparisons use that order | `level>=warn` |
| `area:` | the log area; with "All areas" ticked (`GET /logs/search`) it filters which areas answer | `area:api` |
| `time:` | `-15m` `-1h` `-7d` `now` `today` `yesterday` or an ISO date or time (your local time zone unless it ends in `Z` or an offset). `time>-1h` is after that moment; `time:today` and `time:2026-10-25` are that day; `time:-1h` means since | `time>-1h` |
| `line` | line number in the file (a number) | `line>500` |
| `\` | escapes the next character (a literal `*`, `(`, `"`) | `path:a\*b` |

Rules: `OR`, `AND`, `NOT` count only in upper case (lower case is free text). A `-` negates only at the start of a term, so
`session=real-check-5750` and `time>-1h` are fine. Quoted values never act as wildcards. A bad query is never a 500: the
API answers 400 with a readable message and position ("Missing ')' to close this '(' at position 1"), and the search box
underlines the same spot while you type.

**Search box**: live autocomplete (field names after typing, operators after a field, known values from
`GET /logs/{area}/fields`, recent queries and saved examples such as "errors last hour: `level:error time>-1h`";
keys: Up/Down, Enter or Tab to take one, Esc to close), the parsed query as removable **chips** (click a chip to select its text,
x to remove it; text and chips are always the same thing), syntax errors underlined with a short message.

**API** (all combinable with the old `since`, `until`, `level`, `text` parameters by AND):
`GET /logs/{area}/entries?q=` (page of entries plus `summary`: total, errors, warns, fastest/slowest `ms` over all matches),
`GET /logs/{area}/stats?range=&q=` (counts and buckets of matching entries only),
`GET /logs/{area}/fields?range=24h|7d|30d|all` (field names with counts, distinct, numeric flag and top values),
`GET /logs/search?q=` (all areas at once, newest first, each row names its area).

### 4.7 Diagrams **[owner]**
- Shows the built diagram folder `docs/diagrams/views/`, discovered automatically (new files appear after a
  rebuild, no code change).
- **Interactive pages** (system map, user journey) in an iframe, with "Open in new tab"; the system map needs
  internet for its graph library.
- **Images**: viewer with zoom, pan, fit, 100 %, download, thumbnail strip; "Download .drawio" per image.
- **Pending badge**: open items in `docs/diagrams/model/PENDING.md`, with the hint to rebuild via
  `./scripts/build_views.sh` (the owner asks Claude). Each file shows when it was last built.

### 4.8 Evaluation **[owner]** (real API, spec in `evaluation-module.md`)
- "Measure it" next to the Playground's "try it". Tabs: **Test set** (edit questions inline and save, add/remove rows, JSON import/export, reference answer folded), **Runs** (new run form with a cost hint, live progress bar, runs list, run detail), **Compare (A/B)**.
- Analytics principle applied: a run opens with **summary tiles** per metric group, colour-coded good / warn / bad against the targets shown under each value, then cost, tokens and average time, then the **Weakest questions** and a question x metric heat table; answers, retrieved chunks with scores and judge notes stay folded behind "Show details". Compare opens with a one-line verdict, a table per metric group (A, B, signed delta coloured by direction, winner badge), a paired bar chart per group, and "Questions that flipped" folded.
- A metric that was not measured shows "–" with the tooltip "not measured in this run", never 0. Offline backend shows the standard offline notice. The agent answerer and the tools group are enabled; the tools group is only selectable with the agent answerer (picking the agent adds it, picking simple_rag removes it). The Test set table has an "Expected tools" column with a folded JSON editor (empty = not checked, `[]` = no tool expected); the run detail shows Tools tiles (selection, argument match, no-tool cases, avg calls) and, per question under "Show details", a folded "Tool calls" block with called against expected.
- Evaluation → Runs has a "Quality trends" fold under the runs list: a trend line per RAGAs metric and hit@k over finished runs with the target line and the best run marked.

### 4.9 Map in Data sources **[owner]** (real API: `/vectors/map`, `/vectors/query`, `/vectors/chunk`)
- The former Vector map module is now part of the Overview of Data sources (`/dev/ingest`, no separate tab; `?tab=map` opens the Overview); the old `/dev/vectors` route redirects to `/dev/ingest` and keeps `?focus=<chunk id>` (the dot is selected and scrolled into view), and legacy `vectors` links (backend assistant) open Data sources. Overview order: Summary (with the near-duplicates tile), the map card with the chunk detail beside it, then Run progress (full width), then Add data (left, 6 of 12 columns) beside the Sources card (right, 6 of 12, compact height) with the per-source table (Per source, Re-index all, per-source Re-index). The Documents tab holds the Documents list and the Feeds only. Stacked below 880 px.
- A canvas scatter (design-system `ScatterMap`) of every chunk on the 2D PCA projection, one dot per chunk, coloured by folder (first path segment, else 'top-level files'). A left filter panel narrows by file type, folder and status (failed document, chunk flagged by the safety scan, near-duplicate of a chunk of another document; 'hide healthy'); zoom, pan, zoom box, legend. Flags are per chunk: `GET /ingest/flags` gives (file, chunk_index, rule, excerpt) and each `/vectors/map` point carries `chunk_index`; a flagged chunk is held out of the index, so it has no dot (the map says how many were held out) and a dot is 'flagged' only if a flag names its file and chunk. If every dot is filtered away the map says why, with a Reset filters button. Click a dot for its document, folder, type, status, flag rule and excerpt, snippet and, for a duplicate document, the Remove duplicate button. Above 5,000 chunks the map is sampled (all failed, flagged and duplicate chunks stay) and says 'Showing N of M chunks'. It keeps updating while an ingest runs: the map is refetched on events that change the chunk count (at most once per 2 s, plus once when the run ends and after Remove duplicate), new chunks get a pulsing ring for a few seconds, and a status line reads 'Ingesting: n new chunks so far' or 'Up to date: N chunks'. The old lenses, Connections toggle and node gliding are gone.
- The time range is not a map control: it sits in the page header (below). The map status line follows it ('Showing n of N chunks, added in the last 7 days') and a selected chunk that drops out is deselected. The old `/dev/sources-map` page redirects here too.
- Time range (page header, All / 24 h / 7 d / 30 d, `?range=`, default All, kept across tabs, never saved) applies to the whole Data sources page by last indexed time (document `updated_at`, chunk `indexed_at`, feed `started_at`, failed or flagged row time): Summary tiles, near-duplicate pairs, Sources, Documents, Feeds (Load more still pages), Failed and flagged files and the map. A line under the subtitle reads 'Showing the last 7 days: n of N documents' with Show all; empty lists say 'Nothing in this range'. The run progress card is not filtered; it shows 'Last run' with its start time and, for a real run, 'See in Feeds' (Documents tab, range All, scrolls to and opens that run's feed). Code: `ingest-range.ts`.
- Code: `modules/ingest/map/` (`MapDiagram.tsx`, `to-scatter.ts`, `map-live.ts`, `map-filter.ts`; the canvas is the design-system `ScatterMap`)..

## 5. Data for the demo **[call]**

- Mock JSON in `mocks/dev/` (one file per module: overview, sources, run, documents, pipeline-schema, profiles,
  testset, test-results, reports, logs-index) and raw log files in `mocks/logs/*.log` (one per area, ~200 lines).
- A `DevClient` interface with a mock implementation (small delays; the ingest run replays `ingest_progress`
  events from `contract.md`). Real API comes later; keep the same switch as the chat client.
- Domain: the same online shop (checkout, payments, customers).

## 6. Build notes

- Stack as the chat page: Vite + React + TS in `frontend/`, add **react-router** (one small dependency) for routes.
  **[call]**
- Folders: `src/features/dev-console/` (shell, registry), `src/features/dev-console/modules/<id>/`,
  `src/components/charts/`, `src/components/forms/` (schema form), `src/api/dev-client.ts`, `src/api/dev-types.ts`.
- Pure logic with unit tests (Vitest): schema form value handling and validation, profile diff, test-run summary.
- Done when: `npm run build` and tests pass; all six modules render with mock data at 1440 and 390 wide; the
  ingest mock run shows a failure + retry; a setting change shows the unsaved bar and the profile diff; a test run
  shows the results table; every chart has a working "Open raw log"; no colour literals outside `tokens.css`.

## 8. Builder answers **[call]**

- **What exists:** the chat page is built in `frontend/` (Vite + React + TS): `src/design-system/tokens.css` (themes via
  `data-theme` on `<html>`, values `midnight` and `reference`), `src/api/types.ts` and `client.ts` (mock/real
  switch via `VITE_API_MODE`), `src/features/chat-page/`. Reuse the tokens and theme switch; do not change chat files
  except adding the "Developer console" link in its top bar.
- **Order:** one shell step first (router, registry, rail, charts kit, schema form, DevClient + dev types, log
  viewer, mock data skeleton), then the modules in three parallel groups: Ingest; Pipeline config + Test lab;
  Overview + Reports + Logs. If time is short, Ingest and Overview come first.
- **Raw logs:** a small viewer route `/dev/logs/raw/:area?line=<n>&from=<iso>&to=<iso>` fetches the `.log` text,
  shows numbered lines, scrolls to and highlights `line` or the first line in the range; it has "Open plain file"
  (the `.log` itself in a new tab) and "Download".
- **Mock state:** in memory, plus localStorage (in try/catch) for profiles and the last ingest run, so they survive
  a reload as `contract.md` asks. A "Reset demo data" button in the top bar clears it.
- **Slices of settings:** S1 loaders, chunking, embedding, storage (vector store), semantic retrieval, generation;
  S2 BM25 and hybrid (mode, fusion weight); S3 tools and memory; S4 advanced retrieval (reranker, chunking
  strategy compare) and the test set; S5 guards; S6 bonus. Current slice comes from mock data (`current_slice:
  "S1"`); later-slice settings stay visible but disabled with their slice tag. The registry `slice` shows a tag on
  modules whose real backend lands later; the demo still shows them on mocks.
- **Test results:** canned per profile (`default`, `hybrid-test`), so switching profile visibly changes hit rate
  and scores. Profile diff compares setting values by key.

## 9. Layout preference: puzzle grid **[owner]**

Forms and detail pages are laid out as a **puzzle grid** (bento): tiles of different sizes, vertical and
horizontal, that fit together without empty gaps. They do not have to be equal. Rules:

- **One tile per concern** (setup, answerer, each model, metrics, judge method), each with a short title. A
  summary tile on the right ("who does what", cost, the main action) spans the full height.
- **Place by a 12 column grid inside a container query** (`container-type: inline-size`, wide layout from about
  880 px). Below that, tiles stack in reading order: setup, choices, summary last.
- **Choices that need space become dropdowns with checkboxes** (metrics), not rows of chips. A single choice out of
  few is a radio row (retrieval mode, judge method). A single choice out of many is a select.
- **The description follows the selection**: a short text under the control describes the selected option only,
  and changes when the choice changes. Several selected items are described as an itemised list.
- **Itemised lists** use one style: dot, bold title, muted text. Calls are listed as what, how many per question,
  who does it (free code or which LLM).
- **Attention notes** (settings that do not apply, cost warnings) are a callout with a coloured left bar and no
  bullet, at the bottom of the summary tile.
- No colour literals; use the tokens. Check at 1500 px and at the narrow pane width before calling a page done.

**To do:** redesign the other pages to this preference, one at a time (`spec-todo.md`, item 4).

## 7. Later **[later]**

Real git scraping, real auth/roles, alerts and notifications, scheduling of index runs, export of reports,
thumbs feedback, editing the test set in the UI. **Vector map** module (see backlog in `project-plan.md`).
