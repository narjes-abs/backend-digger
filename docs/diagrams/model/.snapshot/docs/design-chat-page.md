# Chat page (user side): design spec for the demo

Status: draft for owner approval (2026-10-20). Builds the **user** page only (the developer console is separate).
Reference image: `design/reference/graph-ui-3.webp` (layout and mood; see `design-graph-view.md` for the analysis).
Marks: **[owner]** = the owner decided it; **[call]** = Claude's call, owner may change it; **[later]** = not in the demo.

## 1. Why this page exists

A developer-user asks "which APIs does feature X use?" or "what APIs would feature Y need?". The answer is not
only text: the user wants to **see the winning results itemised**, know **where each was found**, check **what
backs it up**, and then **talk about one result** without losing sight of the others. **[owner]**

Success: in one glance the user sees how many APIs were found, from which kind of source, and whether something
is missing; in one click they see the proof and can ask about it.

Anti-goals: a wall of nodes that fills the screen; a "suggest creating" card built on too little information;
a chat that forgets the other results once one is selected.

## 2. The flow **[owner]**

1. User types a question in the chat box.
2. Loading: the brain orb shows a "searching" state; status lines come from `status` events.
3. Results arrive: written answer in the chat **and** result leaves around the brain (same results, two views).
4. User selects a leaf: the second layer (evidence) fans out, and the right panel shows that result.
5. User keeps chatting: the chat is **focused on the selected leaf** but the model still knows **all found
   results**. A removable chip "Asking about: <result>" shows the focus. Removing it returns to the whole answer.
6. No result is possible: then there are no leaves, and maybe one "suggest creating" leaf (section 4).

## 3. Layout (desktop, 1440 wide) **[owner + call]**

```
+----------------------------------------------------------------------------------+
| brand        [view toolbar: zoom + / -, reset]          theme switch  search  me |
+---------------------------------------------------------+------------------------+
|                                                         |  RIGHT PANEL           |
|   (brain)  ---  [leaf 1: 2 · Swagger/Postman]  ))) arc  |  no selection: answer  |
|    orb      --  [leaf 2: 1 · Git repos]        ))) of   |   summary + coverage   |
|   purple    --  [leaf 3: Suggested: create X]  ))) evi- |  selection: API detail |
|             --  [leaf 4: ...]                  ))) dence|   + focused chat       |
|             --  [leaf 5: +3 other]                      |                        |
|                                                         |                        |
|  status line (status events while loading)              |  follow-up chips       |
|                                          [ Ask a question ............ (send) ]  |
+----------------------------------------------------------------------------------+
```

