# Handout: vector map in the Data sources panel

Status: uncommitted work in one worktree. Not yet checked on screen by the owner. The remaining work below was built on 2026-11-02 (see "Built 2026-11-02" at the end).

## What the owner gets

The Overview of **Data sources** (`/dev/ingest`) now has the vector map on real ingested chunks.

| Area | What it does |
|---|---|
| Map | One small dot per chunk, scaled with zoom, coloured by folder, folder names at cluster centres, hover card, click for details |
| Zoom | Scroll, double-click, drag to pan, Shift+drag for a zoom box. Zoom buttons and a legend |
| Left filter | Type, Category and Status chips, plus a "hide healthy" switch |
| Status chips | Independent on/off switches: switching one off hides only that status |
| Statuses | failed (hollow red), flagged (amber), near-duplicate (pink), healthy (folder colour) |
| New dots | Same pulse ring as the old map when a run adds chunks |
| Duplicate list | Scrolling list, short names, 100 % matches first, a checkbox per row, Select all, Apply suggested |
| Apply suggested | Remove for 100 % rows, Merge for rows below 100 % |
| Merge | Keeps both texts in one document. Dry run first, then confirm with expected counts. Original files stay untouched |
| Numbers | Overview tiles and report reload after a remove, merge or finished run |
| Sign-in | "Back to sign in" button on the access-pending screen |

## Rules behind the numbers

- Status priority: failed, then flagged, then near-duplicate, then healthy.
- Near-duplicate means cosine >= 0.97 to a chunk of **another** document. The map status line counts every such chunk (both copies, pink dots).
- One duplicates row is one thing to clean up: a whole duplicate document, or one **extra copy** of a chunk (the copy indexed first stays; an exact copy is removed, a close one is merged into it). A chunk with 3 copies is 2 rows, not 3 pairs.
- `GET /vectors/map` lists only pairs across different documents (up to 20 per chunk), so the list never misses a copy of a chunk that stays. After Apply a few rows can still appear, because a merge changes the kept chunk's vector.
- The tile "Duplicate pairs to clean up", the list heading, the Docs / Chunks / All switch and "Apply suggested" (everything ticked) are the same count. Chunks with a near-copy = extra copies (rows) + copies that stay.
- Flagged chunks are held out of the index by the safety scan, so they have no vector and no dot.
- Many identical chunks across files (for example one API vendor repeating shared schemas) are real exact copies, not an ingestion bug.

## Backend changes

| Change | Where |
|---|---|
| `GET /vectors/map` returns `chunk_index` per point | `core/retrieval/projection.py` |
| `GET /ingest/flags` lists current flags (latest chunking run per file) | `api/app.py`, `core/ingest/feeds.py` |
| `POST /ingest/documents/merge` (dry run and confirm) | `api/routers/ingest_live.py`, `core/ingest/merge.py` |
| Map cache cleared after remove and merge | `VectorProjector.invalidate()` |

## Frontend changes

- `design-system/data`: `ScatterMap`, `scatter-logic`, `ScatterFilterPanel`; `Switch` and `AccessPending` rows in the design-system README.
- `features/dev-console/modules/ingest`: `LiveIngest`, `map/` (`MapDiagram`, `to-scatter`, `DuplicateList`, `FlaggedList`, `MergeDialog`, `ApplyDialog`).
- `features/dev-console/data-changed.ts`: one signal so every page reloads after a data change.

## Removed

Graph demo, the separate Sources map page, the old vector canvas and its helpers, map variants A to D.

## How to run it

1. Start the backend with the project virtualenv: `uvicorn api.app:app --reload --reload-dir api --reload-dir core` from `backend/`.
2. Start the frontend: `npm run dev` from `frontend/`.
3. Sign in as a developer and open `/dev/ingest`.

## Checks run

Type check clean, 736 frontend tests and the touched backend tests pass. On-screen check pending.

## Open decisions

- Exact copies across files: remove at ingest (recommended), merge at search time, or leave.
- Type and Category chips: keep isolate behaviour or make them independent switches.
- "Ask a question" box removed from the old page: restore or leave out.
- Better positions with UMAP instead of PCA.

## Where the work stands

- Nothing is committed or pushed. It sits in a git worktree on branch `worktree-agent-aaa702ebd6eb65918`; `main` and the live site do not have it.
- Not checked on screen: the browser pane was signed out and sign-in is the owner's step.
- Merging duplicates changes data. Do not run it on the live site until the owner has tried it locally.

## Remaining work (planned, no code changed yet)

Rule: present the plan and wait for the owner's yes before building. About 40 minutes, about 15 files, no sub-agents, no cost beyond tokens.

