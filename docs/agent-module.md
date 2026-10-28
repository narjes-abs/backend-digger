# Agent module: build spec (slice A + C)

Status: built (2026-10-25): agent, `chat()` event mapping, `POST /chat` (SSE), tools fixes and tests are in; real check on 4 questions passed (all streams valid against the models, no errors). Not yet done: a tool-call limit per answer beyond `recursion_limit` 16, results kept per session in memory only (a server restart forgets what `focus_id` points to; the answer then continues without focus). Course fit in `project-plan.md` ("Course fit: Sprint 2 brief"). Events: `contract.md`.

## Flow of one question

validate input (guards) → injection check on the question → query translation (follow-up → full question; broad →
several searches) → `create_agent` decides: answer directly, `search_knowledge_base`, or a domain tool → events stream
to the UI (`status`, `tool_call`, `tool_result`, `source`, `result`, `token`, `done` with `follow_ups`, `coverage`,
`usage`) → memory saved per `thread_id` (= `session_id`) by a SQLite checkpointer.

## Tools (one file each in `backend/core/tools/`, LangChain `@tool`, pure function inside + tests)

| Tool | Does | Returns |
| --- | --- | --- |
| `search_knowledge_base(query, mode=None, filters=None)` | `core.retrieval.search` (default mode from settings) | top chunks with source, location, api_key, score, weak flag |
| `find_api(method_or_path)` | exact lookup by metadata `api_key` / `path` (keyword store) | matching API chunks or "not found" |
| `who_owns(api_or_topic)` | team from chunk metadata `team`; for an exact API also chunks whose `apis_mentioned` lists it | team(s) with evidence (chunk id, score) |
| `suggest_missing_api(feature, proposed_endpoint=None)` | nearest existing APIs + what is missing (retrieval, no invention); a proposed new endpoint is accepted only when `enough_info` | near APIs, gaps, `enough_info` (>= 2 non-weak near APIs, or one with score >= 0.6), `proposal` |

Registry: `core/tools/__init__.py` `ALL_TOOLS`. Clear descriptions and parameter docs (course 4.2.2, 4.3.2).

## Files

```
backend/core/contracts/chat_events.py   pydantic models for every chat event (contract.md, v1 + chat-page fields)
backend/core/guards/input_check.py      validate_question(text) -> ok | GuardError(code, message); uses injection_scan
backend/core/retrieval/query_translation.py  rewrite_followup(history, question), split_question(question)
backend/core/tools/                     __init__.py + one file per tool
backend/core/agent/
  system_prompt.md                      domain-limited prompt (answer only from tools/context, cite sources)
  model.py                              ChatOpenAI on OpenRouter per LLM use: make_use_pair / make_use_model (IPv4 option)
  agent.py                              build_agent(checkpointer, tools, model, backup) with create_agent; make_checkpointer()
backend/core/llm/
  registry.py                           the 5 models and their prices, the 5 uses with default model / backup / effort
  fallback.py                           provider-error rule, FallbackChatModel (direct calls), ProviderFallbackMiddleware
  results.py                            tool result -> `source` / `result` events (chunk lookup by id, groups, spec parsing)
  runtime.py                            AgentRuntime (agent, llm, crag, stores) + build_runtime(use, settings); chat's runtime cache
  turn.py                               one answer turn: stream_answer -> check_and_retry -> carry_results (runtime passed in)
  memory.py                             per-session earlier results (remember, session_results, clear)
  chat.py                               chat(session_id, message, focus_id=None, *, runtime=None, ...) -> Iterator[ChatEvent]
backend/api/app.py                      POST /chat (SSE: one JSON event per `data:` line, `exclude_none`)
```

Checkpointer: `langgraph-checkpoint-sqlite` `SqliteSaver` at `data/db/checkpoints.sqlite`.
Logs: `agent.log`, `guards.log`, `api.log`. Tests use fake chat models (no API calls).

## How events are made (chat.py, turn.py, results.py)

- Order: `status` retrieving, query translation (rewrite follow-up from the thread's last turns; split only when the
  standalone question has 6+ words), `status` thinking, then per agent step `status` calling_tool, `tool_call`,
  `tool_result` (ms), `source` per retrieved chunk, `result` per distinct API, `status` writing, `token`s, `done`.
