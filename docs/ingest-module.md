# Ingest module and logging: build spec (slice A)

Status: built and run for real (2026-10-22): 13 sample files -> 31 chunks in Chroma, 1 expected failure
(`broken.json`, parse_failed), 134 tests (second build: metadata, junk filter, injection scan, quarantine, keyword index). Run: `cd backend && uv run python -m core.ingest ../data/raw/sample --root ../data/raw/sample`
(`--fake-embeddings` for a free test run, with its own `keywords_fake.sqlite`; `--force` re-indexes unchanged files). Set `FORCE_IPV4=1` in `.env` if API calls hang (IPv6 advertised but not routed). Source of truth for file names. Pipeline background: `rag-pipeline.md`; event shapes:
`contract.md` ("How the add-data panel shows progress").

## Rules

- **LangChain first.** Use LangChain building blocks wherever one exists: loaders (`langchain_community`), text
  splitter (`langchain_text_splitters`), embeddings (`langchain_openai.OpenAIEmbeddings` pointed at OpenRouter),
  vector store (`langchain_chroma.Chroma`). Own code only for glue, records, logging and events. Check current
  LangChain docs (context7) before using an API.
- Everything moves as LangChain `Document` objects (text + metadata) from loader to vector store.
- Settings only from `core/config.py`; event shapes only from `core/contracts/ingest_events.py`.
- Tests with pytest, test-first, with a fake embedder (no API calls, no cost) and temporary folders.
- No personal data, absolute home paths or secrets in any file or log line.

## Databases

| Store | Tech | Files |
| --- | --- | --- |
| Vectors (chunk text, embedding, metadata) | Chroma via `langchain_chroma.Chroma`, persistent | `data/db/chroma/` |
| Records (documents, ingest runs, stage progress, errors) | SQLite (stdlib `sqlite3`) | `data/db/records.sqlite` |
| Keywords (exact identifiers) | SQLite FTS5 (BM25 ranking), `core/storage/keyword_store.py` | `data/db/keywords.sqlite` |

Both stores sit behind generic CRUD (create/upsert, read, update, delete, query, batch) with a write lock; they know
nothing about their callers.

## File map

```
backend/
  core/
    config.py                      settings from .env (done)
    contracts/ingest_events.py     IngestProgress, IngestError, IngestDone, IngestEvent (done)
    logs/
      __init__.py                  exports get_logger
      area_logger.py               get_logger(area) -> logger writing data/logs/<area>.log
      log_format.py                line formatter: 2026-10-15T10:42:00.000Z INFO  [ingest] message key=value
      redact.py                    removes secrets (API keys, bearer tokens) from any log line
    storage/
      __init__.py                  exports the stores and the interface
      store_interface.py           generic CRUD protocol (create, read, update, delete, query, batch_*)
      vector_store.py              ChromaVectorStore: wraps langchain_chroma.Chroma, write lock
      record_store.py              SQLiteRecordStore: tables documents, ingest_runs, ingest_stages, ingest_errors, ingest_flags (schema v2)
      keyword_store.py             SQLiteKeywordStore: FTS5 + bm25(); upsert, delete_where(doc_id=), search, count
    guards/
      injection_scan.py            scan_text(text) -> list[Finding(rule, excerpt)]; RULES documents each rule
    ingest/
      __init__.py                  exports run_ingest
      __main__.py                  CLI: uv run python -m core.ingest <folder or files>
      loaders/
        __init__.py                load_file(path) -> list[Document]; picks a loader by extension
        text_loader.py             .txt, .md  (LangChain TextLoader)
        json_loader.py             .json      (all string fields, field path kept in metadata)
        latex_loader.py            .tex       (markup stripped, section titles kept)
        pdf_loader.py              .pdf       (LangChain PyPDFLoader; no text -> error code pdf_no_text)
      chunker.py                   split_documents / split_with_stats (RecursiveCharacterTextSplitter; drops chunks < MIN_CHUNK_CHARS)
      metadata.py                  extract_api_metadata(doc) -> dict (method, path, api_key, team, status, ...)
      quarantine.py                save_failed(...) / save_flagged(...) -> data/failed/<run>/<file>/
      raw_store.py                 save_raw(...) -> data/raw/<run>/<safe name> (original of every ingested file)
      feeds.py                     list_feeds(records, limit, offset, files_limit) -> one feed per run (GET /ingest/feeds)
      embedder.py                  make_embeddings() -> OpenAIEmbeddings on OpenRouter; batching + thread pool
      pipeline.py                  run_ingest(paths) -> Iterator[IngestEvent]; one bad file never stops the rest
  tests/
    conftest.py                    temp data dir, fake embedder fixture
    test_logs.py
    test_storage_vector.py
    test_storage_records.py
    test_loaders.py
    test_chunker.py
    test_metadata.py
    test_injection_scan.py
    test_quarantine.py
    test_storage_keywords.py
    test_pipeline.py
    fixtures/ingest/               tiny sample files per format + one broken file per format
data/
  raw/sample/                      ~12 made-up online-shop API documents (inputs, not UI mocks)
  db/                              database files (git-ignored)
  logs/                            log files (git-ignored)
  raw/<run_id>/                    originals of ingested files, one folder per run (git-ignored; raw/sample/ = inputs)
  failed/                          failed and flagged files per run (git-ignored)
```

