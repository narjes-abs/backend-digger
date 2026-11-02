# Remove a source everywhere

A developer can remove one whole **source** (a folder chip of the Data sources map, e.g. `paypal`) from the system, as if it had
never been ingested. Developer console only. The removal cannot be undone; re-ingesting the folder starts clean.

## What a source is
The chips of the "Sources" box group chunks by **folder**: the first path segment of the document's `source` (path relative to
the ingest root, e.g. `paypal/x.json` -> `paypal`). A file with no folder belongs to the group **`top-level files`**
(`TOP_LEVEL`). Same rule on both sides: backend `folder_of(source)` in `core/ingest/remove_folder.py`, frontend `folderOf()` in
`modules/ingest/map/to-scatter.ts` (strip leading `/`; first segment when a `/` follows at index > 0, else `top-level files`).
This is not the run name of `core/ingest/catalog.py` ("Uploaded files").

## Shared job interface (`core/jobs.py`)
A small, generic background-job registry. Any long job (this removal, the duplicates queue of another thread) can use it.

```
Job: id, kind, status ("running" | "done" | "failed"), done, total, message, result (dict|None), error (str|None), started_at, updated_at
JobRegistry.submit(kind, fn) -> Job        # fn(progress) runs in a daemon thread; progress(done, total, message="") updates the job
JobRegistry.get(id) -> Job | None
```
`GET /jobs/{id}` returns the job as JSON (404 when unknown, e.g. after a restart; the removal is repeatable, so run it again).
The registry lives on `app.state.jobs`. A crash in `fn` sets status `failed` with a readable `error`.

## Endpoints (all under `/ingest`, developer console)
- `GET /ingest/folders/removal-preview?name=<folder>` -> counts of exactly what would go:
  `{name, documents, chunks, keyword_rows, flags, errors, raw_files, failed_folders, runs, runs_shrunk, testset_questions, indexing: [file...], blocked: bool}`.
  `runs` is the number of run rows that go whole, `runs_shrunk` the number of shared runs that lose the folder's share of their totals.
  `blocked` is true while a file of the folder is being indexed (live run or a running run in the records). 404 when the folder has nothing.
- `POST /ingest/folders/remove` body `{name, confirm_name, expected: {documents, chunks}}` -> `202 {job_id}`.
  `422` when `confirm_name != name`; `409` when the counts differ from `expected` (changed since the preview), when a file of the
  folder is being indexed, or when a removal of that folder already runs. While it runs, upload and re-index into that folder answer `409`.
- `GET /jobs/{id}` -> job (see above). Progress `done/total` counts documents removed; `message` names the step.

## What is removed (each store), and what is left
Removed: `documents`, `ingest_stages`, `ingest_errors`, `ingest_flags` rows of the folder's files; `ingest_runs` rows left with no
document and no other rows; the totals of runs shared with other folders are lowered (below); Chroma chunks (by `doc_id`, plus chunks whose metadata `source` is in the folder but have no record);
keyword index rows; raw originals `data/raw/<run>/<safe name>` in every run folder; quarantine folders `data/failed/<run>/<safe name>/`;
staged upload copies; the saved map file and the in-memory map (duplicate suggestions and flagged-chunk map are computed from it).
Left on purpose: logs (audit trail), chat history and feedback, evaluation runs and test sets (the preview warns how many test
questions name the folder, by path or by bare file name; a same-named file of another folder is a false positive, which only
costs the warning), `profiles.sqlite` (settings only: `values_json` of schema keys, no source references), and
`deploy-seed/` (a snapshot: rebuild with `scripts/make-deploy-seed.sh` after a removal).

## Shared runs (a run over several folders)
A normal command-line run covers a whole corpus root, so one run row holds the files of many folders. After the removal that row
must read as if the run had never seen the folder: console "Run progress", Feeds and the Overview "last run" read `files`, `chunks`
and `failed` from it. The folder's share, from how `run_ingest` writes the row (files = every collected file, chunks = chunks written
by files that changed, failed = files that failed):

- `files`: distinct files of the folder with a stage row in the run, plus its documents whose `last_run_id` is the run (unchanged
  files count too: they leave stage rows).
- `chunks`: per file, the `writing_vectors` count of its stage rows when it reached `saving` and was not `unchanged`; the document's
  chunk count only for a file with no stage rows. Not the document's current count, which a later re-index or merge has changed.
- `failed`: distinct files of the folder with an error row in the run.

Subtracted from the row, never below 0. Only a `done` run has chunks and failed written, so only those shrink; a run that stopped
keeps its 0s and loses only `files`; a `running` run is left alone. A run left with nothing but the folder is deleted instead.

## Order and safety
Idempotent. Documents are marked `failed / delete_incomplete` first and deleted last, so a stop half way leaves a visible removal
that running again finishes (the second run finds only what is left). For each run, the shrink (or deletion) of the run row, the
deletion of the folder's stage/error/flag rows of that run and clearing `last_run_id` of its documents are one SQLite transaction
(`SQLiteRecordStore.remove_run_share`): a stop leaves the run untouched or finished, and the next plan finds nothing left to take
off it, so the totals are never subtracted twice. Each document is deleted under its document lock.
A CLI ingest in another process is detected only through a `running` run in the records.

## UI
Each chip of the Sources box gets a small remove control. It opens a type-the-name dialog that shows the preview counts and says it
cannot be undone, then a progress view that polls `GET /jobs/{id}`; the lists and map refresh about every 5 seconds while it runs.
New design-system parts: `TypeToConfirmDialog`, `ProgressBar`, chip action on `SwatchList` and `ScatterMap` (`onRemoveGroup`).
