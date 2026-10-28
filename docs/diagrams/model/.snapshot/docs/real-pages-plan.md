# All product pages on real data: build plan

Status: built and checked in the browser (2026-10-25); every page LIVE on the real API, mocks only as offline fallback. Owner: "create all the pages of the product, yes to all". Every page follows the
analytics principle (`design-dev-console.md`): summary first, best by metric named, details folded but reachable.

| Page | Today | Target | Wave |
| --- | --- | --- | --- |
| Chat (`/`) | real | real (done) | - |
| Search compare, Evaluation, Diagrams | real | real (done; tool eval running) | - |
| Logs + raw viewer | mock | real `data/logs/*.log`: areas, levels, events/hour, error share, filters, raw lines | 1 |
| Data sources | partly real (feeds, failed) | real upload + live ingest progress (SSE), sources and documents from records, re-index / remove | 1 |
| Vector map (new) | - | 2D projection of all chunks, colour by source/team/type, click → chunk, query star + top-k lines, stale/duplicate marks | 1 |
| Overview | mock | real KPIs + rule-based briefing from records, eval runs, logs | 2 |
| Overview tabs (was Reports) | mock (Quality real) | Usage (questions, tokens, cost from agent.log), Answers, API gaps (no-answer + suggested APIs); Errors is a fold in Logs, Freshness lives in Data sources | 2 |
| Pipeline config | mock | real settings as profiles (SQLite), active profile used by search, agent and eval; A/B of profiles | 2 |
| Test lab Playground | mock | real chat with debug trace (tool calls, sources, tokens, ms) on a chosen profile | 3 |

Rules for builders: API endpoints go in `backend/api/routers/<area>.py` (one file per area) plus one
`include_router` line in `api/app.py` (re-read the file right before editing; others edit it too). The dev client
switches per feature to real; mocks stay only as offline fallback. Logs parsing lives in `core/logs/reader.py` (wave 1)
and is reused by Overview and Reports.