## Metadata on every chunk

`doc_id`, `source` (file name relative to the ingest root), `type` (txt, md, json, tex, pdf), `location` (page,
section or JSON path), `chunk_index`, `run_id`, `indexed_at` (ISO UTC).

Plus, only when the content shows them (see "Metadata from content"): `method`, `path`, `api_key`, `team`, `status`,
`platforms`, `tags`, `apis_mentioned`.

## Metadata from content

`core/ingest/metadata.py` reads each chunk after chunking; nothing is hand-tagged and a missing fact means the key is
absent. Sources: JSON node paths (`paths./v2/x.post`) and fields (`x-team`, `deprecated`, `tags`, `x-platforms`),
Postman `request.method` + `request.url.raw`, and text lines such as "Owner team: X", "Platforms: web, mobile" and the
word "deprecated". A chunk holding several APIs gets no `api_key`/`method`. `apis_mentioned` lists every
`METHOD /path` found in the text (plus the structured APIs). Chroma takes scalar metadata only, so lists are joined
with "," without spaces (`tags="refunds,payments"`). Metadata is per chunk: a team named in line 3 of a file is not
copied to the file's later chunks.

## Failed and flagged files

Nothing is dropped silently. Short chunks (under `MIN_CHUNK_CHARS`, default 40) are skipped and counted in the
chunking message ("2 chunks, 1 skipped as too short"). Every chunk goes through `core/guards/injection_scan.py`
(rules: instruction override, chat-role markup, hidden unicode, data exfiltration, long base64); flagged chunks are not
embedded or indexed, the rest of the file is. If all chunks of a file are flagged the file fails with `flagged_content`.

For every failed file, and for every file with flagged chunks, `data/failed/<run_id>/<safe name>/` (`FAILED_DIR`,
git-ignored) holds `original.<ext>` plus `error.json` (code, stage, message, run_id, at, traceback) or `flagged.json`
(chunk_index, location, rule, excerpt). Paths in these files are relative; home folders are replaced by `~`.
Records: table `ingest_flags` (run_id, file, chunk_index, location, rule, excerpt, at) and column
`ingest_errors.failed_dir` (relative to the data dir). Failure log lines carry `failed_dir=`; progress messages say
"1 chunk flagged, see data/failed/...". Databases from schema version 1 are migrated when opened (version 2).

## Raw store and feeds

**Raw store.** A file that is ingested successfully (including one with some flagged chunks) is copied to
`<RAW_DIR>/<run_id>/<safe name>` (`RAW_DIR`, default `data/raw`, git-ignored) by `core/ingest/raw_store.py`. The safe
name is the quarantine one (`quarantine.safe_name`: relative path, "/" -> "__", unusual characters -> "_"), and the
file keeps its extension. The name is one per source: a name that needed any change also carries `~<doc id>` before the
extension (`my doc.md` -> `my_doc~<id>.md`), so `My Notes.md` and `My_Notes.md`, or `a/b.md` and `a__b.md`, no longer
share a file. A plain name (`orders.md`) is unchanged. Files and folders written by older versions under the lossy
name stay readable: lookups try the current name, then the old one. Failed files are not copied here (they stay in `data/failed/`); unchanged files that are
skipped get no new copy (the earlier run keeps it). A failed copy is logged as a warning and never fails the file.
There is no extra column: the location is derived from run id + name, and shown as `raw_path` only if the file exists.

