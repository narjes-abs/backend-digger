# Developer assistant: build spec

Status: backend built and tested (2026-10-25); frontend in progress. Owner: a mini chat bot floating in the bottom-right corner of the developer console
(expandable button); it is the developer's assistant, knows the project, is connected to an LLM, and understands which
page/tab the developer is on, using that context first.

## What it knows

1. **Page context (first):** the console sends the current page with every message: route, module, tab, and a small
   JSON snapshot the page registers (e.g. Evaluation Compare: run A/B labels + verdict + metric table; Logs: area +
   summary; Data sources: counts + failing files; Pipeline: active profile + unsaved diff). Max ~4 KB.
2. **Project base:** a separate index of the project's own docs and code (`docs/*.md` except diagrams output,
   `README.md`, backend `core/**/*.py` and `api/**/*.py` docstrings/signatures, frontend module file names + top
   comments). Own Chroma collection `project_docs` + keyword store `project_keywords.sqlite`; never mixes with the
   product's knowledge base. Excluded: `.env*`, `data/`, `node_modules`, `.venv`, `graphify-out/`, `design/reference/`,
   anything git-ignored. Re-index on demand.
3. **Live data (read-only tools):** latest/any eval run + compare, log area stats + recent errors, ingest sources +
   failed files, profiles + diff, retrieval config. No write actions in v1.

## Behaviour

- Answers short, page-first ("On this page: …"), cites docs/files (`docs/evaluation-module.md`, `core/eval/runner.py`)
  and links console pages (`/dev/evaluation?tab=compare`), which the panel renders as clickable.
- When the page changes, the panel shows a context chip ("Context: Evaluation › Compare") and 3 suggested questions
  for that page; the next message uses the new context.
- Memory per assistant session (`devassist-<id>` thread, SQLite checkpointer); "New chat" resets.
- Same guards as the product chat (input check, injection scan); tool budget 4; model `CHAT_MODEL`.

## API

`POST /assistant/chat` body `{session_id, message, page: {route, module, tab, title, context}}` → SSE events in the
product contract style (`status`, `tool_call`, `tool_result`, `token`, `done` with `usage`, `follow_ups`; plus
`source` for cited files, `ui_action` to drive the console, see below). `POST /assistant/reindex` → counts. `GET /assistant/status` → index size, last indexed.

## Files

```
backend/core/assistant/
  project_index.py   collect + index project docs/code (reuses ingest loaders/chunker/embedder, own stores)
  tools.py           search_project, get_eval_run, compare_runs, get_log_stats, get_ingest_status, get_profiles
  system_prompt.md   page-first, cite files, link pages, read-only, short
  assistant.py       build + chat(session_id, message, page) -> events
backend/api/routers/assistant.py
frontend/src/features/dev-console/assistant/
  AssistantFab.tsx, AssistantPanel.tsx, page-context.tsx (provider + usePageContext hook), assistant-logic.ts (+ test),
  console-map.json   static map of every module/tab and its data-assist-id targets (the backend reads this file)
  voice.ts, useVoice.ts   Web Speech API: recognition + streamed sentence-by-sentence speech
  ui-actions.ts      find [data-assist-id], scroll, highlight
```

Each console module calls `usePageContext({tab, title, context})` with a small summary of what is on screen.

## Owner additions (2026-10-25)

- **Navigate + highlight.** Tools `find_in_app(query)`, `navigate_to(module, tab=None, params=None)` and
  `highlight(target_id)`. `find_in_app` searches the console map (pages, tabs with query params, targets with id, label,
  description), a static JSON the frontend writes to `frontend/src/features/dev-console/assistant/console-map.json`; the
  backend reads it at request time and tolerates it missing (then only the nine module names are known). The tools
  validate ids against the map and against `page.targets` (highlightable elements the current page sends as
  `{id, label}`) and return a `ui_action`, which the stream turns into the SSE event
  `ui_action {action: navigate|highlight|scroll, route?, target?, label?}`, placed after the `tool_result` and before the
  answer text. The answer then says what was shown. Navigation and "where do I find" questions prefer these tools.
- **Voice.** The browser does speech in and out. Answers stay speakable (short sentences, no tables unless asked, paths
  and links last). The chat body has `voice: bool`; when true the turn carries a "Voice mode" note: at most 4 spoken
  sentences, no markdown.
- **Clear.** `DELETE /assistant/sessions/{session_id}` drops the thread's checkpoint (`devassist-<id>`); the Clear button
  calls it.

- **Deterministic find (2026-10-25).** When the question is a find/navigation request (regex `FIND_REQUEST` in
  `assistant.py`: where do I see/find, show me, open, go to, take me to, which page, highlight, a few German/French/Spanish
  phrasings) or the model calls `find_in_app`, the backend itself searches the console map and, for a confident best match
  (score >= 2 and ahead of the second by 1; ties resolve to the page the developer is on, or the first in the same module),
  emits `ui_action` navigate (only when the target is on another page/tab) then highlight, before the answer text, without
  extra model calls. Ambiguous (ties across modules): no action, the model lists the top 3 as `/dev/...` links. The map's
  modules are keyed `module` (older maps `id`); both are read. The prompt forbids offers ("if you'd like I can ...").

## Frontend

- **Panel:** glass button bottom-right (Cmd/Ctrl+/), panel about 400x560 on desktop, full-screen sheet on a phone. It lifts
  above the pipeline "unsaved changes" bar (any element with `data-assistant-lift`). Header chip "Context: <Module> > <Tab>",
  a dot on the button when the page changed since the last message, 3 suggested questions per page (static per module, or
  `follow_ups` from `done`). **Clear** empties the conversation and starts a new session id (sessionStorage).
- **Page context:** each module calls `usePageContext({tab, title, context})`; the snapshot (route, module, tab, title,
  context) is trimmed to 4 KB. The context also carries `targets`: the `data-assist-id` values present on screen now (max 40).
- **Voice (browser only, no keys):** mic button = one spoken question (interim words appear live in the input, auto-send at
  the end of speech). **Talk** = talk mode: keeps listening after each phrase, speaks every answer, and speaking again
  interrupts the voice (and the running answer). Answers are spoken sentence by sentence while tokens stream
  (`takeSentences` in `assistant-logic.ts`); a Stop speaking button appears while it talks. Without the API (e.g. Firefox)
  the buttons are disabled and a one-line note says so. Tooltip privacy note: Chrome sends speech to Google for recognition.
- **`ui_action` event:** `{action: "navigate"|"highlight"|"scroll", route?, target?, label?}`. `route` must be an in-app
  `/dev...` path, `target` a kebab-case id; anything else is ignored. The console navigates with the router, finds
  `[data-assist-id="<target>"]` (waits up to 3.5 s for the page), scrolls it into view and pulses a token-coloured outline for
  4 s (no animation with reduced motion). The answer gets a chip such as "Went to Evaluation > Compare (A/B) · highlighted
  Faithfulness" with Undo (back to the previous page).
- **`console-map.json`:** modules (id, label, route), tabs (id, label, query, route) and targets (id, label, description).
  A test checks that every `data-assist-id` in the code is in the map and the other way round. Add an id to both when you
  add an element; ids are kebab-case (dynamic ones use a prefix, e.g. `kpi-<id>`, `eval-metric-<name>`, `pipeline-step-<id>`).
