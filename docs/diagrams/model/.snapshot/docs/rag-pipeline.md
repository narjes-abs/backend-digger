# RAG pipeline: stages, inputs, storage, retrieval

Diagram versions were drawn in the chat; this file is the written source. Slice A means the first vertical slice
(`project-plan.md`, stage 3).

## Stage 1: raw data input (channels)

Every channel is a loader in `backend/core/ingest/loaders/`. All loaders return the same `Document` shape (text +
metadata: source, type, location), so nothing after the loader depends on the channel.

| Channel | Formats | When |
| --- | --- | --- |
| UI upload panel | json, latex, plain text, pdf (raw text input) | Slice A |
| API descriptions | Swagger / OpenAPI, Postman collections | Later slice |
| Example calls | curl examples in pdf or text | Later slice |
| Company code | Scrape git repos of existing apps | Later slice |

Slice A input is raw text only. The UI has an "add data" panel (`frontend/src/features/ingest-panel`): choose
files, see progress and errors per file. New channels are added by adding a loader, with no change elsewhere.

## Stage 2: chunks and embedding

Split each document into chunks (the strategy is chosen and tested in stage 5), keep metadata on every chunk. Embed
chunks with the embedding model through the OpenAI-compatible API. Embedding calls for many chunks run in
parallel (thread pool with a limit, to respect provider rate limits).

## Stage 3: storage layer (own folder, generic)

- Code: `backend/core/storage/`. Database files: `data/db/`. Never mixed.
- Two stores behind one interface: a vector store (semantic search, slice A) and a BM25 index (keyword search, slice B).
- The interface is generic CRUD and independent of the caller: `create / upsert`, `read (by id)`, `update`,
  `delete`, `query`, plus `batch` versions. It takes and returns plain data (ids, text, metadata, vectors), never
  knows about the agent, the UI or a particular source.
- Concurrency: many readers at once, writes serialised by a lock per store, batch writes allowed. Chroma's own
  thread-safety is **not verified yet**; check its documentation before relying on it, and keep the lock either
  way. The BM25 index is rebuilt or updated under the same write lock.
- Swapping a store (another vector DB) means a new class behind the same interface, nothing else changes.

## Stage 4: retrieval (semantic in slice A, hybrid in slice B)

Slice A: semantic search only (vector store). Slice B: add BM25 and merge, as below. The retrieval interface is the
same in both, so the agent and UI do not change.

BM25 (keywords) and semantic (vectors) searches run **in parallel**, then their results are merged with rank fusion
into one top-k list with sources. Why both: keyword search finds exact names (endpoint paths, error codes, ids)
that vector search can blur; vector search finds meaning when the words differ. Lives in `backend/core/retrieval/`.

## Stage 5: augmentation and generation

The LLM first decides whether it needs facts (slice A: always yes; slice B: a real tool call). Retrieved chunks are
added to the prompt (augmentation), the LLM answers from them, and the answer is sent with its sources.

## Notes from the owner

- Inputs will grow: swagger/postman, curl examples in pdf/text, git-repo scraping of company apps.
- First slice: raw text only (json, latex, text, pdf) through a UI panel.
- Retrieval ends up hybrid (BM25 + semantic): semantic first (slice A), BM25 added in slice B.
- Database and its files in a separate folder; CRUD methods generic and independent of how they are used; parallel
  and multi-threaded use considered.

## Open questions

- PDF text extraction library and how scanned PDFs are handled (out of scope for slice A?).
- LaTeX: keep the markup or strip it before chunking?
- JSON: which fields count as text (whole file, or chosen paths)?
- Merge method for hybrid (reciprocal rank fusion is the usual choice; confirm when building).
