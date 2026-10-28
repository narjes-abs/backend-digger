# Architecture review (wrap-up steps 1 and 2)

Read-only analysis. Nothing was changed in code. Rules checked: `docs/architecture.md`.

## Step 1: layer map (does the code follow `docs/architecture.md`?)

Method: import and reference scans over `backend/core`, `backend/api`, `frontend/src` (grep, then reading each hit).

### Verdict

Core stays free of web code and of the API package. The API is thin in most routers, with four spots of real logic. The UI reaches the backend only through the contract in `frontend/src/api` for chat, but the developer console has five bypasses. Nine breaks in total, none of them blocking.

### Holds (checked, no hit)

- `backend/core` imports no `fastapi`, `starlette`, `uvicorn`, `backend.api` or `HTTPException`/`StreamingResponse`.
- `backend/core` never imports `mocks/` or tests.
- `backend/api` imports only from `core` (no reverse edge). `backend/core` reads env only in `config.py` plus three flags (see B7).
- `frontend` never imports backend code. `frontend/src/api` is the only place that imports `mocks/` JSON (except B4).

### Breaks

| # | Rule | File:line | What | Size |
|---|------|-----------|------|------|
| B1 | API thin (rule: "No logic") | `backend/api/routers/ingest_live.py:170-221` | `reindex` holds the use case: query documents, group by source, find originals, copy files, build jobs, clean up on error. | Medium. Move to `core/ingest` (e.g. `plan_reindex`). |
| B2 | API thin | `backend/api/app.py:164-180` (`ingest_failed`) | Joins error/flag records with the quarantine layout and the run index; mutates rows. | Small. Move to `core/ingest`. |
| B3 | API thin | `backend/api/app.py:117-141` (`/retrieval/config`) | Builds the config payload from settings, prices, models, modes. | Small. Move to `core/retrieval` or `core/config`. |
| B4 | UI only through the contract | `frontend/src/features/dev-console/modules/ingest/logrefs.ts:2` | Imports `mocks/logs/ingest.log?raw` straight into a feature; used at lines 7, 12, 20 to compute log line refs. Components must not know mock data. | Small. Serve through `frontend/src/api`. |
| B5 | UI only through the contract | `frontend/src/features/dev-console/assistant/assistant-api.ts:19,48` | Feature code calls `fetch` against the backend. | Small. Move to `frontend/src/api`. |
| B6 | UI only through the contract | `frontend/src/features/dev-console/modules/ingest/ingest-api.ts:27,65` | Same: `fetch` for run events and mock files inside a feature. | Small. Move to `frontend/src/api`. |
| B7 | One switch (rule 3) | `frontend/src/features/chat-page/ChatPage.tsx:319`; `modules/ingest/FeedsCard.tsx:6,148-149`; `modules/testlab/Playground.tsx:6,22` | Components read `VITE_API_MODE`, call `isRealDevApi()` or build their own HTTP client from `DEV_API_URL`. | Small to medium. Let the api client expose `canPickScenario` and file URLs. |
| B8 | Core knows no UI | `backend/core/assistant/console_map.py:3,19` and `backend/core/assistant/project_index.py:44` | Core reads `frontend/src/features/dev-console/assistant/console-map.json` and indexes frontend files by path. Intended (the assistant explains the console), but core now depends on the frontend folder layout. | Accept and document, or inject the paths from `api`. |
| B9 | Thin API / small pieces | `backend/api/routers/mockgen.py:44-52`, `backend/api/app.py:263-284` | OS calls (`subprocess.Popen` to open a file manager) and file-serving helpers in the API layer. Fine as web glue, listed for completeness. | Low. Leave. |

Also noted (not breaks): `frontend/src/api/dev-real.ts:2` imports React (`useEffect`) inside the api layer, a hook in a client module. `app.py` is 287 lines and mixes ingest, eval and retrieval routes that could be routers like the others.

### Pending diagrams

No model change. Nothing added to `docs/diagrams/model/PENDING.md`.

## Step 2: improve-codebase-architecture

Read-only. Nothing was changed, no interfaces are proposed yet. Vocabulary: module, interface, depth, seam, adapter, leverage, locality (see the codebase-design skill). No `GLOSSARY.md` or `docs/adr/` exists, so no ADR conflicts were checked. Scope: `backend/core/{ingest,retrieval,agent,eval,llm,logs,analytics}`, then `frontend/src/features/dev-console`. Hot spots chosen from file size and recent commit churn. Items 1, 2 and 6 in the backend scan were re-read in code by the reviewer; the line-number claim in B1 was re-checked again by hand. Effort figures are rough hours.

