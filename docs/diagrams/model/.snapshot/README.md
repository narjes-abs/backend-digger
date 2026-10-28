# Backend Digger

Backend Digger is a RAG chatbot over backend API documentation: it answers which APIs a feature uses, who owns an API, and which APIs a new feature would still need. A developer feeds and tunes the knowledge base in a developer console; a user only asks questions on the chat page.

Without an OpenRouter key the chat page runs on built-in demo conversations (the default, `VITE_API_MODE=mock`), and the developer console falls back to mock data when the backend is offline. The real backend needs `OPENROUTER_API_KEY`: without it the chat answers "The assistant is not set up yet" and ingest stops with an embedding error. For a free run, `RETRIEVAL_FAKE=1` gives the API fake embeddings and separate `*_fake` stores.

```bash
cd backend && uv sync                        # Python 3.12 env from uv.lock
cp .env.example .env                         # set OPENROUTER_API_KEY=YOUR_API_KEY
uv run uvicorn api.app:app --reload --reload-dir api --reload-dir core --port 8000   # API on :8000 (keep running)
cd frontend && npm install                   # second terminal, from the repo root
cp .env.example .env.local                   # set VITE_API_MODE=real for the real chat
npm run dev -- --port 5173 --strictPort      # chat on :5173, console on :5173/dev
```

Sample data: `data/raw/sample/` holds made-up API docs (14 files, one broken on purpose). Index them with `cd backend && uv run python -m core.ingest ../data/raw/sample --root ../data/raw/sample` (paid embeddings), or upload them in Data sources.

Tests: `uv run pytest` and `uv run ruff check .` in `backend/`; `npm test` and `npm run lint` in `frontend/`.

## Use

Open http://localhost:5173.

1. **Chat** (`/`): ask a question; progress lines show while it works, found APIs appear as a map, the answer lists items with "Found in" source groups, follow-up suggestions and thumbs feedback. In mock mode, `?scenario=normal|many|suggest|nothing` picks a demo conversation.
2. **Overview** (`/dev/overview`): tabs Now, Usage (tokens and cost), Answers (answer-check KPIs and feedback) and API gaps.
3. **Data sources** (`/dev/ingest`): upload files, follow each file through the ingest stages, open failed and flagged files, re-index or delete documents, generate a mock corpus, see the vector map.
4. **Pipeline** (`/dev/pipeline`): profiles with retrieval, agent, corrective RAG and LLM settings (model, backup and reasoning effort per use).
5. **Playground** (`/dev/testlab`): run a question on a profile with a debug trace (tool calls, sources, tokens, cost), or compare semantic, keyword and hybrid search side by side.
6. **Evaluation** (`/dev/evaluation`): edit the test set, start runs, compare 2 to 20 runs and see quality trends.
7. **Logs** (`/dev/logs`): log lines per area, an errors fold with model fallbacks, and the raw log viewer.
8. **Diagrams** (`/dev/diagrams`): the system views from `docs/diagrams/views/`.
9. **Assistant**: a chat button in the bottom right corner of every console page; it knows the current page and the project docs.
10. **Design system** (`/dev/design-system`): the shared UI components and tokens.

## How it works

Ingest turns files into chunks, scans them for prompt injection, embeds them and writes them to two stores: Chroma for vectors and SQLite FTS5 for keywords. Chat checks the question, rewrites follow-ups, and lets a LangChain agent pick up to 4 tools in one round. The tools run hybrid search (semantic plus BM25, merged with reciprocal rank fusion). The model writes a structured answer, code checks it, and one corrective retry runs when the check fails. Every model call has a backup model for provider errors. Evaluation scores runs with RAGAs plus retrieval and tool metrics.