- A `result` is one API in one source group (json -> `swagger_postman`, md/txt/tex/pdf -> `docs`, accepted proposal ->
  `suggested`). Chunks come from the tools' ids (looked up in the keyword store); weak hits give a `source` but no
  `result`. A chunk that lists several APIs gives up to 4; at most 10 results per answer. `result.id` is a hash of
  group + api_key, so it is stable inside a session (the UI dedupes by id). `request`/`responses` only when the chunk
  text states them.
- `focus_id`: the turn's user message gets a "Context for this turn" block (focus result + other results); it is
  stripped again when the history is shown to the query rewriter.
- `coverage`: indexed documents (record store) with `indexed_at`, only when a retrieval tool ran. `follow_ups`: from
  the model (structured output), else built from the results; always 2-3.
- Errors (guard, model, tool crash, too many steps) are `error` + `done`; messages are friendly, details go to `agent.log`.
- Logs: `agent.log` one `turn` line per answer (session, tools, ms, tokens, status); `api.log` one `POST /chat` line.

## Models, backups and fallback (core/llm)

- **Registry** (`core/llm/registry.py`, the only place prices live, USD per 1M tokens): GPT-5 mini (0.25 / 2.00),
  GPT-4.1 mini (0.40 / 1.60), Claude Haiku 5.5 (0.10 / 0.50), Claude Haiku 4.5 (1.00 / 5.00), Gemini 2.5 Flash
  (0.30 / 2.50). An unknown id is priced as the chat model (logged once). The embedding model is not part of it.
- **Uses** (each: model, backup, reasoning effort; profile step "LLM", id `generation`, picked by "Use for"):
  `chat` user chat (agent, query translation, follow-ups, step-limit fallback answer; keys `chat_model`,
  `llm_chat_backup`, `agent_reasoning_effort`), `crag` the answer check's retry (query rewrite + regeneration),
  `eval_answer` evaluation answers (simple RAG or agent), `eval_judge` the RAGAs judge, `assistant` the developer
  assistant. Other uses: `llm_<use>_model`, `llm_<use>_backup`, `llm_<use>_effort`. Env defaults: `CHAT_MODEL`,
  `AGENT_REASONING_EFFORT`, `LLM_<USE>_MODEL` / `_BACKUP` / `_EFFORT`. A backup must differ from its model (profile
  validation). No longer read: `JUDGE_MODEL`, `EVAL_REASONING_EFFORT`, `CHAT_PRICE_*`, `JUDGE_PRICE_*`.
- **Fallback rule**: only provider errors switch to the backup: HTTP 5xx, 408, 429, timeouts and connection errors.
  Validation errors (other 4xx), parse errors and bad content never fall back. One backup try per model call; the
  next call tries the main model again. The agent uses `ProviderFallbackMiddleware` (LangChain's
  `ModelFallbackMiddleware` narrowed to provider errors; the request is re-sent with the backup, so tools and the
  `AgentAnswer` schema stay bound; `OneToolRound` and `DropWeakResults` still apply). Direct calls use
  `FallbackChatModel` (structured output through tool calling on every model).
- **Reaching the backup in time**: with a backup, the main model gets no client retries (the OpenAI SDK would retry
  timeouts, 408, 429 with Retry-After and 5xx first) and, for chat / CRAG / assistant, a stall timeout of
  min(`REQUEST_TIMEOUT`, 15 s); the backup keeps one retry and the full timeout. The answer check's retry splits its
  deadline: about two thirds for the main, the rest for the backup (each at least `MIN_RETRY_TIMEOUT_S` / 2); during a sticky cooldown the shares swap. A main that fails mid-stream leaves no partial text: chat
  takes the free text from finished model messages; the assistant drops the main's queued chunks and sends a
  `status` "Switched to backup model" before the backup's tokens. If the CRAG query rewrite fails on both models,
  `WARN retry queries failed use=crag` is logged and the extra search uses the question itself.