### 1. Remove demo and mock data

- Offline mock: `MockIngest.tsx` is shown when the backend is offline. `DevConsole.tsx` shows "DEMO DATA" and a "Reset demo data" button. `map-demo/synthetic-map.ts` is the fake map data.
- Delete `MockIngest.tsx`, the `map-demo/` folder (demo page and `synthetic-map`) and the "Reset demo data" button.
- Offline shows only the "Backend offline" screen, with no fake data.
- Leave the mock fallbacks in Overview and Answers alone, because the chat page tests use them.

### 2. Flagged chip shows the chunks

Today a flagged list panel exists, but only a note says the chunks are "held out" and have no dot. Held-out chunks have no vector, so they have no position on the map.

- **A (recommended).** Each flagged chunk gets a real dot, placed at the position of a neighbour chunk from the same file, drawn amber and slightly offset. Nothing is added to the search index.
- **B.** Keep the list only and remove the "held out" note.

### 3. Flagged actions

- Each flagged row gets Release (put it into the index anyway) and Delete (drop the chunk).
- A "Select all flagged" box.
- The owner may want other actions (see question 4).

### 4. "Just select the duplicate chunks"

Read as: Select all picks only duplicate rows. Not confirmed (see question 3).

### 5. End-to-end check

After the build, run every action against the real backend with API calls and tests. The on-screen clicks need the owner signed in.

## Questions for the owner

1. Start the plan? Example answer: "yes, A, delete mock too".
2. Flagged dots: A or B? Example: "A".
3. "Just select the duplicate chunks" means: (a) Select all ticks only duplicate rows, or (b) the list shows only duplicates and flagged moves to its own list? Example: "a".
4. Flagged actions: Release and Delete, or something else? Example: "Release and Delete".

The four "Open decisions" above (exact copies, chips behaviour, "Ask a question" box, UMAP) also still stand.

## Built 2026-11-02

The owner said "yes" to the plan and went to sleep; the defaults were used for the unanswered questions (2 = A, 3 = a, 4 = Release and Delete).

- Mock and demo data removed: `MockIngest.tsx`, `map-demo/`, the Reset demo data button and its `/dev/map-demo` route. Offline shows only the Backend offline screen.
- Flagged chunks have amber stand-in dots (A): beside the nearest-numbered indexed chunk of the same file. A file with no indexed chunk gets none and stays in the list. Clicking a dot opens its flag detail.
- Flagged list: Release and Delete per row, Select all, "Release selected" and "Delete selected", each after a confirm. Backend: `POST /ingest/flags/release` and `/ingest/flags/delete` (`core/ingest/flags.py`).
- Question 3 (a): the duplicate list already holds duplicates only, and flagged chunks have their own list with its own Select all, so each Select all ticks only its own kind.
- Checks: frontend type check clean, 738 frontend tests pass, 991 backend tests pass, including an upload then release then delete run through the real routes. On-screen click check is still the owner's step (sign in, open `/dev/ingest`).
- Release writes to the index: try it locally before the live site.

## Built 2026-11-02 (duplicates list)

- One "Duplicates" list for documents and chunk pairs, with an All / Documents / Chunks filter, Select all and Apply suggested. Chunk pairs of a document already listed as a whole-document duplicate are left out of the list.
- Two actions for every row, whatever its kind: an exact copy (100%) is removed and one copy stays; a close copy (below 100%) is merged. For chunks the copy indexed first stays and a merge puts both texts into it (mean of the two vectors, no embedding call).
- Backend: `POST /ingest/chunks/dedupe` (`core/ingest/dedupe.py`): preview first, then a run that must echo the preview's count. It refuses while a run is active and clears the saved map.
- Checks: 746 frontend tests and 998 backend tests pass, including an upload then preview then remove run through the real route. The live click-through is the owner's step.
- Background job: Apply suggested and Remove duplicate no longer wait on the page. The selection is sent as one job (`POST /ingest/dedupe-jobs`, answered at once with a job id); a single background worker runs the items in order, one after another, and the page polls `GET /ingest/dedupe-jobs/{id}` about every 5 seconds. Only one duplicates job runs at a time (a second one is refused with the id of the running one), and `GET /ingest/dedupe-jobs/active` lets a reloaded page find it again.
- A job counts single actions (a document removal or merge is one, a chunk item is one per pair) and reports done, failed and left, the documents and chunks removed so far, and a failure list with a label and message per failed item. A failed item never stops the rest. For chunk items the confirmed count is a ceiling: earlier items may already have removed some copies, so fewer is fine, more fails the item. The last 5 finished jobs stay readable in memory; a backend restart forgets them.
