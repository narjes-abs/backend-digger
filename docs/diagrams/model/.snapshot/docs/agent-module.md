# Agent module: build spec (slice A + C)

Status: built (2026-10-25): agent, `chat()` event mapping, `POST /chat` (SSE), tools fixes and tests are in; real check on 4 questions passed (all streams valid against the models, no errors). Not yet done: a tool-call limit per answer beyond `recursion_limit` 16, token usage of query translation and follow-up calls (not counted in `usage`), results kept per session in memory only (a server restart forgets what `focus_id` points to; the answer then continues without focus). Course fit in `project-plan.md` ("Course fit: Sprint 2 brief"). Events: `contract.md`.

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
  model.py                              ChatOpenAI on OpenRouter (CHAT_MODEL, IPv4 option)
  agent.py                              build_agent(checkpointer, tools, model) with create_agent; make_checkpointer()
  results.py                            tool result -> `source` / `result` events (chunk lookup by id, groups, spec parsing)
  chat.py                               chat(session_id, message, focus_id=None) -> Iterator[ChatEvent]
backend/api/app.py                      POST /chat (SSE: one JSON event per `data:` line, `exclude_none`)
```

Checkpointer: `langgraph-checkpoint-sqlite` `SqliteSaver` at `data/db/checkpoints.sqlite`.
Logs: `agent.log`, `guards.log`, `api.log`. Tests use fake chat models (no API calls).

## How events are made (chat.py, results.py)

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

- Tool budget: `ToolCallLimitMiddleware` (setting `AGENT_MAX_TOOL_CALLS`, default 4; further calls are blocked with a message). If the step limit is still hit, `chat()` streams a tools-free answer from the collected results (or a plain list). `AGENT_REASONING_EFFORT` (default low) keeps answers fast.