### Backend (ranked)

| # | Candidate | Files | Effort | Benefit | Strength |
|---|-----------|-------|--------|---------|----------|
| B1 | **One log module** that owns reading, parsing and line addressing. Today `ingest/feeds.py` re-parses `ingest.log` with its own regex and counts lines in the current file only, while `logs/reader.py` counts across rotated history. After a rotation the ingest line refs point at the wrong line. Analytics also re-extracts `hits=` and `q=` by regex. | `logs/reader.py:28-97`, `ingest/feeds.py:17-33`, `analytics/api_gaps.py:21-35`, `analytics/_common.py:98-110` | M, 4-6 h | Fixes a latent wrong-link bug; one seam for the log format (locality). | Strong |
| B2 | **One pricing module**: tokens and model id to dollars. The formula is copy-pasted in eval and analytics, and an unknown model gets a different price in each (`registry.price` warns and falls back, `usage._prices` silently uses caller prices). | `eval/runner.py:140-158`, `analytics/_common.py:85-87`, `analytics/usage.py:29-39`, `llm/registry.py:91-103` | S, 2-3 h | One price policy, fewer `price_in/price_out` parameters passed around; eval and analytics reports agree. | Strong |
| B3 | **One fallback-policy module** behind thin sync, async and stream adapters. `_attempt` and `_aattempt` are the same state machine apart from `await`, and `_stream` repeats it; about 90 duplicated lines. Cooldown state is process-global. | `llm/fallback.py:245-340, 405-450`, `:93-120, :219` | M, 5-8 h | One place to change fallback policy (locality). Safe to do: about 1000 lines of tests already pin the behaviour. | Strong |
| B4 | **Answer-turn module** (stream, check, retry) inside `agent/chat.py` (973 lines). `_run` takes 9 parameters, many of them "None, then look up in global state"; `_Turn` is a 25-field mutable bag; retry policy is welded to the streaming loop. Tests reach private helpers (`_retry_model`, `_regenerate`, `_runtime_for`) because the interface is too shallow to test through. | `agent/chat.py:103-179, 331-368, 447-624, 725-940` | L, 12-20 h | A retry or check can be tested without a stream; the runtime cache becomes its own adapter. Largest module, largest payoff, largest risk. | Worth exploring |
| B5 | **Eval-run lifecycle module** split from per-row answering, plus one shared "build the agent runtime for use X" used by both chat and eval. `run_eval` is about 195 lines with 15 parameters; the cost cap lives in nested closures and cannot be tested without a full run; `_default_agent_env` duplicates `chat._models`. | `eval/runner.py:207-227, 311-505`, `agent/chat.py:124-133`, `eval/compare.py:133-176` | M, 6-10 h | Cost cap and run config become unit-testable; duplicate wiring removed. Pairs well with B4. | Worth exploring |

Also found, not shown above (kept for later): the logs query language is a 395-line tokenizer, parser and evaluator with 7 tests and its own ISO-time parsing next to `timeutil.parse_time` (S-M, 3-5 h); analytics window and range helpers re-derived in three places, and `overview`, `briefing` and `freshness` have no direct tests (S-M, 3-4 h); `ingest/pipeline.py:run_ingest` is a 250-line generator with closures and hard-wired stores and paths (M, 6-8 h). Retrieval has several tiny modules, but folding them in would only move code, so it is low value. Not examined in depth: `eval/ragas_metrics.py`, `agent/results.py`, `agent/answer.py`.

### Dev console (ranked)