```mermaid
flowchart LR
  subgraph ingest [Ingest]
    up["Upload .txt .md .json .tex .pdf"] --> load["Loaders"] --> chunk["Chunker"] --> scan["Injection scan"]
    scan -->|flagged| quar["Quarantine data/failed"]
    scan -->|clean| emb["Embeddings"]
    emb --> chroma[("Chroma vectors")]
    emb --> fts[("SQLite FTS5 keywords")]
    load --> rec[("Records SQLite")]
  end
  subgraph chat [Chat]
    q["Question"] --> guard["Input guards"] --> qt["Query translation"] --> pick["Agent picks tools"]
    pick --> tools["Tools: search, find_api, who_owns, suggest_missing_api"]
    tools --> hyb["Hybrid search with RRF"]
    hyb --> chroma
    hyb --> fts
    tools --> ans["Structured answer"] --> check["Answer check"]
    check -->|fails| crag["CRAG retry"] --> check
    check -->|passes| out["Answer, results, sources"]
  end
  subgraph evalg [Evaluation and logs]
    runs["Eval runs"] --> judge["RAGAs judge"]
    runs --> metrics["Retrieval and tool metrics"]
    logs[("data/logs")] --> analytics["Overview analytics"]
  end
  classDef llm fill:#fde68a,stroke:#b45309,color:#000
  class qt,pick,ans,crag,judge llm
```

Highlighted nodes call a chat model through OpenRouter. Embeddings are a separate paid call.

| Step | Reads | Guard | Evaluated |
| --- | --- | --- | --- |
| Upload | files from the console | type, 20 MB per file, 100 files per upload | failed and flagged files list |
| Load and chunk | file text | parse errors quarantined, chunks under 40 characters dropped | ingest stages per file |
| Injection scan | each chunk | 5 rules; flagged chunks are not indexed | `flagged.json`, ingest flags |
| Embed and store | clean chunks | write lock per store, unchanged files skipped | vector map |
| Question check | the question | empty, over 2000 characters, control characters, injection | `guards.log` |
| Query translation | history and question | on failure the question is used as is | |
| Tool pick | question and tool list | at most 4 tool calls, one round | tool selection and argument match |
| Hybrid search | Chroma and FTS5 | weak hits (cosine under 0.30) dropped before the model, exact API boost | hit@k, recall@k, MRR |
| Answer | tool results | `AgentAnswer` schema, file names and local paths removed | RAGAs faithfulness, answer relevancy |
| Answer check | answer and results | unknown API, weak results, file names; one retry within 30 s | Overview Answers, thumbs feedback |
| Provider fallback | every model call | backup on 5xx, 408, 429, timeouts; 60 s sticky cooldown | Logs errors fold |

## Vector search: HNSW, L2 and cosine

- **Database type.** Chroma is an embedded vector database (no server), stored on disk in `data/db/chroma`, collection `chunks`. Keyword search is a separate SQLite FTS5 table (BM25). Hybrid search joins both with reciprocal rank fusion (RRF).
- **Index: HNSW** (Hierarchical Navigable Small World). It is Chroma's default, because the collection is created without index settings (`backend/core/storage/vector_store.py`). Settings: 16 neighbours per node, `ef_construction` 100, `ef_search` 100. No IVF, flat index or product quantization.
- **L2 is used in one place only:** inside the HNSW index, to find and order the nearest chunks in semantic search. Chroma returns the squared L2 distance (lower is closer).
- **Cosine similarity is used for every score and decision:**
  - Retrieval turns the distance into cosine with `cos = 1 - d / 2` (`backend/core/retrieval/search.py`, `cosine_from_distance`). The 0-1 semantic score, the weak-match cutoff `min_similarity` (0.30) and hybrid scoring use it.
  - The answer check treats a semantic hit with cosine below 0.30 as weak (`backend/core/tools/_common.py`).
  - The vector map computes cosine directly from the vectors: near-duplicates at 0.97 and neighbour links at 0.55 (`backend/core/retrieval/projection.py`).
- **Why L2 and cosine agree here:** the embeddings are unit length (measured: 0.9995 to 1.0006). For unit vectors, ordering by L2 is the same as ordering by cosine, and `1 - d / 2` is exact. If the embedding model changes to one that does not return unit vectors, this conversion is no longer valid: re-check it, or create the collection with the cosine space.

## Limits