- **Brain orb** (left-centre): the LLM. States: idle, searching, answered, nothing-found. **[owner]**
- **Layer 1, result leaves**: cards joined to the orb by curved lines (like the 5 count cards in the reference).
- **Layer 2, evidence arc**: for the selected leaf, small items along an arc (like the reference's fan-out).
- **Right panel**: glass panel; contents depend on selection (section 6).
- **Chat box**: bottom, under the right panel, always visible. The conversation history shows in the right panel
  above the box (scrolls); the newest answer stays readable. **[call]**
- **Phone (390 wide)**: stacked. Orb + leaves as a horizontal row of cards on top, evidence as a list under the
  selected card, right panel content below, chat box fixed at the bottom. No horizontal scroll. **[call]**
- Dropped from the reference: playback bar, "New Simulation" button, sentiment chart. **[call]**

## 4. Layer 1: result leaves **[owner]**

One leaf = one **source group**, not one API. If two APIs are found in Swagger, one leaf "2 · Swagger/Postman"
lists both inside (shown in the right panel and in the evidence arc).

| Group | Meaning | Shown when |
| --- | --- | --- |
| `swagger_postman` | Found in an API description (Swagger / OpenAPI / Postman) | at least 1 result |
| `git_scrape` | Found by scraping company git repos (route or client code) | at least 1 result |
| `docs` | Found in uploaded docs (json, latex, text, pdf) **[call]** | at least 1 result |
| `suggested` | Nothing fits; a suggested new API to create | only when the backend marks it `enough_info: true`; otherwise not shown at all |

The groups above are **examples**: more source kinds come later (e.g. Confluence, Jira, a service catalogue).
**[owner]** So `group` is an open string, not a fixed list; the UI keeps a small registry (label, icon, token
colour) per known kind and a neutral fallback for unknown kinds. **[call]**

Rules:
- **Max 5 leaves.** If there are more groups or items than fit, the 5th leaf becomes "+N other": a fold card that
  lists each remaining item with its source as the last line. **[owner]**
- Order: highest match score first; `suggested` always last before "+N other". **[call]**
- Leaf cards grow to fit their label (200 px up to a 280 px cap); beyond the cap the label scrolls sideways
  while hovered, focused or selected, and wraps to two lines under `prefers-reduced-motion`. Same for evidence
  items. **[owner]**
- Each leaf shows: group icon, count, group label, best match strength (3-segment meter), and a small warning dot
  when sources disagree (section 6). **[call]**
- Zero results and no suggestion: no leaves; the orb shows "nothing found" and the chat says so. **[owner]**

## 5. Layer 2: evidence **[owner: "whatever is appropriate"; fields are a call]**

For the selected leaf, each evidence item is a small node on the arc. Show only the fields that exist:

- chunk snippet (2 lines) and its source file + location (page, line, path)
- owning team
- deprecation notice (amber/red tag)
- platform: web, mobile, or both
- last updated date

Max 8 items on the arc; more go into "+N more" at the arc end. **[call]**

## 6. Right panel and feature boxes

**No selection: answer view**
1. **Answer summary** (one line): "Feature X uses 3 APIs; 1 is missing, suggestion below." **[call]**
2. **Search coverage**: which sources were searched and how fresh ("Swagger indexed 2 days ago · 4 repos"). **[call]**
3. **Follow-up chips**: 3 suggested next questions. **[call]**

**Leaf selected: detail view**
1. **API detail**: method + path, title, owner team, status (active / deprecated), platforms, last updated. **[call]**
2. **Match strength** with a one-line reason ("matched on 'checkout' in path and summary"). **[call]**
3. **Sources disagree** warning when the same API differs between Swagger and git (e.g. different version). **[call]**
4. **Copy curl** example, copy button; includes the headers and the example body. **[call]**
5. **Request** and **Response** sections, collapsed until clicked **[owner]**: request headers (name, required,
   example), query fields, body (content type, field list, example JSON); responses per status code (meaning,
   example body). Missing data reads "Not documented in this source"; for a `suggested` API the shapes are the
   proposal and are labelled so. The right panel is **resizable** by a drag handle on its left edge (min 360 px,
   max the smaller of 75% of the page and 1100 px; width remembered; double-click resets; arrow keys on the
   focused handle). No Expand/Collapse buttons. "← Back to answer" and the API title row stay **sticky** at the
   top of the panel while it scrolls. Phone: no resize, full-width panel, same sticky top. **[owner]**
6. **Focused chat**: the chip "Asking about: POST /orders" above the chat box. **[owner]**

For a `suggested` leaf the evidence arc shows the `near` APIs. The detail view shows the suggested method + path, why it is suggested, and which known
APIs it would sit next to. **[call]**

**Later slices** **[later]**: thumbs up/down per answer; question history; save/share an answer.

## 7. Colours and themes **[owner: standard palette, swappable]**

- All colours live in one file, `frontend/src/design-system/tokens.css`, as **semantic tokens** (e.g. `--surface`,
  `--surface-glass`, `--line`, `--text`, `--text-muted`, `--accent`, `--brain`, `--brain-glow`, `--ok`,
  `--warn`, `--bad`, `--group-swagger`, `--group-git`, `--group-docs`, `--group-suggested`). Components use
  tokens only; no colour literals anywhere else.
- Themes are `[data-theme="..."]` blocks in the same file. The design system keeps only the two **liquid glass**
  themes: **`glass-dark`** (default) and **`glass-light`**, with effect tokens (`--glass-blur`, `--glass-saturate`,
  `--glass-highlight`, `--glass-edge`, `--radius-panel`, `--radius-card`, `--backdrop`). The flat `midnight` and
  `reference` themes were dropped (2026-10-22); an old saved value falls back to `glass-dark`. **[owner]**
- A theme switch in the top bar flips `data-theme` on `<html>` and remembers it (localStorage, wrapped in try).
- Status colours (ok / warn / bad) are used only for status.

## 8. Animation-ready, no animation yet

Animations come in a later slice **[owner, later]**: lines drawing from the brain to each leaf, leaves appearing
one by one as `result` events arrive, a ring of light turning around the brain while searching, maybe a 3D
cylinder of items (three.js, heavier). The demo prepares for this **[call]**:

- every line and card is its own SVG/DOM element with a stable `id` (e.g. `link-leaf-swagger_postman`);
- each has a `data-state`: `idle | searching | found | selected | dimmed`;
- the demo uses only simple CSS transitions (opacity, 150-250 ms) and respects `prefers-reduced-motion`.

## 9. Contract changes (additive, v1 stays) **[call]**

Request gets an optional field: `{ "session_id", "message", "focus_id"?: "string" }`. `focus_id` is the selected
result's id; the core answers about it but keeps all results of the session in context.

New event `result`, one per found or suggested API:

```json
{ "id": "r1", "api_key": "POST /orders", "group": "swagger_postman | git_scrape | docs | suggested | <any new kind>",
  "method": "POST", "path": "/orders", "title": "Create order",
  "score": 0.91, "match_reason": "string",
  "team": "string?", "status": "active | deprecated", "platforms": ["web", "mobile"],
  "last_updated": "2026-09-30?", "conflict": "string?",
  "evidence": [ { "kind": "chunk | spec | code", "source": "string", "location": "string", "snippet": "string" } ],
  "suggestion": { "enough_info": true, "why": "string", "near": ["r1"] },
  "request": { "headers": [{ "name": "Authorization", "required": true, "example": "Bearer <token>" }],
               "query": [], "body": { "content_type": "application/json", "fields": [], "example": {} } },
  "responses": [{ "status": 201, "description": "Session created", "example": {} }] }
```

`done` gets optional `follow_ups: ["string"]` and `coverage: [{ "source": "string", "indexed_at": "string" }]`.
These go into `contract.md` when the demo is approved.

Stream order **[call]**: `status` → `result`s (one by one) → `token`s → `done`. No `result` after `done`. The UI
places leaves as results arrive and recomputes the fold each time (leaves may reflow while loading). The same API
found in two sources is sent as **two** `result`s (one per group) that share `api_key` (e.g. `"POST /orders"`);
each carries `conflict` when they differ. `focus_id` is a result `id`; the panel shows the other copy as
"also found in git". `curl` is not sent: the UI builds it from method + path with base `https://api.example.com`.

## 10. Mock scenarios (files in `mocks/conversations/`)

Event lists in the contract shape; the UI picks one with `?scenario=<name>` and a small dev dropdown. **[call]**
Domain: an online shop's "checkout with saved card" feature. **[call]**

1. `normal`: 3 groups (2 Swagger, 1 git, 1 docs), answer text, follow-ups.
2. `many`: 10 results over 7 source kinds (adds e.g. `confluence`, `jira`, `service_catalog`), so the "+N other" fold appears; one deprecated API; one conflict.
3. `suggest`: nothing found, `suggested` leaf with `enough_info: true`.
4. `nothing`: nothing found, no suggestion; chat-only answer.

Focused follow-ups: each scenario includes one canned reply for a focused question (any `focus_id`).

## 11. Build notes for the builder

- Stack **[owner]**: Vite + React + TypeScript in `frontend/`; keep the existing `src/` READMEs (scaffold in a
  temp folder and copy in). No CSS framework, no graph library: hand-placed SVG with computed positions. The
  graph library choice stays open (`design-graph-view.md`). **[call]**
- Structure: `src/api/` (client with mock/real switch; mock replays a scenario with small delays),
  `src/features/chat-page/` (page, graph canvas, right panel, chat), `src/components/`, `src/design-system/tokens.css`.
- Shared types: Claude writes `src/api/types.ts` (contract shapes) during setup, before the agents start;
  neither agent changes it. **[call]**
- Pure logic (grouping, max-5 fold, ordering, hide-suggested rule) in one small module with unit tests (Vitest).
- Done when: `npm run build` and the tests pass; the 4 scenarios work at 1440 and 390 wide with no horizontal
  scroll; both themes render; a leaf can be selected and a focused question gets the canned reply.
- Team plan **[call]**: 2 build agents on Sonnet in parallel, split by files (A: page frame, right panel, chat,
  api client, mocks, tokens; B: graph canvas, leaves, evidence arc, grouping module + tests). Claude reviews
  screenshots. No design-taste-frontend run.

## 12. Left to decide later

- Real retrieval scoring and what "enough info" means for a suggestion (core side, slice S3/S4).
- Light theme, animations, history, feedback (later slices).
- Whether the developer console reuses this frame.
