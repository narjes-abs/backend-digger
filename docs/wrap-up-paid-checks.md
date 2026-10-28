# Wrap-up step 8: paid and deleting real-app checks

Run date: 2026-10-28. Real app (frontend 5173, backend 8000), driven through the UI; `curl` and the log files were used only to read state.
Total model spend: about 0.24 USD (budget about 3 USD). No code edited, nothing committed, no server touched.

Marker: ❗️ = fail or finding, ⚠️ = caveat.

| Item | Check | Result | Evidence | Cost |
|---|---|---|---|---|
| 6 | Chat `/`: covered question, progress lines, answer with sources, thumbs up | pass | "Which endpoint creates an order from a cart..." answered with `POST /v2/checkout` and the `Idempotency-Key` header, source card "Swagger / Postman"; `POST /feedback rating=up` in api.log | about 0.004 (5,673 in / 1,065 out, gpt-5-mini) |
| 7 | Chat failures: injection text | pass | Clear red line "I can't process that message. Please rephrase your question about the APIs."; guards.log `question blocked code=injection rule=instruction_override`, agent log `status=blocked:injection`, no model call | 0 |
| 7 | Chat failures: out-of-scope question | pass | "I can only help with your backend APIs." plus follow-up chips. ⚠️ Took about 45 s and still ran a search and the agent (7,112 in / 1,958 out) before refusing | about 0.006 |
| 7 | Chat failures: empty submit | pass | Send button is disabled while the box is empty; no request is made, no blank, no stack trace. ⚠️ No message is shown (silent) | 0 |
| 27 | Guards log: one passed, one blocked | pass | Logs page shows lines "usr / Search / Guards. Run session-4wb5u49z" (raw guards line 135 and neighbour); guards.log has `question passed ... phase=Guards` and `question blocked ... phase=Guards` with the same run id | 0 |
| 8 | Reload keeps the thread | ❗️ fail | After reload the chat page is empty again (greeting only). Cause (read in code): the session id lives in a `useRef` in `ChatPage.tsx` (`session-<random>`), so reload starts a new session and the thread is not restored | 0 |
| 8 | Delete only the chat session I created | skipped | The only session delete route is `DELETE /assistant/sessions/{id}` (console assistant). The chat page has no delete or clear control and no chat session route exists, so there was nothing to delete through the app | 0 |
| 19 | Playground Profile mode: structured answer, progress, trace | pass | "Which header does a payment need?" gave a structured answer with 3 result cards; timeline of 6 steps; Debug trace fold "14.5 s, 1 tool, 8 sources, 5,814 in / 389 out tokens, $0.0022 (openai/gpt-5-mini)" | 0.0022 |
| 19 | ❗️ Profile picker content | fail (finding) | The Profile dropdown lists `default` and `hybrid-test` (mock profiles from `mocks/dev/profiles.json` via the mock `listProfiles`), not the real profiles `default` and the original profile that `/profiles` and the Pipeline page return. No "(active)" mark. The question was answered with profile id `default` | n/a |
| 20 | Custom mode, keyword | pass | "idempotency key header": 8 hits, top `acme-openapi.json paths./v2/checkout`; hit list, "Show on map" links, Raw report | 0 |
| 20 | Custom mode, semantic | pass | "refund with a saved card": 8 hits (0.54 to 0.40), 742 ms, top `payments-service.md` | about 0.000001 (one query embedding) |
| 20 | Nonsense query shows "no good match" callout | pass with ⚠️ | Keyword "zxqvbn plorf wibble gnarp 7731": 0 hits, "No hits." and the callout text is present. ⚠️ In semantic (top 0.31 `manifest.json $`) and hybrid (1 hit 0.50) the same gibberish returns a non-weak `manifest.json` chunk just above the 0.3 threshold, so no callout there | 0.000001 each |
| 29 | Assistant panel: "where do I see failed files?" navigates and highlights | ❗️ fail | The assistant navigated to `/dev/ingest?tab=sources`, a tab that does not exist (real tabs: overview, documents, failures; the Failures tab URL is `?tab=failures`). The page opened on Overview and the panel showed "Could not find Failed files on this page". Cause (read in `console-map.json`): the ingest module lists only an `overview` tab with 6 targets; the Documents and Failures tabs and the target `ingest-failed-files` (which exists in `LiveIngest.tsx`) are not in the map | about 0.0015 (2,799 in / 342 out) |
| 10 | Upload one small good file, Slow motion OFF | pass | `wrapup-test-doc.md` (268 bytes): Run progress List shows all 6 stages Done; documents 45 to 46, chunks 170 to 171, map points 170 to 171 (`/vectors/map`); run finished in 0.6 s | about 0 (1 chunk) |
| 11 | Upload an empty `.txt` | pass | `wrapup-test-empty.txt`: stage "Loading failed: file has no text", code `empty_file`; Failures tab shows it with reason, "Open error line" (`/dev/logs/raw/ingest?line=968`, matches the log), "Open original", "Open error.json". Same run's good file was reported "unchanged" and was not affected | 0 |
| 11 | Upload a wrong-type file | pass | `wrapup-test-wrong.xyz` is blocked before upload: tagged "unsupported", message "Remove the unsupported files to start."; Start stays blocked until removed. So it never reaches Failures (by design); ⚠️ the empty file is listed as "1 KB" for 0 bytes | 0 |
| 14 | Remove my own document: Cancel does nothing, Confirm removes | pass | Dialog "Remove this document? This removes wrapup-test-doc.md (1 chunks)..."; Cancel left list at 47; Confirm: gone from the Documents list, chunks 171 to 170, map points 171 to 170, `/vectors/map` has 0 `wrapup` points | 0 |
| 14 | Remove my failed test record | pass | `wrapup-test-empty.txt` removed through the same flow: documents 45, chunks 170, failed 6 (identical to the start) | 0 |
| 13 | Re-index all, once | pass | Re-index all confirm said "45 documents, 170 chunks ... Embedding calls cost money" with "Re-embed even if the file is unchanged" UNCHECKED, so it re-embeds nothing: run `419259e892c0`, 45 files, 0 chunks, 6 failed (the 6 known broken files fail again). Last run "28 Oct 20:36" with "See in Feeds"; the feed lists the run; document list (id, name, chunks, status) byte-identical to before; map 170 points, 170 unique ids; no duplicates. ⚠️ Skipped files still show "Embedded ✓" in the progress list | 0 (nothing re-embedded) |
| 18 | Pipeline: throwaway profile, edit, save, activate | pass | Duplicated the active profile, renamed to `wrapup-test`, chunk size 800 to 700, Save; `GET /profiles/<id>` showed 700 and `needs_reindex: true`, banner "This profile needs a re-index"; Make active switched the active flag (verified by `curl`). No question asked | 0 |
| 18 | Invalid value shows an error | pass | Chunk size 100000: "Maximum is 4000" under the field and "Fix 1 invalid value before saving" in the unsaved-changes bar | 0 |
| 18 | Re-activate the original, delete only `wrapup-test` | pass | the original profile active again (curl); delete dialog "Profile "wrapup-test" will be removed"; after confirm profiles are `default` and the original profile (active) only | 0 |
| 22 | Test set: add, edit, delete, persists after reload | pass | Added `q27` "wrapup test question", saved (API 27), edited text, saved, reloaded: edited text present; removed row 27 (dialog names the question), saved. `data/eval/testset.json` md5 identical to before (byte-identical, no git diff) | 0 |
| 23 | Start an evaluation run, watch progress, run in Runs with name and metrics | pass with ⚠️ | Run `20261028-193915-ea4e` "claude-haiku-5.5 · simple_rag" (hybrid, k=8, custom judge, default judge model); progress bar "15 of 52 questions" (52 = 26 questions x answer and judge steps); finished `done` in about 2 min; Runs row shows name, config chips, hit@k 1.00, faithfulness 0.99; run summary cost 0.2201. ⚠️ Deviation: the form has no subset or cost-cap field, so the run covered the whole test set (26 questions), not 5; kept cheapest answer model (Claude Haiku 5.5), simple_rag, default judge. ⚠️ The progress label says "questions" for 52 steps. No failed or stopped state occurred, so the failure-reason display was not exercised | 0.22 |
| 25 | Delete my run from the Runs tab | pass | Clicked "Delete run claude-haiku-5.5 · simple_rag", confirm; `/eval/runs` back to 12 runs, `data/eval/runs` has the same 12 files, the 7 files modified in git are unchanged in number. ⚠️ The confirm dialog does not name the run ("Delete this run?") | 0 |
| 9, 12, 30 | Empty store, backend off | skipped | As instructed (needs a data folder copy or stopping servers) | n/a |
| 24 | Compare "Use this config" | skipped | As instructed | n/a |
| 15 | Mock feed | skipped | Adds a messy corpus that cannot be removed in this pass ("delete nothing"), and the other items were enough | n/a |

## Counts

- Pass: 20 rows (including 4 pass with a caveat)
- Fail: 3 (item 8 reload keeps the thread, item 19 Profile picker lists mock profiles, item 29 assistant navigation and highlight)
- Skipped: 6 rows (item 8 session delete, 9, 12, 30, 24, 15)

## State after the checks

- Profiles: `default`, the original profile (active, as at the start).
- Test set: 26 questions, file byte-identical.
- Evaluation runs: the same 12 as at the start (my run deleted).
- Documents 45, chunks 170, failing 6, unchanged. The failure history still contains one entry for `wrapup-test-empty.txt` (run `c778af3a35b0`) and one failed-files folder, plus new failure records from the Re-index run (`419259e892c0`, the same 6 known broken files); the app has no way to delete these.
- Left in the app data on purpose: one thumbs-up feedback entry (no delete route), log lines, the feeds for the two ingest runs and the re-index run.
- Viewport reset to desktop; theme was never changed.