- **Sticky backup** (2026-10-25, `StickyBackup` in `core/llm/fallback.py`, so the agent middleware and every
  `FallbackChatModel` use it): a provider failure of a use's main model (same errors as the fallback) opens a cooldown
  for that (use, main id), process-wide and thread-safe. Until it ends, calls of that use go to the backup first and
  the main is not tried; if the backup then fails with a provider error, the main is tried once (both down still ends
  in `model_unavailable`; a request error of the backup, e.g. 400, is raised as is). After the cooldown the main is
  tried again: success closes it, a provider failure re-opens it. Length: setting `llm_backup_cooldown_s` (LLM step,
  ungrouped, applies to every use; env `LLM_BACKUP_COOLDOWN_S`, default 60, 0-600; 0 = the old rule, always try the
  main first), read per request (chat turn settings, else the profile in use, else env), so a profile change applies
  at once, also to an open cooldown. A call routed straight to the backup is not a fallback (no `model_fallback` line,
  no "Switched to backup model" status); `done.model` / the turn line name the backup. When the backup fails first
  and the main answers, it is noted like a fallback (`model_fallback main=<backup> backup=<main> sticky=True`), so
  the assistant resets any streamed backup text. During a cooldown the answer check's retry gives the backup the
  larger share of its deadline. Eval runs (worker threads) read the cooldown of the active profile.
