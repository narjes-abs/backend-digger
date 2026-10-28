# Contract between the core and any UI

The backend core and every UI (the React app, a test script, a temporary Chainlit or Streamlit page) talk only
through this contract. The mock data in `mocks/` uses exactly these shapes, so the demo UI and the real app are
interchangeable. Version 1. Change it only by adding fields, never by renaming or removing them.

> Change (2026-10-25, additive, v1 stays): the chat page adds the optional request field `focus_id`, the event type
> `result`, and the optional `done` fields `follow_ups` and `coverage` (details below; design in
> `design-chat-page.md` section 9). Backend models: `backend/core/contracts/chat_events.py`; TypeScript:
> `frontend/src/api/types.ts`.

> Change (2026-10-25, additive, v1 stays): structured answers. New event type `answer` (one per turn, before the
> plain-text `token`s), new optional `done` field `answer_check`, new endpoint `POST /feedback`. The plain-text
> `token` stream stays, so older UIs, the eval runner and the Playground keep working. Design: the chat on
> 2026-10-25 (detailed answer shape B, self-check loop); backend models in `backend/core/contracts/chat_events.py`.

## Request

```json
{ "session_id": "string", "message": "string", "focus_id": "string?" }
```

`focus_id` (optional) is the id of the selected `result`; the answer focuses on it but keeps all results of the
session in context.

## Response: a stream of events

Each event has the same envelope:

```json
{ "v": 1, "session_id": "string", "seq": 0, "type": "token", "data": {} }
```

`seq` counts up from 0 within one answer, so a UI can detect gaps.

