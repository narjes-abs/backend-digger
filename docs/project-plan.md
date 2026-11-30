# Project plan: domain chatbot with RAG and tools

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

| # | Stage | Hours | Done when |
| --- | --- | --- | --- |
| 0 | Decide | 1.5 | One page: domain, 3 tools, knowledge-base sources, extras, out of scope |
| 1 | Contract and mocks | 1.5 | `contract.md` agreed; one mock file per scenario in `mocks/` (normal answer, tool call, error, empty result, slow answer); folder structure in place |
| 2 | Demo UI on mocks | 6 | React app runs with no backend: chat with streaming, sources, tool-call cards, progress, error state. Time-boxed; design taken from `design/` |
| 3 | Slice A: core runs (semantic only) | 5 | Upload panel accepts json, latex, text, pdf; loaders, chunking, embedding; storage layer (generic CRUD, own folder) with the vector store; semantic retrieval; real `chat()` answers one question with sources; API wrapper added; UI switched from mock to real. See `rag-pipeline.md` |
| 4 | Slice B: BM25 and hybrid | 1.5 | BM25 index added to the storage layer behind the same interface; keyword and semantic searches run in parallel and are merged; compared with semantic-only on the same test questions |
| 5 | Slice C: tools | 4 | 3 domain tools as plugins with tests; agent with memory (one `thread_id` per session); tool results shown in the UI |
| 6 | Slice D: advanced RAG | 3 | Query translation, structured retrieval (metadata filters), chunking choice tested on 10 questions |
| 7 | Slice E: safety | 3 | Input validation, prompt-injection check, domain-limited prompt, error handling everywhere |
| 8 | Slice F: extras | 3 | The extras chosen in stage 0 |
| 9 | Wrap-up | 1.5 | README, test questions, known problems and improvements |
| | **Total** | **30** | |
If time is tight, options, in order: cut an extra, shrink the
demo UI (stage 2) to chat plus sources only, run stage 3 on a smaller knowledge base. Never cut stage 7 (safety).

## Per-stage routine

1. Write the stage's acceptance test first (a question and the expected behaviour).
2. Build until it passes; run it once by hand.
3. Write `docs/stages/NN-name/findings-<skill>.md` per skill used and `report.md`.

## Backlog (explore after slice A (stage 3) runs)

Add ideas here as they come. Candidates already raised:

- Graph view in the owner's reference style, re-coloured blue (see `design-graph-view.md`, `spec-todo.md`).
- Reports, logs and pipeline-stage views, and a developer menu (from the dashboard demo in `design/dashboard/`).
- The larger "APIs a feature uses / needs" product idea from `README.md`.
- More input channels: swagger/postman, curl examples in pdf/text, git-repo scraping (see `rag-pipeline.md`).
- Vector map page in the developer console (owner, 2026-10-22): chunks as dots on a 2D projection, coloured by source or team; click a dot for its chunk; type a question to see the query point and its top-k neighbours with scores; stale sources greyed, near-duplicates circled; "Show on vector map" link from the Test lab trace. Demo on mock 2D coordinates, own SVG chart kit; real projection computed server-side later.
- Langflow (owner, 2026-10-22): use Langflow to show the LangChain workflows visually and run flows from it (ingest, retrieval, agent); decide whether it sits beside or inside the developer console.
- Extra candidates: citations, cost display, logging and monitoring, RAGAs evaluation (hybrid search is now core, slice B, not an extra).

## Open decisions (owner)

- `[DOMAIN]` and its knowledge-base sources (stage 0).
- UI: React + TypeScript for the demo UI.
- Which skills run in which stage; filled in each stage report.