- File types: `.txt`, `.md`, `.json`, `.tex`, `.pdf`. A PDF without a text layer (scanned) fails with `pdf_no_text`.
- Uploads: 20 MB per file (`MAX_UPLOAD_MB`), at most 100 files per upload.
- Questions: at most 2000 characters (`MAX_QUESTION_CHARS`).
- The agent searches in one round: it cannot ask for a second lookup after seeing results; only the corrective retry searches again.
- Costs money (OpenRouter): embeddings at ingest, every chat answer (query translation, tool pick, answer, corrective retry), evaluation runs (answers and the RAGAs judge), the developer assistant, and the mock corpus generator. Eval runs stop at a cost cap of $2 by default (`EVAL_MAX_COST_USD`).
- Stored locally under `data/`: Chroma, SQLite records, keywords, chat checkpoints, feedback, eval runs, logs, raw copies and quarantined files. Questions and chunk text are still sent to OpenRouter.
- No user login. The API allows only `http://localhost:5173` unless `CORS_ORIGINS` is set.
- Token usage of query translation and follow-up suggestions is not counted in a chat turn's usage.
- No conversation export.

## Troubleshooting

- **Chat says "The assistant is not set up yet":** set `OPENROUTER_API_KEY` in `backend/.env` and restart the backend.
- **Chat shows the same demo answers:** set `VITE_API_MODE=real` in `frontend/.env.local` and restart `npm run dev`.
- **Console shows mock data or a "backend offline" note:** start the backend on port 8000. `VITE_DEV_API_MODE=mock` forces mock data on purpose.
- **API calls hang:** set `FORCE_IPV4=1` in `backend/.env` (IPv6 advertised but not routed).
- **Browser blocks requests (CORS):** the frontend must run on port 5173, or add its origin to `CORS_ORIGINS`.
- **"The AI service isn't responding right now":** the model and its backup both failed. Wait a minute, or pick another backup in Pipeline, LLM step.
- **Upload rejected:** check the file type and the 20 MB limit.
- **Eval run stopped early:** it passed the cost cap. Raise it for the run or set `EVAL_MAX_COST_USD`.

## How it maps to the assignment

The brief (`125.md`) asks for a domain chatbot with advanced RAG, query translation, at least 3 tools and a UI. Domain: backend API documentation.

The brief names a set of tools. This is what the app really uses, and where it deliberately uses something else:

| The brief suggests | Used here | Note |
| --- | --- | --- |
| Streamlit or Next.js | React 19 + Vite + TypeScript, with a FastAPI backend | Chosen on purpose: a pure-Python core behind a thin API, and two separate UIs (chat page, developer console) on one event contract. Streamlit and Next.js are not used. |
| ChatGPT and the OpenAI SDK, via OpenRouter | OpenRouter's OpenAI-compatible API through LangChain `ChatOpenAI` | GPT-5 mini by default, plus Claude Haiku and Gemini Flash as choices and backups. |
| LangChain | LangChain `create_agent`, loaders, `RecursiveCharacterTextSplitter`, LangGraph SQLite checkpointer | |
| A vector database | Chroma, embedded on disk | Plus SQLite FTS5 for keyword search. |
| Prompt engineering | Domain system prompt, structured output schema, query translation prompts | |

Core requirements:

- **Knowledge base, embeddings, chunking:** `backend/core/ingest/pipeline.py`, `chunker.py` (`RecursiveCharacterTextSplitter`, 800 characters, 120 overlap), `embedder.py`, `backend/core/storage/vector_store.py`.
- **Similarity search:** `backend/core/retrieval/semantic.py`, `keyword.py`, `search.py`.
- **Query translation:** `backend/core/retrieval/query_translation.py` (follow-up rewrite, question split).
- **Tool calling (4 tools):** `backend/core/tools/search_knowledge_base.py`, `find_api.py`, `who_owns.py`, `suggest_missing_api.py`; registry in `backend/core/tools/__init__.py`.
- **Domain prompt:** `backend/core/agent/system_prompt.md`.
- **Security:** `backend/core/guards/input_check.py`, `injection_scan.py`, `backend/core/ingest/quarantine.py`, `backend/core/logs/redact.py`, `backend/core/privacy.py`.
- **LangChain with OpenRouter:** `backend/core/agent/model.py`, `agent.py` (`create_agent`).
- **Error handling:** `backend/core/agent/chat.py` (friendly error events), `backend/core/llm/fallback.py`, exception handlers in `backend/api/app.py`.
- **Input validation:** `backend/core/guards/input_check.py`, upload checks in `backend/api/routers/ingest_live.py`.
- **User interface:** React and Vite (see the table above). Sources: `frontend/src/features/chat-page/AnswerBubble.tsx`. Tool results: results map in `frontend/src/features/chat-page/graph/GraphCanvas.tsx`, full tool calls in `frontend/src/features/dev-console/modules/testlab/Playground.tsx`. Progress: `frontend/src/features/chat-page/progress-logic.ts`, `frontend/src/features/dev-console/modules/ingest/LiveIngest.tsx`.