**Category.** Every feed and every file in a feed carries `category`. Only `"file"` exists now (txt/md, json, tex,
pdf); URL, git, swagger and postman categories can be added later without changing the API shape.

**`GET /ingest/flags`** (developer, read-only): the chunks the safety scan flagged and held out of the index, as `[{file, chunk_index, location, rule, excerpt, run_id}]`, only from each file's latest chunking run (a later re-ingest replaces older flags; an `unchanged` skip does not). Built by `current_flags` in `core/ingest/feeds.py`.

**`GET /ingest/feeds?limit=20&offset=0&files_limit=50`**: one feed per ingest run, newest first (`limit` 1-200,
`offset` >= 0, `files_limit` 1-1000 files per feed; `files_count` is always the full number so the UI can offer "load
more" by asking again with a larger `files_limit`). Files are sorted failed, flagged, indexed, then by name.

```json
[
  {
    "run_id": "3f9c1a2b7d10", "category": "file", "name": "Uploaded files",
    "started_at": "2026-10-22T10:42:00.000Z", "status": "done",
    "files_count": 3, "chunks": 5, "failed": 1,
    "files": [
      {"name": "broken.json", "category": "file", "status": "failed", "chunks": 0,
       "error": {"stage": "loading", "code": "parse_failed", "message": "invalid JSON"},
       "raw_path": null, "failed_dir": "failed/3f9c1a2b7d10/broken.json", "log_line": 12},
      {"name": "notes.md", "category": "file", "status": "flagged", "chunks": 2, "error": null,
       "raw_path": "raw/3f9c1a2b7d10/notes.md", "failed_dir": "failed/3f9c1a2b7d10/notes.md", "log_line": 15},
      {"name": "orders.md", "category": "file", "status": "indexed", "chunks": 3, "error": null,
       "raw_path": "raw/3f9c1a2b7d10/orders.md", "failed_dir": null, "log_line": 9}
    ]
  }
]
```

`status` is `indexed`, `failed` or `flagged` (indexed, but some chunks were held back by the injection scan).
`raw_path` and `failed_dir` are relative to the data dir and open with `GET /ingest/raw/file?path=` and
`GET /ingest/failed/file?path=` (a folder path is not a file: list its files with `GET /ingest/failed`). Both file
endpoints answer 404 for anything that does not resolve to a file inside their own folder (`../`, absolute paths, the
other folder); `.html`, `.htm`, `.svg` and `.xml` are sent as `application/octet-stream`, and every response has
`X-Content-Type-Options: nosniff`. `log_line` is the 1-based line of the file's `file failed` / `file done` entry
(`run_id=<id> file=<name> `) in `data/logs/ingest.log`, or `null` if it is not there (log rotated away, or the file was
unchanged and skipped). Built in `core/ingest/feeds.py` from `ingest_runs`, `ingest_stages`, `ingest_errors`,
`ingest_flags`.

## Logs

- One file per area in `data/logs/<area>.log`; areas: ingest, retrieval, agent, api, guards.
- Line format equals `mocks/logs/*.log`, so the developer console reads real files unchanged.
- Rotation 5 MB x 3 files; thread-safe; every line passes `redact.py`.
- Ingest writes: run start/end, file + stage with ms, errors with code, embedding batches with token counts.

## Error codes

`unsupported_type`, `empty_file`, `parse_failed`, `pdf_no_text`, `pdf_encrypted`, `embedding_failed`,
`write_failed`, `flagged_content`, `unexpected` (any other crash while a file was processed; the message names the exception type).

## Live endpoints (`backend/api/routers/ingest_live.py`)

Logic lives in `core/ingest/live.py` (background runs, event replay) and `core/ingest/catalog.py` (documents, sources,
originals, removal).

- `POST /ingest/upload` (multipart `files`: json, md, txt, tex, pdf; `MAX_UPLOAD_MB`, default 20 per file): 202 with
  `{run_id, files}`. Bad type, duplicate name, no files -> 422; too large -> 413. File names are reduced to the bare
  name. The run starts in a background thread; the staging folder is removed afterwards (originals stay in `data/raw`).
  Cross-site writes are refused (`api/origin_guard.py`): a `POST`/`PUT`/`DELETE` under `/ingest` or `/eval` whose
  `Origin` header is present and not in `CORS_ORIGINS` gets 403. The upload also needs `X-Requested-With: backend-digger`
  when an `Origin` is sent, so a browser preflights it (the front end sends it). Requests without `Origin` (curl, scripts) pass.
- `GET /ingest/runs/{run_id}/events`: SSE, one `{v, session_id, seq, type, data}` JSON per `data:` line, from the start
  of the run; ends after `ingest_done`. A run this process does not know is rebuilt from the records (404 if unknown;
  a run left `running` by a restart ends with an `interrupted` error).
- `GET /ingest/sources`: per source (documents grouped by the run name): kind, documents, chunks, failed, stale_docs,
  last_indexed, status (indexing, failed, stale, indexed). Stale = indexed more than `STALE_DAYS` (7) ago.
- `GET /ingest/documents?status=`: id, name, source, chunks, status, updated_at, error.
- `POST /ingest/reindex` `{doc_ids?, files?, force?}` (nothing selected = all): re-runs the kept originals under the
  same names; one run per source; answers `{run_id, run_ids, files, skipped}`. The copy staged is the one whose hash
  matches the indexed version; a failed document is retried from its quarantined (failed) copy, not an older raw one.
- `DELETE /ingest/documents/{doc_id}`: removes vectors, keyword rows and the record; originals stay. The record is
  marked `failed` / `delete_incomplete` first and removed last, so a failure half way leaves a document that can be deleted again.

**Write order and failures.** A (re-)index writes the new chunks first (record marked `indexing`), then deletes the
document's stale chunks, then saves the record as `indexed`. If a write fails, both stores are cleared of that document
and the record becomes `failed` with `chunks=0` and no hash (so a retry is never skipped as unchanged). A run that dies
in between leaves the record `indexing`; at startup `fail_stale_runs` marks it `failed` / `interrupted`.

## Feed mock (`backend/mockgen/`, `backend/api/routers/mockgen.py`)

Generates a messy, fake documentation corpus plus an expectations file, to feed the importer and measure retrieval.
Output lands in `data/mock/<YYYYmmdd-HHMMSS>/` (git-ignored; under `DATA_DIR`).

- **Prompt:** one `prompts/*.md` file is picked at random per run (`messy-corpus.md` is the owner's prompt, verbatim).
  It is the system prompt; each call adds a per-run instruction (formats, defect cases, file names).
- **LLM:** the app's OpenRouter chat model (`core/agent/model.py`), one call per team (6, in parallel, 1 retry on a bad
  reply), reply `{"files":[{name, content, apis}]}`. Every generated `.json`/`.yaml` is parsed; if one is invalid the
  team's call is repeated once, and a file still invalid is kept but listed in EXPECTED/manifest as an unintended
  defect (`invalid_json`/`invalid_yaml`, "model output invalid, not injected"), left out of the API count and never
  used as the source of a file-level defect. Injectable: `generate(chance, llm=fn(system, instruction) -> str)`.
- **Formats:** at least 4 of json, txt, tex, md, pdf, swagger yaml, swagger json, postman v2.1 per run, 6-12 files.
  PDFs are written by a small built-in writer (`pdf.py`). `.yaml` files are written but the importer skips them.
- **`buggy_chance` (0-100):** each defect case is rolled independently. Content defects (conflicts, deprecation,
  naming drift, missing pieces, fake PII/keys, prompt-injection text, ...) are requested from the LLM, unlabelled.
  File-level defects are made in Python as extra files derived from generated ones, and verified before they count:
  truncated JSON, empty file, wrong encoding (latin-1 / utf-16), invalid YAML, corrupt PDF (bad xref), exact
  duplicate, near-duplicate, tiny fragment. 0 = clean corpus, 100 = every case that has a matching file.
- **`EXPECTED.txt` + `manifest.json`:** files per format, distinct APIs (method + path; swagger and postman are parsed,
  other files use the LLM's manifest; defect copies are left out), duplicates (exact: by bytes, near), file defects by
  type, content defects requested (not verifiable), and the files the importer skips (unsupported extension).
- **Endpoints:** `POST /ingest/mock` `{buggy_chance}` (0-100, else 422) -> `{folder, prompt, files: [{name, kind,
  supported}], expected, counts}` (takes 1-3 minutes; 502 when no team returned usable files). `GET /ingest/mock/file
  ?folder=<timestamp>&name=<file>` -> raw bytes; the folder must match the timestamp pattern and the name must be a plain
  file name (422 otherwise, 404 when missing). `supported` = the extension is in `LOADERS`.
