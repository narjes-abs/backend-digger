# Wrap-up TODO (final checklist before closing the project)

Plan only. Nothing here has been run yet. Rules that apply to every item: present tools, time and cost before each
section and wait for a yes; no push; no paid run without a yes; backend only via the `.venv` uvicorn with `--reload`
(ports 8000 backend, 5173 frontend); content stays generic (no names, no absolute paths, no emails).

Markers: 💲 = paid model call (needs a yes) · 🗑️ = irreversible delete (needs a yes, use a throwaway source) · ⚠️ = free but slow.
Console pages (8 rail items): Overview, Data sources, Pipeline, Playground, Evaluation, Logs, Diagrams (+ the design-system catalogue at `/dev/design-system`). The chat page is at `/`.

## Progress (run in this order; tick when done)

| # | Step | Items | Cost | Done |
|---|---|---|---|---|
| 1 | Architecture: map layers (pstack `how`) | 41 | free | ✅ (`docs/architecture-review.md`) |
| 2 | Architecture review (`improve-codebase-architecture`, backend then console frontend; owner picks suggestions) | 42 | free | ✅ (by hand, same method; `docs/architecture-review.md`) |
| 3 | Apply the picked architecture suggestions | from 42 | free | ✅ (steps 3 and 4 in the review doc, merged into local main) |
| 4 | Automated checks (pytest, tsc, vitest, lint, dead code, model file) | 1 to 5 | free | ✅ pytest 867 passed, tsc clean, vitest 663 passed, dead code 0, lint warnings only, model file 146 nodes |
| 5 | UI static checks (page-local copies, tokens, shims, labels, catalogue) | 31 to 35 | free | ✅ tokens, shims, labels done; open by decision: Evaluation Runs tab keeps page-local tiles (Evaluation tab off limits), 3 internal components without catalogue blocks |
| 6 | Free real-app checks (Overview, Map, lists, Compare, Logs, Guards, Playground custom) | 9, 16, 17, 21, 24, 26 to 28 | free | ✅ observed (`docs/wrap-up-ui-findings.md`) and the 10 fails fixed: local dates, Failures log link, path-safe messages, 24 h counts, run labels; items 9 and 27 run in step 8. Overview 168 vs 170 warnings is by design (now explained in the banner) |
| 7 | UI visual (light, dark, narrow, shared parts, time zone, Playground decision) | 36 to 40 | free | ✅ no horizontal scroll at 375 px, both themes, dialogs and folds pass; left open: Compare legend clipping (Evaluation tab, off limits), faint dark text contrast |
| 8 | Paid and deleting checks (small set, owner's yes) | 6 to 8, 10 to 15, 18 to 20, 22, 23, 25, 29, 30 | about 1 to 3 USD | ✅ 20 pass, 3 fail, 6 skipped; spend about 0.24 USD; test data cleaned up (see `docs/wrap-up-paid-checks.md`). Failures went to the fix wave |
| 9 | Adversarial risk pass (pstack `interrogate`) and duplication leftovers | 43, 44 | free | ⏳ review done (27 findings: 5 high, 12 medium, 10 low, see `docs/wrap-up-risk-review.md`); fix wave done (13 findings fixed, 14 open, listed at the end of the review); duplication leftovers (item 44) done |
| 10 | Commit hygiene (privacy scan, owner approves, no push) | 45 | free | ✅ privacy scan clean, gitleaks clean, committed locally 044945e, not pushed |
| 11 | Diagrams: finalise and minimise (deferred until the owner asks) | 46 to 49 | free | ✅ views cut to system map + user journey, model rebuilt (154 nodes, 12 areas, opens on Areas only) |

## 1. Works correctly

Approved scope for 💲 and 🗑️ items: the small set only (one small upload, one re-index, a few chat and Playground questions, an evaluation run capped at about 5 questions, deletes of own test items only). The mock feed (item 15) and larger evaluation runs need a new yes.

Automated (free, run first):

1. Backend tests pass: `backend/.venv/bin/python -m pytest -q backend`. Done when: 0 failed (list any skipped).
2. Frontend types compile: `npx tsc -b` in `frontend/`. Done when: no errors.
3. Frontend unit tests pass: `npx vitest run` in `frontend/`. Done when: 0 failed.
4. Lint and dead code are clean: `npm run lint` and `npm run dead-code` in `frontend/`. Done when: no findings, or each one is listed and decided.
5. The model file is valid: `uv run --with pyyaml python scripts/model_tree.py`. Done when: prints the tree without errors.

Real app (start backend with `.venv` uvicorn `--reload`, frontend `npm run dev`; use the `BK-verify-backend-digger` skill for the proof):

6. Chat `/`: ask a covered question. Done when: progress lines show, an answer with sources arrives, 👍/👎 saves. 💲
7. Chat failures: empty question, a prompt-injection text, a question outside the data, backend stopped mid-page. Done when: each shows a clear message (blocked / "not covered" / offline), never a blank or a stack trace.
8. Chat session: reload keeps the thread; clearing a session (`DELETE /sessions/{id}`) empties it. Done when: both behave. 🗑️ (own test session only)
9. Data sources, empty store (fresh data folder copy): page renders with an empty state, no errors. Done when: summary shows zeros and the map says "no data".
10. Data sources, upload a good file (small md or json). Done when: per-file stage progress reaches done, document and chunk counts rise, the map gains points live. 💲 (embeddings)
11. Data sources, upload a bad file (wrong type, empty, corrupt pdf, very large). Done when: it lands in Failures with a reason and a log link; other files in the same run still finish.
12. Data sources, upload while backend is down, and a second upload while one runs. Done when: error line shown / run queued or refused with a message, no half state.
13. Data sources, Re-index one source and all sources. Done when: run card shows last run time and feed link, counts stay consistent, no duplicates appear. 💲
14. Data sources, remove a duplicate document, then a whole source: confirm dialog appears, Cancel does nothing, Confirm removes it from list, chunks and map, failed delete shows an error line. Done when: all four hold. 🗑️ (throwaway source only)
15. Data sources, Mock feed (`POST /ingest/mock`) generates a messy corpus. Done when: files and `EXPECTED.txt` exist and flaws show up in Failures. 💲 (LLM per team)
16. Data sources, Map tab: Source and Health lenses, Connections Off / Selected / All, Added filter, time range in the header, click a point opens its detail panel, ask-a-question star appears. Done when: each control changes the view and the range also filters summary, sources, documents, feeds and failures. Empty range shows an empty state.
17. Data sources, Documents and Failures lists: "Show N more", log link, raw file open, local time zone on every date. Done when: each link opens the right file and times match the viewer's zone.
18. Pipeline: edit a setting, save a profile, activate, compare diff, delete a profile, invalid value, locked setting hidden. Done when: the active profile changes search and agent behaviour on the next question, invalid input shows an error, delete confirms. 🗑️ (own test profile)
19. Playground, Profile mode: ask a question. Done when: structured answer (same bubble as chat), progress lines, debug trace fold with time, tools, sources, tokens and cost. 💲
20. Playground, Custom mode: each search mode (semantic, keyword, hybrid), k, filters. Done when: results list, "no good match" callout and map link work; a nonsense query shows the callout. Free if embeddings are cached; semantic and hybrid embed the query. 💲 (tiny)
21. Playground, switching modes keeps each mode's question and results, `?mode=` and old `?tab=search` open the right mode. Done when: all three hold.
22. Evaluation, test set: add, edit and delete a question; empty test set. Done when: changes persist after reload; run button disabled or explained when empty. 🗑️ (own question)
23. Evaluation, start a run: small subset, one config, then judge and metric choices; stop or fail mid-run (bad key, model error with backup). Done when: run appears in Runs with name `<model> · <answerer>`, metrics shown, a failed run shows its reason, backup-model use is logged. 💲 (the main cost: agent answers and judge calls) ⚠️ slow
24. Evaluation, Compare: pick 2 runs and then 3+ runs, shared metrics only, "Compare without run X", winner and "Use this config" (creates a profile). Done when: chart kind switches table / lines / radar by metric count and the profile appears in Pipeline. Free (reads saved runs).
25. Evaluation, delete a run (`DeleteLink` + confirm). Done when: gone from Runs and Compare. 🗑️ (never touch `data/eval/runs/*.json` that you want to keep; delete only a run made for this test)
26. Logs: pick each area, search language (`field:value`, `time:`), autocomplete, fields, stats, raw file view, runs index, Errors fold (by code, over time, backup use). Done when: every area loads, bad query syntax shows a message, empty area shows an empty state, run label pills open the run.
27. Guards: one passed and one blocked check each appear in the guards log with run id and phase Guards (question check and ingest chunk scan). Done when: both lines exist. Free (the check is own code).
28. Overview: Now, Usage, Answers, API gaps; 24 h / 7 d / 30 d picker; links into Logs and Data sources; briefing lines; empty store and backend down fall back with a visible note. Done when: numbers match what Logs and Evaluation show for the same range.
29. Assistant panel (floating chat): ask "where do I see failed files?"; it navigates and highlights the target. Done when: route and highlight match `console-map.json`. 💲 (tiny)
30. Whole-app failure modes: backend off (every page shows an offline state, no crash loop), slow answer (spinner and the 20 s budget end in a partial answer), expired model key (error line with the code). Done when: none shows a blank page.

## 2. UI in harmony

Static (free, can be scripted by grep and the existing rules test):

31. No page-local copies: grep each console page for local tile, grid, field, fold, legend, callout and delete classes. Done when: the "still on page-local styles" list in the design-system README (`eval-bento`, `eval-attn`, double `.eval-tile`) is empty or decided.
32. Colours only from tokens: grep for hex, rgb and hsl literals outside `tokens.css`. Done when: zero hits (the one in `evaluation.css` is fixed or tokenised).
33. Re-export shims removed after Evaluation switched (`src/components/{charts,forms}/`, `dev-console/components/`). Done when: no importer left, folders deleted, tsc and vitest pass.
34. Labels match: rail labels in `registry.ts`, `console-map.json` tab and target labels, and the doc names (Playground, Data sources, Overview tabs). Done when: no module or tab has two names; a stale `vectors` or `reports` label is removed or kept only as a redirect.
35. Design-system catalogue complete: every exported component has a README row and a block on `/dev/design-system`. Done when: nothing is exported without both.

Visual (real app, wide about 1500 px, narrow pane, light and dark):

36. Every page in light and dark: no unreadable text, no hard-coded dark panel in light mode, charts keep token colours. Done when: 8 pages x 2 themes looked at, issues listed or fixed.
37. Narrow width on every page: tiles stack, tables scroll inside their card, no horizontal page scroll, rail becomes the menu. Done when: all pages pass.
38. Behaviour of shared parts: folds open on error or change, `ScrollList` header sticky and "Show N more" at the end, `Segmented` always one pressed, `ConfirmDialog` traps focus and closes on Cancel and Esc, tiles keep equal rhythm. Done when: checked once on a page that uses each.
39. Local time zone on every shown date; run labels (`RunLabel`) identical in Logs, Failures and Overview. Done when: spot-checked on three pages.
40. Decided: the unused Playground mode stays hidden (kept mounted so its question and results stay). Done when: the Playground text in `design-dev-console.md` says so and no dimmed variant is left in the code.

## 3. Architecture check

pstack (installed under `.claude/skills`) has no skill that reviews an existing codebase's architecture. Its `architect` sketches the shape before new code, `how` explains how a subsystem works (it also answers "is this the right layer"), `interrogate` reviews a change, `swarm` fans out workers. So: use pstack `how` to map, `interrogate` to challenge, and the owner's Matt Pocock skills for the architecture review itself.

41. Map layers with pstack `how`: question "does the code follow `docs/architecture.md` (core has no web code, API thin, UI only through the contract)?" on `backend/core`, `backend/api/routers` and `frontend/src/api`. Done when: a one-page answer lists each layer break with file and line.
42. Architecture review with the Matt Pocock skill `mattpocock-skills:improve-codebase-architecture` (shallow modules, deepening chances, an HTML report). Area: backend first (`backend/core/ingest`, `retrieval`, `agent`, `eval`, `llm`, `logs`, `analytics`), then `frontend/src/features/dev-console`. Fallback if more depth is wanted: `mattpocock-skills:codebase-design`. Done when: report produced, owner picks which suggestions to apply (none auto-applied).
43. Adversarial pass with pstack `interrogate` on the big uncommitted diff (ingest, logs, guards, eval, console). Done when: verdict lists confirmed risks; each is fixed or noted in `docs/status.md`.
44. Duplication leftovers: the quick wins from the 2026-10-27 duplication scan (shared formatters, threshold drift, backend time helpers). Done when: each is done or explicitly left.
45. Commit hygiene before closing: the working tree has many uncommitted changes and nothing is pushed. Done when: privacy scan (names, paths, emails, secrets, images) is clean and the owner approves a commit; push stays the owner's decision.

## 4. Diagrams (finalise and minimise)

Deferred: the owner will handle this section later. Do not start items 46 to 49 until asked.

Today: 17 PNG and draw.io views plus `system-map.html` and `user-journey.html`; the model is `system.yaml` (about 480 lines); `PENDING.md` holds about 40 open items (checkbox open) and a Done list.

46. Process `PENDING.md` into `system.yaml` with the `diagram-sync` skill. Group them by effect: (a) structural (Reports merged into Overview; Vector map merged into Data sources Overview; Test lab and Search compare merged into Playground; design system as a component library; LLM registry with fallback and sticky backup; jev picker; guards logging; mock feed; parallel ingest workers; compare rules; Evaluation Quality trends fold) change nodes and edges; (b) doc-only items (no nodes, no edges, "none new") are ticked off without a model change. Done when: every open item is either in the model or ticked as "no structure change", and the model check passes.
47. Rebuild views once: `./scripts/build_views.sh`. Done when: it finishes with no error and the date of the views is new.
48. Proposed final set (target 5 views): keep (1) `system-map.html` (interactive, the main one), (2) `user-journey.html` (the two actors), (3) `1-system-areas` (overview picture), (4) `4-slices` (slices by layer, needed for the course plan), (5) one combined detail view of the agent and retrieval path. Cut or merge: `2-system-level2` into the areas view; `3-agent-detail` and `3-retrieval-detail` into one; `3-api-detail`, `3-storage-detail`, `3-ui-detail` and `3-eval-detail` are covered by the interactive map, so cut them (their PNG and draw.io files). Done when: the owner confirms the list, then only the kept views are built (edit `scripts/build_drawio_views.py` and the Diagrams page list).
49. Diagrams page and docs follow the cut: `/dev/diagrams`, `docs/status.md` "Views" list and `scripts/README.md` name only the kept views. Done when: no link points at a removed file.

## Order, parallel work, time and cost

Order: A) Items 1 to 5 (one agent, free) → B) Items 6 to 30 need a running app, so run them one session at a time per paid check, but the free pages can run in parallel → C) Sections 2 and 4 in parallel with B (they touch different files) → D) Section 3 after B and C (reviews should see the fixed code) → E) Item 45 last.

