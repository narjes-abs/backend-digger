# Project plan: Sprint 2 project (domain chatbot with RAG and tools)

Method: **vertical slices**, with a **demo UI first on mock data**, then the real core wired in.
Rules of the work are in `architecture.md`; the data shapes are in `contract.md`.
Rule: finish a stage, write its report (see `process-stages.md`), then start the next.

Domain is a placeholder: `[DOMAIN]`. Fix it in stage 0.

## Two principles

1. **Core features first, explore later.** Stage 3 (slice A) is the first real slice and makes the minimum product run:
   question -> semantic retrieve -> answer with sources. BM25 comes in slice B (stage 4). Everything after it adds one capability at a time. Ideas that come
   up go in the backlog below, not into the current stage.
2. **Demo UI before real implementation.** The UI is built and shown on mock data (stage 2) so the design and the
   contract are settled before any backend exists. Stage 3 then swaps mock for real with one switch.

## Stages

| # | Stage | Hours | Done when | Course part |
| --- | --- | --- | --- | --- |
| 0 | Decide | 1.5 | One page: domain, 3 tools, knowledge-base sources, bonus tasks (2 medium, 1 hard), out of scope | Brief |
| 1 | Contract and mocks | 1.5 | `contract.md` agreed; one mock file per scenario in `mocks/` (normal answer, tool call, error, empty result, slow answer); folder structure in place | - |
| 2 | Demo UI on mocks | 6 | React app runs with no backend: chat with streaming, sources, tool-call cards, progress, error state. Time-boxed; design taken from `design/` | Brief (UI requirements) |
| 3 | Slice A: core runs (semantic only) | 5 | Upload panel accepts json, latex, text, pdf; loaders, chunking, embedding; storage layer (generic CRUD, own folder) with the vector store; semantic retrieval; real `chat()` answers one question with sources; API wrapper added; UI switched from mock to real. See `rag-pipeline.md` | Parts 1, 2, 3 |
| 4 | Slice B: BM25 and hybrid | 1.5 | BM25 index added to the storage layer behind the same interface; keyword and semantic searches run in parallel and are merged; compared with semantic-only on the same test questions | Parts 2, 3 |
| 5 | Slice C: tools | 4 | 3 domain tools as plugins with tests; agent with memory (one `thread_id` per session); tool results shown in the UI | Part 4 |
| 6 | Slice D: advanced RAG | 3 | Query translation, structured retrieval (metadata filters), chunking choice tested on 10 questions | Parts 2, 3 |
| 7 | Slice E: safety | 3 | Input validation, prompt-injection check, domain-limited prompt, error handling everywhere | Part 4, Sprint 1 guards |
| 8 | Slice F: bonus | 3 | The 2 medium + 1 hard tasks from stage 0 | Parts 3, 4 |
| 9 | Review prep | 1.5 | README, test questions, known problems and improvements, GitHub push, review booked | Sprint |
| | **Total** | **30** | | |

⚠️ 30 h is above the course's 20-25 h estimate. Options if time is tight, in order: cut a bonus task, shrink the
demo UI (stage 2) to chat plus sources only, run stage 3 on a smaller knowledge base. Never cut stage 7 (safety).

## Per-stage routine

1. Write the stage's acceptance test first (a question and the expected behaviour).
2. Build until it passes; run it once by hand.
3. Write `docs/stages/NN-name/findings-<skill>.md` per skill used and `report.md`.
4. Tick the matching items in the course requirements checklist.

## Backlog (explore after slice A (stage 3) runs)

Add ideas here as they come. Candidates already raised:

- Graph view in the owner's reference style, re-coloured blue (see `design-graph-view.md`, `spec-todo.md`).
- Reports, logs and pipeline-stage views, and a developer menu (from the dashboard demo in `design/dashboard/`).
- The larger "APIs a feature uses / needs" product idea from `README.md`.
- More input channels: swagger/postman, curl examples in pdf/text, git-repo scraping (see `rag-pipeline.md`).
- Vector map page in the developer console (owner, 2026-10-22): chunks as dots on a 2D projection, coloured by source or team; click a dot for its chunk; type a question to see the query point and its top-k neighbours with scores; stale sources greyed, near-duplicates circled; "Show on vector map" link from the Test lab trace. Demo on mock 2D coordinates, own SVG chart kit; real projection computed server-side later.
- Langflow (owner, 2026-10-22): use Langflow to show the LangChain workflows visually and run flows from it (ingest, retrieval, agent); decide whether it sits beside or inside the developer console.
- Bonus candidates: citations, cost display, logging and monitoring, RAGAs evaluation (hybrid search is now core, slice B, not a bonus).

## Course fit: Sprint 2 brief (read 2026-10-22)

From the owner's Sprint 2 notes (project brief, Parts 1-4). Decisions **[owner]**:

| Course asks | Our answer |
| --- | --- |
| RAG: knowledge base, chunking, similarity search | Ingest module (built); owner feeds the real data, code only extracts metadata the files contain |
| Retrieval methods (2.5.1) | Semantic, keyword (SQLite FTS5 / BM25) and hybrid (rank fusion), all three built; default hybrid; each mode can be switched off |
| Query translation + structured retrieval | Rewrite follow-ups into full questions, split broad ones; metadata filters (method, path, team, status, platforms) |
| `create_agent` + checkpointer, `thread_id` per chat | Agent with SQLite checkpointer in `data/db/` |
| 3+ domain tools | `search_knowledge_base` plus focused tools (e.g. `find_api`, `who_owns`, `draft_api_spec`) |
| Tool-call evaluation (4.3) | Test set with expected tool and "no tool" cases, deterministic checks |
| RAGAs (3.6) | Faithfulness (target >= 0.8), answer relevancy, context precision, context recall |
| Security | Input validation, prompt-injection check on questions **and** on ingested documents (flagged chunks kept in `data/failed/`), domain-limited prompt |
| UI: "Streamlit" in the checklist | Keep React (reviewer table asks for "a front-end library"); owner asks the mentor; fallback a thin Streamlit page on the same `chat()` (~2 h) |
| Review practice Q1-Q6 | Answers go into the README before the review |

**Bonus plan:** Medium: logging and monitoring (built), token and cost display, tool-result visuals, prompt-injection
protection. Hard: hybrid search, **A/B testing of RAG strategies** (profiles in the console, first), analytics
dashboard (console on real logs and records), RAGAs evaluation.

**Comparing is a must** across the app (modes, profiles, runs, models), shown as analytics: summary first, best
highlighted by the deciding metric, details on demand (`design-dev-console.md`, analytics principle).

## Mapping to how the project is judged

| Reviewer checks | Covered in |
| --- | --- |
| Understand how RAG works | Stages 3, 4, 6, 9 notes |
| Explain tool calling | Stage 5, 9 notes |
| Organised code | Folder structure (`architecture.md`) |
| Name error cases and edge cases | Stage 7 list, kept in the README |
| UI built with a front-end library; working chatbot; relevant knowledge base; security | Stages 2-7 |
| Problems and improvements | Stage 9 notes |
| Bonus (2 medium + 1 hard) | Stage 8 |

## Open decisions (owner)

- `[DOMAIN]` and its knowledge-base sources (stage 0).
- UI: React + TypeScript is assumed for the demo UI. Confirm with the mentor that it counts in place of Streamlit.
- Which skills run in which stage; filled in each stage report.
