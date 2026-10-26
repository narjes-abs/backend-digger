# Contract between the core and any UI

The backend core and every UI (the React app, a test script, a temporary Chainlit or Streamlit page) talk only
through this contract. The mock data in `mocks/` uses exactly these shapes, so the demo UI and the real app are
interchangeable. Version 1. Change it only by adding fields, never by renaming or removing them.

> Change (2026-10-25, additive, v1 stays): the chat page adds the optional request field `focus_id`, the event type
> `result`, and the optional `done` fields `follow_ups` and `coverage` (details below; design in
> `design-chat-page.md` section 9). Backend models: `backend/core/contracts/chat_events.py`; TypeScript:
> `frontend/src/api/types.ts`.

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
| `status` | `{ "stage": "retrieving" \| "thinking" \| "calling_tool" \| "writing", "label": "string" }` | Progress indicator |
| `source` | `{ "id": "string", "title": "string", "location": "string", "snippet": "string", "score": 0.0 }` | A retrieved passage shown under the answer |
| `tool_call` | `{ "call_id": "string", "name": "string", "args": {} }` | A tool is being called |
| `tool_result` | `{ "call_id": "string", "name": "string", "ok": true, "result": {}, "ms": 0 }` | Shown in the UI as a result card |
| `result` | `ResultData` (see below), one per found or suggested API | A leaf in the results graph and its detail panel |
| `token` | `{ "text": "string" }` | A piece of the answer text |
| `error` | `{ "code": "string", "message": "string", "recoverable": true }` | Any failure; the stream then ends with `done` |
| `done` | `{ "message_id": "string", "usage": { "input_tokens": 0, "output_tokens": 0 }, "follow_ups": ["string"], "coverage": [{ "source": "string", "indexed_at": "string" }] }` | End of the answer; `usage`, `follow_ups` and `coverage` are optional |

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

Stream order for the chat page: `status` then `result`s (one by one) then `token`s then `done`; no `result` after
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
