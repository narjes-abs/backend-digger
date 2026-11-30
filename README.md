# Backend Digger

![Python](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white) ![FastAPI](https://img.shields.io/badge/FastAPI-API-009688?logo=fastapi&logoColor=white) ![LangChain](https://img.shields.io/badge/LangChain-agent-1C3C3C?logo=langchain&logoColor=white) ![Chroma](https://img.shields.io/badge/Chroma-vectors-FF6446) ![SQLite](https://img.shields.io/badge/SQLite-FTS5-003B57?logo=sqlite&logoColor=white) ![RAGAs](https://img.shields.io/badge/RAGAs-evaluation-5B3FD9) ![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white) ![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&logoColor=white) ![Vite](https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white) ![Cloud Run](https://img.shields.io/badge/Cloud_Run-backend-4285F4?logo=googlecloud&logoColor=white) ![Vercel](https://img.shields.io/badge/Vercel-frontend-000000?logo=vercel&logoColor=white)

![How it works](docs/images/how-it-works.png)

*The interactive map: open `docs/diagrams/views/how-it-works.html`, or the Diagrams page in the console.*

A RAG chatbot over backend API documentation. It answers which APIs a feature uses, who owns an API, and which APIs a new feature still needs. A developer feeds and tunes the knowledge base in a developer console; a user only asks questions on the chat page.

**Live demo:** [backend-digger.vercel.app](https://backend-digger.vercel.app) (sign-in with owner approval; the backend may need a few seconds to wake up).

```bash
export OPENROUTER_API_KEY=YOUR_API_KEY
./scripts/start.sh
```

The script checks for `uv` and Node 20.19+, installs both sides, saves the key for later runs, and runs the API on :8000 and the app on :5173 (console on :5173/dev). Ctrl+C stops both. Skip the first line to run on demo answers without a key.

**Load your docs.** Put the path to your folder in the first line, or keep `data/raw/sample` for the 14 made-up API docs that ship with the repo. Run it in a second terminal, from the repo root, while the app runs. Embeddings cost a few cents.

```bash
DOCS="$PWD/data/raw/sample"
cd backend && uv run python -m core.ingest "$DOCS" --root "$DOCS"
```

**Index for free.** Fake embeddings and a separate test store: indexing costs nothing and your real data is untouched. Chat answers still call the model.

```bash
RETRIEVAL_FAKE=1 ./scripts/start.sh
```

**Run the tests.**

```bash
(cd backend && uv run pytest && uv run ruff check .) && (cd frontend && npm test && npm run lint)
```

## Highlights

- **Corrective RAG (CRAG):** weak hits are dropped before the model sees them, and a rule-based answer check triggers one bounded retry on a separate CRAG model within a time budget.
- **Hybrid search with Reciprocal Rank Fusion:** Chroma vectors (HNSW) plus SQLite FTS5 BM25, merged with weighted RRF; every hit shows its rank contributions.
- **Query translation:** follow-ups are rewritten into standalone questions and complex questions are decomposed into up to 3 sub-queries.
- **Tool-calling agent:** a LangChain agent with 6 domain tools (search, find_api, who_owns, suggest_missing_api, list_sources, ask_llm) and a structured final answer.
- **RAGAs evaluation (LLM-as-a-judge):** a test set with expected tools, run comparison and quality trends, and a cost cap that stops a run.
- **Prompt-injection defence:** flagged chunks are quarantined at ingest, and the same scanner guards every question.
- **Model failover:** every LLM use has a backup model, with a cooldown circuit breaker and per-model token and cost accounting.
- **Near-duplicate cleanup and vector map:** chunks at cosine 0.97 or more are removed or merged without re-embedding; a PCA map shows chunks, duplicates and the query.
- **Production deploy:** FastAPI on Cloud Run, React on Vercel, Clerk sign-in with roles and owner approval, background jobs with progress.
- **Feedback capture:** thumbs up/down on every answer feeds the Overview analytics (not yet fed back into retrieval).

## Use

| Page | What it does |
| --- | --- |
| Chat | Ask a question; answer with sources, results map, follow-ups |
| Overview | Now, usage and cost, answer quality, API gaps |
| Data sources | Upload, follow ingest stages, failed files, re-index, vector map |
| Pipeline | Profiles: retrieval, agent, CRAG and model per use |
| Playground | Debug trace of one question; compare search modes |
| Evaluation | Test set, runs, compare runs, trends |
| Logs | Log lines per area, errors and fallbacks |
| Diagrams, Design system | System views; shared UI components |
| Assistant | Chat button on every console page (bottom right); knows the current page and the project docs |

## How it works

Ingest chunks files, scans them for prompt injection, embeds them and stores them in Chroma (vectors) and SQLite FTS5 (keywords). Chat checks and rewrites the question, then a LangChain agent calls up to 4 tools in one round. The tools run hybrid search (semantic plus BM25, merged with RRF). The model writes a structured answer, code checks it, and one corrective retry runs if the check fails. Every model call has a backup model. Models come through OpenRouter (GPT-5 mini, GPT-4.1 mini, Claude Haiku, Gemini Flash); embeddings use `text-embedding-3-small` (1536 dimensions). SQLite also holds records, feedback, profiles and eval runs.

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

Highlighted nodes call a chat model through OpenRouter. The interactive map of the same flow (click a block to open it) is the How it works tab in Diagrams, or open it on its own:

```bash
python3 -m webbrowser "file://$PWD/docs/diagrams/views/how-it-works.html"
```

## Vector search: HNSW, L2 and cosine

- **Store:** Chroma, embedded on disk (`data/db/chroma`, collection `chunks`), default HNSW index (16 neighbours, `ef` 100). Keywords live in SQLite FTS5; hybrid search merges both with RRF.
- **L2** is used only inside HNSW, to order the nearest chunks.
- **Cosine** drives every score and threshold: `cos = 1 - d / 2` in `backend/core/retrieval/search.py` (weak-match cutoff 0.30), plus duplicates (0.97) and links (0.55) on the vector map.
- **Why they agree:** the embeddings are unit length (0.9995 to 1.0006). If the embedding model changes, re-check this.

## Limits

- Files: `.txt`, `.md`, `.json`, `.tex`, `.pdf` (no scanned PDFs), 20 MB each. Questions up to 2000 characters.
- Every model call and embedding is paid (OpenRouter); eval runs stop at $2.
- Sign-in uses Clerk (email code, Google, Apple). New people request access and the owner approves them in the Clerk dashboard; set `publicMetadata.role` to `developer` for the console, otherwise they only chat.
- Questions and chunk text are sent to OpenRouter.

## Clerk keys (needed for sign-in)

Both keys come from your own Clerk app (dashboard > API keys). Never commit them.

1. Backend: add `CLERK_SECRET_KEY=sk_...` to `backend/.env`. Without it every protected route answers 401.
2. Frontend: add `VITE_CLERK_PUBLISHABLE_KEY=pk_...` to `frontend/.env.local`.
3. If the frontend runs on another origin, add it to `CORS_ORIGINS` in `backend/.env`.

## Troubleshooting

Stop the app with Ctrl+C first, then run the fix.

**"The assistant is not set up yet", or the chat only shows demo answers:** the key is missing. Run the two start lines at the top with your key.

**"Port 8000 (or 5173) is already in use":** an old run is still going.

```bash
lsof -ti tcp:8000,5173 | xargs kill
```

**API calls hang:** your network advertises IPv6 but does not route it.

```bash
FORCE_IPV4=1 ./scripts/start.sh
```

**"The AI service isn't responding":** the model and its backup both failed. Wait a minute and ask again, or pick another backup in Pipeline.

## Docs

- `docs/status.md`: status and handoff. Start here.
- `docs/architecture.md`, `docs/rag-pipeline.md`, `docs/contract.md`: layers, pipeline, events.
- Modules: `docs/ingest-module.md`, `retrieval-module.md`, `agent-module.md`, `evaluation-module.md`, `dev-assistant.md`.