| # | Candidate | Files | Effort | Benefit | Strength |
|---|-----------|-------|--------|---------|----------|
| F1 | **One number-display module and one shared stale rule.** `api/format.ts` exists, but the same formatting is re-done locally: `.toFixed(2)` for scores in about 10 places, `formatMoney` and `formatShare` as near copies, five local `pct` helpers, repeated `toLocaleString('en-US')`. `STALE_DAYS = 7` is defined twice and hard-coded a third time. | `api/format.ts`, `testlab/playground-logic.ts:184`, `overview/aggregate.ts:9`, `logs/logic.ts:28`, `ingest/LiveIngest.tsx:30`, `ingest/map/vectors-logic.ts:4`, `ingest/ingest-logic.ts:62` | S, 2-3 h | Many call sites converge on one interface (leverage); no more drift between screens. | Strong |
| F2 | **One compare, rank and winner module** plus a metric catalog. `eval-logic.ts` mixes six concerns; the metric threshold is read in three places; `compare-rules` imports from `multi-compare`, which imports from `eval-logic`; two different `winnerLabel` and two different `formatDelta` exist. Forwarding aliases (`pct`, `formatPct`, re-exports) are shallow and can go. | `evaluation/eval-logic.ts`, `evaluation/multi-compare.ts`, `evaluation/compare-rules.ts`, `testlab/lab-logic.ts` | M, 6-8 h | Win and gate rules in one place (locality); existing tests (about 840 lines) cover it but couple to the internal split, so they need moving. | Strong |
| F3 | **Run launcher and run list** modules out of `RunsTab.tsx` (593 lines, about 20 hooks). It holds polling, URL-alias handling, the new-run form rules (backup model must differ, agent forces tools group) and two raw API calls. Nothing can be tested without rendering the page. | `evaluation/RunsTab.tsx:57-170, 185-420` | L, 10-14 h | The form and poll rules become testable; the tab shrinks to rendering. | Worth exploring |
| F4 | **Run-following module** out of `LiveIngest.tsx` (457 lines). About 25 state and ref hooks; refs mirror state to dodge stale closures; `follow` does streaming, event folding, abort and map refresh in one callback. | `ingest/LiveIngest.tsx:41-200`, `ingest/map/map-live` | L, 8-12 h | Testable without a DOM; fewer stale-closure bugs. Pure helpers are already tested, the flow is not. | Worth exploring |
| F5 | **Playground adapter** (real, mock and offline fallback behind one seam). `Playground.tsx` builds its own HTTP client, falls back to a mock on `TypeError`, and keeps a module-level price cache; the pipeline screen already uses an adapter for the same job. | `testlab/Playground.tsx:22-175`, `testlab/playground-logic.ts` | M, 5-7 h | Fallback and pricing become testable; consistent with the pipeline seam. Overlaps with Step 1 items B5 to B7. | Worth exploring |

Also found, not shown above (kept for later): `pipeline/index.tsx` Editor holds a profile-edit state machine (about 12 `useState`, M, 5-6 h); `logs/index.tsx` plus four small logs helper files around the query language (S-M, 3-5 h); `assistant/assistant-logic.ts` is a 430-line grab bag of six concerns, and `console-map.json` is a hand-kept copy of the routes with no check against `registry.ts` (M, 4-5 h). The frontend reviewer did not run tests or the type checker.

### Suggested order

1. B2 and F1 (both small, high leverage, no behaviour risk).
2. B1 (real bug, medium).
3. B3 and F2 (medium, well covered by tests).
4. B4 with B5, then F3 and F4, as separate larger pieces.

### Pending diagrams

No model change. Nothing added to `docs/diagrams/model/PENDING.md`.

## Step 3: applied (branch `refactor/architecture-step2`)

Each candidate is one commit on a local branch, done by a subagent and reviewed before commit. Full test suites after each wave.

| # | Commit | What changed | Behaviour change |
|---|--------|--------------|------------------|
| B1 | Logs: reader owns line addressing and message fields | `reader.find_entries`, `search_query`, `search_hits`; feeds and analytics consume them. | Bug fix: ingest log links now point at the right line after a log rotation (test failed before, passes after). |
| B3 | LLM fallback: one policy state machine | `llm/policy.py` with `FallbackRun`; `fallback.py` 504 to 242 lines; callers import policy names directly. | None. |
| F2 | Evaluation: metric catalog, compare engine, test-set form | `metric-catalog.ts`, `compare-engine.ts`, `testset-form.ts`; aliases removed; colliding names renamed. | None. |
| B2 | Pricing: one cost function | `registry.cost`; eval and analytics pass a fallback model id instead of two prices. | Only for model ids not in the registry: now one warning per id. A logged `crag_model=-` is now priced as the answering model. |
| F1 | Shared score, count and share formatters | `formatScore`, `formatCount`, `formatShare` in `api/format.ts`; `STALE_DAYS` once. | None. |
| F5 | Playground adapter | `api/playground-api.ts`, `useConversation`. | Mock mode no longer tries the backend first (follows the one-switch rule). |
| F3 | Runs tab reducer and list hook | `run-launcher.ts`, `useRunLauncher.ts`, `useRunList.ts`; about 27 hooks down to 7. | None. |
| F4 | Live ingest run follower | `run-follower.ts` (reducer, class, hook); 11 refs removed. | Edge fixes: late events from a replaced run are dropped; a cancelled trailing map refetch no longer blocks the next; leaving the page aborts the run without a final map request or list reload. |
| B4 + B5 | Agent: answer turn and runtime as modules; eval run plan and meter | `agent/runtime.py` (`AgentRuntime`, `build_runtime`, shared by chat and eval), `agent/turn.py` (stream, check, retry with the runtime passed in), `agent/memory.py`; `chat.py` 969 to 333 lines; `runner.py` gets `RunPlan`, `RunMeter` (cost cap testable alone). | Chat event streams (14 scenarios) and eval run files (6 runs) were byte-identical to golden captures. One edge: a session's earlier results are read once per turn, which differs only when two turns of the same session run at the same time. |

