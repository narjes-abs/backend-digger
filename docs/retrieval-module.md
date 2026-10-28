# Retrieval module: build spec (slice A + hybrid)

Status: built (2026-10-22): `core/retrieval/` (semantic, keyword, hybrid with own RRF in `fusion.py` because LangChain's EnsembleRetriever returns no per-mode rank contributions), thin FastAPI in `backend/api/app.py` (`POST /retrieval/search`, `GET /retrieval/config`, `GET /ingest/runs`, `GET /ingest/failed`, `GET /ingest/failed/file`, `GET /health`; `RETRIEVAL_FAKE=1` for fake embeddings and `*_fake` stores). Tests: `test_fusion.py`, `test_retrieval.py`, `test_api.py`. Scores, weak matches and exact boost: see the last section. Not yet wired to the console.

## Modes

| Mode | How | Good at |
| --- | --- | --- |
| `semantic` | Chroma similarity search (`ChromaVectorStore`) | Questions in plain words |
| `keyword` | SQLite FTS5 with BM25 (`SQLiteKeywordStore`) | Exact identifiers: paths, error codes, names |
| `hybrid` | Both in parallel, merged with reciprocal rank fusion (weight for semantic vs keyword, k=60) | Mixed questions; default |

Optional metadata filters on every mode: `method`, `path`, `team`, `status`, `platforms`, `type`, `source`.

## Output (what the UI and the agent get)

One `SearchReport` per query: per enabled mode the ranked hits (chunk id, source, location, snippet, metadata, raw
score, normalised score 0-1, rank), the fused list with each hit's contribution per mode, overlap between modes, time
per mode in ms. Logged to `data/logs/retrieval.log`.

## File map

```
backend/core/retrieval/
  __init__.py            exports search, SearchReport, SearchMode
  modes.py               SearchMode enum, defaults from settings (RETRIEVAL_MODES, RETRIEVAL_K, FUSION_WEIGHT)
  semantic.py            semantic_search(query, k, filters)
  keyword.py             keyword_search(query, k, filters)
  fusion.py              reciprocal_rank_fusion(ranked_lists, weights, k=60) (pure, unit-tested)
  search.py              search(query, modes, k, filters) -> SearchReport; runs modes in parallel
backend/api/
  app.py                 thin FastAPI: POST /retrieval/search, GET /ingest/runs, GET /ingest/failed (+ file links)
backend/tests/
  test_fusion.py, test_retrieval.py, test_api.py
```

## Console

Playground mode **Custom** (formerly Test lab > Search compare): question box, mode toggles (hybrid on by default), summary row (hits per mode,
overlap, fastest, which mode found the expected API first when known), 3 columns with score bars, details folded.
Data sources: list of failed and flagged files with "Open" (original + error.json).

## Scores, weak matches, exact API boost (added 2026-10-22)

- **Scores are absolute (0-1), `raw_score` is kept.** semantic: cosine similarity. Chroma's default `l2` space returns the
  *squared* L2 distance, so for unit-length embeddings `cos = 1 - d / 2` (checked against numpy cosine on the real
  index: 0.5413 vs 0.5411). keyword: raw (-bm25) / best raw in the list. hybrid: fused RRF / maximum possible RRF
  (rank 1 in every mode; weights sum to 1, so `1/61`).
- **`MIN_SIMILARITY` (default 0.30).** Real index, semantic cosine: "refund with a saved card" top 5 = 0.54, 0.53, 0.52,
  0.51, 0.50; "E-4012" (not in the corpus) top 5 = 0.22, 0.21, 0.21, 0.20, 0.20. 0.30 sits in the gap. Semantic hits
  below it stay in the list with `weak: true`; hybrid and `overlap` ignore them; `summary.no_good_match` is true when
  no mode has a non-weak hit.
- **Exact API boost.** A query holding `METHOD /path` or `/path` puts chunks whose metadata `api_key` (method given) or
  `path` equals it first in keyword and hybrid, with `exact_match: true` (fetched by metadata, so they appear even
  below the BM25 cut).