| `type` | `data` | Used for |
| --- | --- | --- |
| `status` | `{ "stage": "retrieving" \| "thinking" \| "calling_tool" \| "writing", "label": "string", "step"?: "understand" \| "rephrase" \| "search" \| "lookup" \| "owner" \| "gaps" \| "compare" \| "check" \| "recheck" \| "write" }` | Progress indicator; `step` is a stable id the chat page words for users (`label` stays for logs and other clients) |
| `source` | `{ "id": "string", "title": "string", "location": "string", "snippet": "string", "score": 0.0 }` | A retrieved passage shown under the answer |
| `tool_call` | `{ "call_id": "string", "name": "string", "args": {} }` | A tool is being called |
| `tool_result` | `{ "call_id": "string", "name": "string", "ok": true, "result": {}, "ms": 0 }` | Shown in the UI as a result card |
| `result` | `ResultData` (see below), one per found or suggested API | A leaf in the results graph and its detail panel |
| `answer` | `AnswerData` (see below) | The structured answer; at most one per turn, sent before the `token`s |
| `token` | `{ "text": "string" }` | A piece of the answer text |
| `error` | `{ "code": "string", "message": "string", "recoverable": true }` | Any failure; the stream then ends with `done` |
| `done` | `{ "message_id": "string", "usage": { "input_tokens": 0, "output_tokens": 0, "by_model": [...] }, "follow_ups": ["string"], "coverage": [{ "source": "string", "indexed_at": "string" }], "answer_check": { "status": "pass \| retried \| partial \| skipped", "attempts": 1, "reasons": ["string"], "ms": 0 }, "model": "string" }` | End of the answer; `usage`, `follow_ups`, `coverage`, `answer_check` and `model` are optional. `model` (additive): registry id of the model that actually answered (the backup's after a provider fallback), for pricing; omitted when unknown |

`ResultData` (`result` event):

```json
{ "id": "r1", "api_key": "POST /orders", "group": "swagger_postman | git_scrape | docs | suggested | <any new kind>",
  "method": "POST", "path": "/orders", "title": "Create order", "score": 0.91, "match_reason": "string",
  "team": "string?", "status": "active | deprecated", "platforms": ["web", "mobile"],
  "last_updated": "2026-09-30?", "conflict": "string?",
  "evidence": [{ "kind": "chunk | spec | code", "source": "string", "location": "string", "snippet": "string" }],
  "suggestion": { "enough_info": true, "why": "string", "near": ["r1"] },
  "request": { "headers": [{ "name": "Authorization", "required": true, "example": "Bearer <token>" }],
               "query": [], "body": { "content_type": "application/json", "fields": [], "example": {} } },
  "responses": [{ "status": 201, "description": "Session created", "example": {} }] }
```

`AnswerData` (`answer` event). The model writes the fields marked (M); code fills the fields marked (C) from the
matched `result`s, so they never contain file names and always agree with the map:

```json
{ "kind": "search | how_to | question | clarify | unrelated | no_answer",          (M)
  "headline": "One sentence, the answer itself",                                    (M)
  "confidence": "strong | weak",                                                    (C) weak = only weak matches
  "numbered": false,                                                                (C) true when kind = how_to
  "items": [{ "label": "Checkout", "api_key": "POST /v2/checkout",                  (M)
              "detail": "pays for the cart, creates the order",                     (M)
              "missing": false,                                                     (M) true = API does not exist yet
              "replaced_by": "GET /v2/customers/{id}",                              (M) optional
              "result_id": "r1",                                                    (C) id of the matching result
              "status": "active | deprecated" }],                                   (C) from that result
  "more_count": 0,                                                                  (C) items cut by the 5-item cap
  "warnings": ["string"],                                                           (M) + (C) deprecated notes
  "not_covered": ["string"],                                                        (M) + (C) parts with no evidence
  "choices": ["string"],                                                            (M) only for kind = clarify, 2-3
  "sources": ["swagger_postman", "docs"],                                           (C) group keys of used results
  "feedback": true }                                                                (C) show thumbs buttons
```

`api_key` is optional (left out when an item names no API). A `result` sent in this turn may be a result from an
earlier turn of the same session, re-sent before `answer` because an item points to it, so every `result_id` in the
answer is on the map. A replacement named only in a deprecation note goes into the deprecated item's `replaced_by`
(a found `api_key` or a plain `METHOD /path`), not into its own item.

Rules: at most 5 `items`; deprecated items are never the ones cut (overflow becomes `more_count`, shown as "+N more
on the map"). `unrelated` and `clarify` carry no `items` and no `sources`. No file names or paths anywhere in
`AnswerData`; `sources` are group keys the UI turns into labels (Swagger / Postman, Docs, ...).

`done.usage` counts every paid call of the turn (agent run, query translation, follow-up suggestions, the jev picker,
the answer check's retry and rewrite). `by_model` (additive) splits the totals:
`[{ "use": "chat | crag | jev | ...", "model": "string | null", "input_tokens": 0, "output_tokens": 0 }]`, one entry
per use and model that answered; price each entry at its own model (`null`: at `done.model`). Without `by_model`
(older backends) price the totals at `done.model`. An answer-check retry that missed its deadline is not in `done`
(it is in the logged `turn` line).
`GET /feedback?rating=up|down&limit=50` returns `{ "rows": [...] }` (newest first, thumbs-down first), the same rows
the developer console's Answer check report lists.

`POST /feedback` request `{ "session_id": "string", "message_id": "string", "rating": "up | down", "comment": "string?" }`,
response `{ "ok": true }`. The backend stores it with the turn's question, answer and result ids.

Stream order for the chat page: `status` then `result`s (one by one) then `answer` then `token`s then `done`; no `result` after
`done`. The same API found in two sources is two `result`s sharing `api_key`.

## Rules

1. Every answer ends with exactly one `done`, even after an `error`.
2. Order is free except: `tool_result` after its `tool_call`; `done` last.
3. Errors are events, never exceptions that break the stream.
4. All text is UTF-8 plain text. The UI decides how to render it.
5. Mock files in `mocks/` are lists of events, one file per scenario (a normal answer, a tool call, an error, an
   empty result, a slow answer).

## Ingest (planned, added in slice A)

Upload: `multipart` with one or more files (json, latex, text, pdf). Events use the same envelope; new `type`s:

| `type` | `data` | Used for |
| --- | --- | --- |
| `ingest_progress` | `{ "file": "string", "stage": "received" \| "loading" \| "chunking" \| "embedding" \| "writing_vectors" \| "saving", "status": "waiting" \| "running" \| "done" \| "failed", "done": 0, "total": 0, "message": "string" }` | One line per stage in the add-data panel; sent when a stage changes status (and every few batches while embedding) |
| `ingest_error` | `{ "file": "string", "code": "string", "message": "string" }` | A file that could not be processed; other files continue |
| `ingest_done` | `{ "files": 0, "chunks": 0, "failed": 0 }` | End of an upload |

### How the add-data panel shows progress

One row per file, one line per stage, in this order: received, loading, chunking, embedding, writing_vectors, saving.

| `status` | Icon | Example line |
| --- | --- | --- |
| done | ✓ | ✓ File received · ✓ Loaded |
| running | spinner | ⟳ Embedding 120 / 340 chunks |
| waiting | ○ | ○ Write to vector store |
| failed | ✕ | ✕ Saving failed: disk full · Retry |

A failed stage stops that file only; the other files continue (rule: one bad file never stops the rest). The
status is also saved in the document records, so the panel shows the right state after a page reload.