Verification after the last wave: backend 775 passed, 2 failed (both known timing-flaky, pass alone); frontend 642 tests, type check, lint and dead-code clean; dev console pages (Overview usage, Evaluation, Data sources, Playground) load on the live backend with no console errors. Paid end to end (2026-10-28): two live chat turns in one session (search, answer check pass, follow-up rewrite) and one eval run (agent answerer, retrieval and tools groups, 26 questions, $0.09, done; tool selection 0.93, hit@k 0.94), shown in the Runs tab through `run=latest`.

Still open from Step 2: see Step 4 (all done).

Known flaky, not caused by this work: `test_ingest_live.py` step-delay tests fail under full-suite load and pass alone; a clean checkout of the base commit also has one failure.

## Step 4: leftovers applied (branch `refactor/architecture-leftovers`)

| Item | Commit | What changed | Behaviour change |
|------|--------|--------------|------------------|
| Step 1 B1, B2, B3 | API thin: reindex, failed list and retrieval config move to core | `core/ingest/reindex.py` (`plan_reindex`, `staging_dir`), `core/ingest/failed.py` (`list_failed`), `core/retrieval/config_view.py` (`config_payload`). | None. |
| Step 1 B4, B6, B7 | Data sources and chat page reach the backend only through api/ | `api/ingest-api.ts`, `api/ingest-types.ts`, `api/mock-logs.ts`, `canPickScenario()`, `feedFileHref()`. | None. |
| Pipeline Editor | Pipeline editor: profile edit flow in a reducer and hook | `profile-editor.ts`, `useProfileEditor.ts`; 12 `useState` to one reducer. | None. |
| Logs page | Logs page: one query module, entries in a hook | `logs/query/`, `use-logs-entries.ts`, `page-state.ts`, `recent.ts`; hook calls in `index.tsx` 20 to 6; unused `filter.ts` deleted. | None. |
| Logs query, analytics windows | Logs and analytics: one typed time window, typed query time specs | `core/timewindow.py` (`Window`, `RANGES`); query time specs `Ago`, `Day`, `Span`; 72 new backend tests. | A stored entry with unreadable time text no longer raises inside a time filter; it matches no time comparison. |
| Assistant, Step 1 B5, B8 | Assistant: split logic by concept; map and paths injected | Six concept modules, `api/assistant-api.ts`, a console-map vs registry test (no drift), core takes the map path and frontend root from the router. | Calling core `chat` directly without a map path now means "no map"; the API route is unchanged. |
| Ingest run | Ingest: per-file stages in ingest_file, run_ingest aggregates | `ingest_file`, `FileResult`, `IngestStores`; `run_ingest` about 250 to 60 lines; pin test for a 2-file run. | None. |
| Follow-up | Dev console: backend status hook out of api/, no direct mode reads | `api/backend-status.ts` (`pingBackend`, `backendLive`, `backendOfflineFallback`, `usesDemoData`); hook moved to the dev console; type re-export shim removed. | None. |

Verification: backend 866 passed, 1 known timing-flaky (passes alone); frontend 660 tests, type check and dead-code clean, lint warnings only; Logs, Pipeline, Data sources (Failures) and the assistant panel load on the live backend.

Remaining: Step 1 B9 (OS calls in the API layer) is left on purpose. `modules/ingest/index.tsx` still calls `devApiEnabled()` to pick the mock or live page before any ping.