| Work | Who | Waits for |
|---|---|---|
| Items 1 to 5 | one sonnet subagent | nothing |
| Items 31 to 35 (static UI greps) | one sonnet subagent | nothing |
| Items 36 to 39 (visual, light / dark / narrow) | one sonnet subagent in the real app | items 1 to 5 green |
| Items 9, 16 to 17, 24, 26 to 28 (free real-app checks) | one sonnet subagent | items 1 to 5 green |
| Items 6 to 8, 10 to 15, 18 to 23, 25, 29 (paid or deleting) | owner's yes first, then one sonnet subagent, run in sequence | the yes, free checks done |
| Items 46 to 49 (diagrams) | one sonnet subagent | the owner's view list (item 48) |
| Items 41 to 44 (architecture) | `how` and `interrogate` use opus per the pstack settings; `improve-codebase-architecture` runs in the main session because it asks the owner to pick | sections 1 and 2 finished |
| Item 40 and the view list in 48 | owner | nothing |

Time (wall clock, with parallel subagents): section 1 free checks about 25 minutes, paid and delete checks about 30 minutes, section 2 about 25 minutes, section 4 about 20 minutes, section 3 about 40 minutes, commit hygiene about 10 minutes. Total about 2 hours; about 3.5 hours if run one after another.

Cost (rough): free work is only Claude tokens, about 1.5 to 2.5 million tokens for the sonnet subagents (about 5 to 8 USD) plus about 0.5 million opus tokens for the reviews (about 8 to 12 USD). Paid app checks (items 6, 10, 13, 15, 19, 20, 23, 29): one small ingest, one re-index, one mock feed, a few questions and one small evaluation run, about 1 to 3 USD of model calls if kept to a small subset; a full evaluation run is the only item that can cost more, so cap it at about 5 questions. All figures are estimates, not measured; double-check the item 23 size before the yes.
