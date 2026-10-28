# Status and handoff (2026-10-26)

**Backend Digger**: a RAG assistant over backend docs (and later git repos) that says which APIs a feature uses and
which APIs a new feature needs. Also the Sprint 2 Part 5 course project (LangChain, RAG, 3+ tools).

**Now (2026-10-26): whole product live on real data**, plus:
- Structured answers (`answer` event; contract in `contract.md`), corrective RAG = weak results dropped before
  writing + code answer check + one retry by failed phase (`agent-module.md`), thumbs feedback store.
- Pipeline "LLM" step: model + backup + reasoning effort per use (user chat, corrective RAG, evaluation answer,
  evaluation judge, assistant) from a 5-model registry with built-in prices; backup on provider errors, 60 s sticky
  cooldown. `JUDGE_MODEL` and price env vars are no longer used.
- Developer console: answer-check KPIs (Overview), Overview → Answers + feedback list, fallbacks in Logs (Errors fold),
  Evaluation Compare "Find the winner" over 2-20 runs (`evaluation-module.md`, `design-dev-console.md`).
- Open: guardrails upgrade (next topic), user/developer access split, 8 pending diagram items.
The sections below are the older history.

**Now (2026-10-22): ingest module + logging built and run on real embeddings** (`docs/ingest-module.md`): LangChain
loaders -> splitter -> OpenRouter embeddings -> Chroma (`data/db/chroma/`), SQLite records (`data/db/records.sqlite`),
logs in `data/logs/<area>.log` (same format as the console mocks). Retrieval built: semantic, keyword
(SQLite FTS5/BM25) and hybrid (RRF), default hybrid, weak-match cut-off, exact API boost (`docs/retrieval-module.md`);
thin FastAPI in `backend/api/app.py` (`uv run --directory backend uvicorn api.app:app --port 8000`); console Playground
"Search compare" and Data sources "Failed and flagged files" use it. Course mapping in `project-plan.md`. Evaluation module built
(`docs/evaluation-module.md`): test set in `data/eval/testset.json`, retrieval metrics + RAGAs (0.4.3) + simple RAG
chain, runs and A/B compare in the console (Evaluation), trends in Evaluation → Quality trends. Agent built (`docs/agent-module.md`):
input guards, query translation, 4 tools, create_agent + SQLite checkpointer + tool budget (4), `POST /chat` SSE; chat
page runs on real data with `VITE_API_MODE=real` (preview config `chat-page-real` + `backend-api`). Next: tool-call
evaluation (expected-tool test set) in the Evaluation module, then A/B simple RAG vs agent.

**Earlier (2026-10-20): user chat page demo built** (spec `docs/design-chat-page.md`, approved). React + TS in
`frontend/` on mock data: run `npm run dev --prefix frontend`, open `http://localhost:5173/?scenario=normal|many|suggest|nothing`.
Developer console demo also built (spec `docs/design-dev-console.md`): `http://localhost:5173/dev` with 6 modules
(overview, data sources & ingest, pipeline config, test lab, reports, logs + raw log viewer), mock data in
`mocks/dev/` and `mocks/logs/`. Colours: `frontend/src/design-system/tokens.css` (themes glass-dark, glass-light). Diagrams page at `/dev/diagrams` shows `docs/diagrams/views/`. Next: owner reviews the demo; then add the
`result` event, `focus_id`, `follow_ups`, `coverage` to `contract.md` (spec §9), and pick what moves to later slices.

Session rules (also in `CLAUDE.md`): subagents by default; before implementing, present tools, time, cost and
changed files, and wait for a yes.

## Read first (in this order)

1. `docs/diagrams/model/system.yaml`: the one model of the system (areas > parts > leaf features, slices S1-S6/Later,
   typed edges, rules, two actors, journey, "follow" paths). Check: `uv run --with pyyaml python scripts/model_tree.py`.
2. `docs/project-plan.md`: stages 0-9, hours, vertical slices A-F.
3. `docs/architecture.md` (layers, rules) and `docs/contract.md` (events between core and UI, ingest progress).
4. `docs/rag-pipeline.md`: input channels, storage layer, semantic first then hybrid.
5. `CLAUDE.md`: how docs and diagrams stay in sync (PENDING log + `scripts/diagram_sync.py`).

## Views (all rebuilt from the model with `./scripts/build_views.sh`)

- `docs/diagrams/views/system-map.html`: interactive, collapsible system map; slice modes; follow one question / upload.
- `docs/diagrams/views/user-journey.html`: developer lane and user lane with the shared knowledge base.
- `docs/diagrams/views/png/`: areas, level 2, detail pages (ui, agent, retrieval, ingest), slices-by-layers grid.

## Decided

- Two actors on separate pages: the **developer** feeds the knowledge base in a developer console; the **user** only
  chats. For the demo both run at once.
- Vertical slices: S1 core with semantic search, S2 BM25 + hybrid, S3 tools + memory, S4 advanced RAG, S5 safety,
  S6 bonus. Demo UI on mock data first, then the real core.
- API-first: pure-Python core (`chat()` yields events), thin FastAPI, React + TypeScript front end on the contract.
- Storage layer in its own folder with generic CRUD, thread-safe; files in `data/db`. Document records hold ingest
  status so progress survives reloads.
- Ingest progress shown per file, per stage (received, loading, chunking, embedding, writing vectors, saving).
- Backend environment: uv, Python 3.12, LangChain (`backend/`). No git for now.

## Open questions for system design

- Domain / first knowledge base (stage 0). Suggestion: public API docs + OpenAPI spec.
- Decided (owner): React + Vite with a FastAPI backend instead of Streamlit or Next.js; the README says so.
- PDF extraction, LaTeX markup, which JSON fields are text.
- Guards as their own area (current) or inside the agent; the retry loop only exists from S4.
- Graph-library choice for the product's own graph view (see `docs/design-graph-view.md`).
- Plan is 30 h against the course's 20-25 h.

## Tools set up on this machine

- draw.io desktop (PNG export), Playwright with Chromium (screenshots), graphify (old graph in `graphify-out/`).
- Skills in this project: pstack (`.claude/skills/`); BMAD disabled (`.claude/skills-disabled/`);
  `superpowers:writing-plans` off (`.claude/settings.json`); all Matt Pocock skills on.