Optional tasks done:

- **Easy 2, RAG process visualisation:** chat progress lines, Playground debug trace, vector map in Data sources.
- **Easy 3, source citations:** "Found in" source groups on every answer (`AnswerBubble.tsx`).
- **Easy 4, interactive help:** developer assistant (`backend/core/assistant/`, `frontend/src/features/dev-console/assistant/`) and follow-up suggestions on the chat page.
- **Medium 1, multi-model support:** 5 models from OpenAI, Anthropic and Google via OpenRouter, model and backup per use (`backend/core/llm/registry.py`).
- **Medium 2, real-time knowledge base updates:** upload and index from the console (`backend/api/routers/ingest_live.py`, `backend/core/ingest/live.py`).
- **Medium 3, prompt injection protection:** `backend/core/guards/` on questions and on every ingested chunk.
- **Medium 5, token usage and costs:** `backend/core/analytics/usage.py`, Overview Usage tab, Playground trace.
- **Medium 6, tool result visualisation:** results map on the chat page (`frontend/src/features/chat-page/graph/`).
- **Medium 10, logging and monitoring:** `backend/core/logs/`, Logs module.
- **Hard 1, hybrid search:** `backend/core/retrieval/fusion.py` (RRF), `search.py`.
- **Hard 2, A/B testing of RAG strategies:** simple RAG against the agent, run compare (`backend/core/eval/compare.py`, `frontend/src/features/dev-console/modules/evaluation/CompareTab.tsx`).
- **Hard 5, analytics dashboard:** `backend/core/analytics/`, Overview module.
- **Hard 7, RAG evaluation with RAGAs:** `backend/core/eval/ragas_metrics.py`, `retrieval_metrics.py`, `tool_metrics.py`, `runner.py`.

## Knowledge graph

`graphify-out/` holds a graphify graph of the repo: 5,825 nodes, 16,839 edges, 210 communities, from 558 files (`graphify-out/GRAPH_REPORT.md`, rebuilt 2026-10-28 from code only, no LLM cost). Above 5,000 nodes `graph.html` shows one node per community. `graphify-out/cache/` and its dated backup folders are git-ignored; the rest is tracked.

```bash
graphify update .                 # re-extract code files and update the graph (no LLM)
graphify query "how does chat retrieval work"   # walk the graph for a question
graphify god-nodes                # most connected nodes
```

Open `graphify-out/graph.html` in a browser to explore it.

## Tech stack

| Layer | What we use |
| --- | --- |
| Backend | Python 3.12+, FastAPI, uvicorn, Pydantic, uv |
| RAG and agent | LangChain (agents, loaders, `RecursiveCharacterTextSplitter`), LangGraph SQLite checkpointer |
| LLMs | OpenRouter (OpenAI-compatible API): GPT-5 mini, GPT-4.1 mini, Claude Haiku 5.5 and 4.5, Gemini 2.5 Flash; per-use model with a backup |
| Embeddings | `openai/text-embedding-3-small` via OpenRouter (1536 dimensions, unit length) |
| Vector store | Chroma (embedded, persistent in `data/db/chroma`), HNSW index |
| Keyword search | SQLite FTS5 (BM25) |
| Records, feedback, profiles, eval | SQLite (stdlib `sqlite3`) |
| Evaluation | RAGAs plus own retrieval and tool metrics |
| Frontend | React 19, React Router 7, TypeScript 6, Vite 8 |
| Tests and lint | pytest, ruff (backend); Vitest, oxlint (frontend) |

## Docs

- `docs/status.md`: status and handoff. Start here.
- `docs/architecture.md`: layers and working rules.
- `docs/rag-pipeline.md`: pipeline stages, inputs, storage.
- `docs/contract.md`: events between core and UI.
- Modules: `docs/ingest-module.md`, `docs/retrieval-module.md`, `docs/agent-module.md`, `docs/evaluation-module.md`, `docs/dev-assistant.md`.
- `docs/design-chat-page.md`, `docs/design-dev-console.md`: UI specs.