- **Logs**: each fallback writes `WARN model_fallback use=<use> main=<id> backup=<id> reason=<status or timeout /
  connection>` (area `agent`; `eval` for the evaluation uses; assistant lines carry `assistant=True`). The `turn` line
  adds `model=<id that answered>`, `by_model=` (each model's tokens, see Usage below) and, when the answer check
  retried, `crag_model=`, `crag_input_tokens=`, `crag_output_tokens=` (a part of the turn's tokens), so Overview
  (Usage) prices each turn by its models. Opening a sticky
  cooldown writes `WARN model_sticky use=<use> main=<id> backup=<id> until=<ISO time>` (once per opening); the main
  answering again writes `INFO model_sticky_end use=<use> main=<id>`.
- **Errors**: model and backup both fail -> `error` `model_unavailable` "The AI service isn't responding right now.
  Try again in a minute." (recoverable). A failed answer-check retry (e.g. both CRAG models down) keeps the partial
  path with reason `retry_failed`.
- **`done.model`**: the registry id of the model that answered (the backup's after a fallback), for pricing in the
  UI; omitted when no model answered (guard block, both models down).
- Runtimes (agent + models) are cached per chat + CRAG model, backup and effort and tool-call limit, so a profile
  change takes effect on the next question; the assistant rebuilds when the active profile's `assistant` use changes.

- **One tool round (pick, parallel tools, answer).** The chat and eval agent does not loop (`OneToolRound` in `agent.py`).
  Model call 1, the pick: the model sees the search tools plus the `AgentAnswer` tool and replies once, naming 1 to N
  tool calls (parallel tool calls), or answers directly with no search (greeting, off-domain, no-tool question).
  The calls run concurrently in one `ToolNode` step (`DropWeakResults` still grades each result). Model call 2, the
  answer: the model is offered only `AgentAnswer`, forced, and writes the answer from all results together. A turn
  is therefore: optional query split + 1 pick + 1 answer = 2 model calls on the agent path, tools free. Setting
  `AGENT_MAX_TOOL_CALLS` (default 4) is the most tool calls the model may request in the pick; extra calls are
  dropped from the reply (logged as `tool_calls_capped`) so the message history stays valid. A reply that mixes
  searches with the answer keeps only the answer; a stray search call in the answer step is dropped, and if no
  answer comes out, `chat()` streams a tools-free answer from the collected results (or a plain list). The same
  fallback covers a hit step limit.
  Why: fewer model calls (cost and latency) and no over-calling loops (agent v1 over-called). Trade-off: the model
  cannot ask for a second lookup after seeing results, so accuracy may drop for questions that need one; only the
  answer check's CRAG retry (a re-run of the whole pick and answer) searches again. The dev assistant keeps its own
  tool loop and limit. Whether accuracy holds is measured by an eval comparison (agent v1 against this), not yet run. The `chat` use's reasoning effort (`AGENT_REASONING_EFFORT`, default low) keeps answers fast.

## Structured answer and answer check

Built 2026-10-25 (contract: `answer` event, `done.answer_check`, `POST /feedback` in `contract.md`).

- **What the model writes vs what code fills.** The agent ends every answer with one `AgentAnswer` tool call
  (`create_agent(..., response_format=ToolStrategy(AgentAnswer))`, `core/agent/answer.py`): `kind` (search, how_to,
  question, clarify, unrelated, no_answer), `headline`, `items` (label, api_key, detail, missing, replaced_by),
  `warnings`, `not_covered`, `choices`. `build_answer` matches each item to a found result (case- and
  whitespace-insensitive; exact api_key, else method + path) and fills `result_id`, `status`, `numbered` (how_to),
  `confidence`, `sources` (group keys of the matched results; groups of all results when there are no items; none for
  unrelated / clarify / no_answer), `feedback`, a warning per deprecated item that has none, and the 5-item cap:
  items are cut from the end, deprecated items are never cut (so when more than 5 items are deprecated, all of them
  stay and the list is longer than 5), the cut count is `more_count`. File names and local paths are removed from
  every text field (found API paths such as `/openapi.json` stay), also when the check is off and from free-text
  replies. `answer_to_text` gives the plain text sent as one
  `token`, saved to memory and used by evaluation: headline, one line per item, warnings, "Not covered: a; b" (a
  trailing period of each gap is dropped when joining),
  "Found in: Swagger / Postman, Docs". No file names anywhere.
- **The schema call is not a tool call.** It is left out of `tool_call` / `calling_tool` events, the turn's tool list
  (logs, eval tool metrics). The cap on requested calls does not count it either (`OneToolRound` caps only the real
  tools, and the answer step offers nothing else), so the answer is never blocked.
- **Check reasons by phase** (`core/agent/check.py`, pure). Generation: `unknown_api` (a non-missing item names no
  found API; accepted proposals do not count), `file_name` (file name or local path in any text field),
  `items_on_unrelated`, `no_choices` (clarify with < 2 choices). Retrieval: `weak_results` (search / how_to /
  question with no strong hit; strong passages that name no API give no result card but still count, so a count or list of teams is grounded). Generation wins when both apply. Results an answer may point to are
  this turn's plus the conversation's earlier ones (a follow-up answered without a new search stays grounded); each
  earlier result an item points to is sent as a `result` event before `answer` (the UI clears the map for a new
  question) and joins the turn's results (also in the feedback row).
- **Replacements (`replaced_by`).** Kept only when it is a found API (written as the results write it) or a plain
  `METHOD /path` without file names; anything else is dropped. It is part of the file-name check. A replacement
  named only in a deprecation note is not an unknown API: an item whose api_key is not found and equals another
  item's `replaced_by`, or whose own label / detail says it replaces a found deprecated API, is folded into the
  deprecated item (`fold_replacements` in `answer.py`, used by the check, `build_answer` and the partial fallback).
  The prompt asks for the replacement in `replaced_by`, not as its own item, unless it is itself a result.
- **Retry rules** (`turn.py`, our own calls, not a second agent run): while the check fails, attempts are left
  (`answer_max_attempts`, first included) and the turn has run less than `answer_time_budget_s - 10` s (`RETRY_SECONDS`;
  a live generation retry took 10-23 s):
  status "Double-checking the answer", then by phase (or by `answer_retry_strategy`): *generation* = one
  `with_structured_output` call on the `crag` model + backup (function calling; the `crag` reasoning effort; a hard timeout of the rest of the
  time budget, at least 4 s, also sent as the request timeout) over the trimmed
  results (this turn's results with score >= `min_similarity` plus those the answer's items matched; all known
  results when that is empty), with `items.api_key` limited to their keys and the exact error lines; *retrieval* = 1-2 rewritten queries through
  `search_knowledge_base` (keyword mode when the question names an exact endpoint and `crag_exact_path_keyword` is
  on, else hybrid; k = `retrieval_k` x `crag_retry_k_multiplier`, default 2), new
  `source` / `result` events, then a generation call; nothing new found stops the retry. Still failing:
  `answer_on_fail=partial` keeps matched and missing items (and items naming no API, e.g. teams, when the retrieval was strong), drops file names, adds a `not_covered` line ("Not found in the results: ..."), confidence
  weak; `unsure` answers "I couldn't confirm an answer from your sources." with no items. Both report `partial`.
  A retry that runs out of time ends the same way, with the extra reason `retry_timeout`.
  A reply without a structured answer (plain text, step-limit fallback) is wrapped as kind `question` with its first
  sentence as headline, its full text as the `token`, and `answer_check.status = skipped` (reason
  `no_structured_answer`). If building the answer fails (a bug), the headline is sent as a wrapped answer with
  `skipped` / `build_failed`, never an error. Each turn logs `answer_check status=.. attempts=.. reasons=.. ms=..` to `agent.log`.
- **Memory.** The final plain text is appended to the checkpoint thread as an assistant message (the structured call
  leaves no text there), so the next turn's follow-up rewrite sees earlier answers.
- **Corrective RAG grading** (built 2026-10-25, `crag_drop_weak`, default on). Before search results reach the
  model, weak hits are dropped: the `DropWeakResults` middleware in `agent.py` (`wrap_tool_call`) rewrites the
  `ToolMessage` content of `search_knowledge_base`, `who_owns` and `suggest_missing_api` with
  `core.tools._common.for_model`, which leaves out every hit whose `weak` flag is set (semantic cosine below
  `min_similarity`, or a keyword-only hybrid hit) and adds `weak_dropped: n`. All weak gives the tool's empty shape:
  search `results: []` + `no_good_match: true`; who_owns no teams + its "No team is recorded" message (a team backed
  only by weak passages is left out); suggest_missing_api no `near_apis`. `find_api` matches are exact and never
  graded. The full result stays in `ToolMessage.artifact`; `turn.py` reads it, so `tool_result`, `source` and
  `result` events, the answer check's signals and evaluation see every hit exactly as before. The step-limit
  fallback prompt leaves weak hits out too. The turn's settings reach the shared agent through a context variable
  (`use_turn_settings`, set by `chat()` next to the profile). Off: the model reads every hit, weak flag included.
- **Whole chunks for the model** (`with_full_text` in `core/tools/_common.py`, applied by the same middleware, also when `crag_drop_weak` is off). The 3 strongest non-weak hits of `search_knowledge_base` and `who_owns` carry their whole chunk text (up to 1500 characters, read from the keyword store by id) instead of the 200-character snippet, so an answer past the cut (the fifth team of a list) can be read and counted. The artifact, `tool_result` / `source` events and evaluation (which already reads full chunks) are unchanged.
- **Usage.** Every paid call of a turn notes its tokens once, under the model that answered it, in the turn's
  recorder (`record_tokens`, core/llm/policy.py): the agent's model calls (`ProviderFallbackMiddleware`), every
  direct call (`FallbackChatModel`: query translation, follow-ups, the fallback answer, the answer check's retry and
  its query rewrite) and the jev picker. `done.usage` gives the totals plus `by_model` [{use, model, input_tokens,
  output_tokens}], so a mid-turn fallback or a pricier CRAG model is priced part by part (Playground, eval cost).
  The `turn` line carries the same split as `by_model=use|model|in|out,...` (Overview Usage prices each part; older
  lines without it keep the `model=` / `crag_*` pricing). The turn's direct-call model runs without its own callbacks,
  so evaluation's translator handler does not count the same calls again. The `turn` line is written in a `finally`:
  a client that leaves mid-answer still logs it (`status=cancelled`, the tokens spent so far). An answer-check retry
  that missed its deadline keeps running and is paid: `done` goes without it and the stream closes at once, and the
  `turn` line is written from a background thread when the call ends (at most its own timeout again), so its tokens
  are counted there. The eval answerer's run-wide jev pick is outside any
  turn and not counted.
- **Settings** (profile step "Corrective RAG", env-overridable): `answer_check_enabled` (ANSWER_CHECK_ENABLED, on),
  `answer_max_attempts` (1-3, default 2), `answer_time_budget_s` (5-60, default 30), `answer_retry_strategy`
  (auto | research | rewrite), `answer_on_fail` (partial | unsure), `feedback_enabled` (fills `AnswerData.feedback`),
  `crag_drop_weak` (CRAG_DROP_WEAK, on), `crag_retry_k_multiplier` (CRAG_RETRY_K_MULTIPLIER, 1-4, default 2),
  `crag_exact_path_keyword` (CRAG_EXACT_PATH_KEYWORD, on). Read per request; not part of the runtime cache key.
- **Feedback store.** `data/db/feedback.sqlite` (`core/storage/feedback_store.py`): `answers` (one row per turn,
  keyed by the `done.message_id`: question, answer JSON and text, result ids, check status, attempts, reasons, ms)
  and `feedback` (`POST /feedback`: rating up | down, optional comment; stored even when the message id is unknown).
  Read by the developer console: `GET /feedback?rating=&limit=`, the Overview tab "answers" and the Overview's
  answer KPIs (`core/analytics/answers.py`, see `design-dev-console.md`).
