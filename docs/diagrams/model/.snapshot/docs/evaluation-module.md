# Evaluation module: build spec

Status: backend built (2026-10-22), UI built; agent answerer and `tools` group added 2026-10-25. Owner decisions: "try it" (Playground: Profile and Custom modes) is separate from
"measure it" (new **Evaluation** module: Test set, Runs, Compare A/B); Evaluation → Runs → Quality trends shows trends. Comparing is a
must; analytics principle in `design-dev-console.md` (summary first, best by metric named, details folded).

## Metric groups (course levels)

| Group | Metrics | Needs | Cost |
| --- | --- | --- | --- |
| `retrieval` | hit@k, recall@k, MRR | `expected_apis` / `expected_sources` per question | free, deterministic |
| `ragas` | context_precision, context_recall | `reference` answer + judge LLM | judge calls |
| `ragas` | faithfulness, answer_relevancy | generated answer (simple RAG chain or the agent) | judge + answer calls |
| `ragas` (optional) | semantic_similarity, factual_correctness | generated answer + `reference` answer (null for a question without one) | answer calls; factual_correctness also a judge call, semantic_similarity only 2 embeddings |
| `tools` | tool selection, argument match, no-tool cases, calls per question | the `agent` answerer + `expected_tools` per question | free, deterministic |

Targets (course 3.6.3): faithfulness >= 0.8 good, < 0.6 problem; context metrics < 0.7 = fix retrieval first.
Status per value: `good` / `warn` / `bad` by these targets (retrieval: hit@k >= 0.8 good, < 0.6 bad).

## Answerers

- `simple_rag`: course Part 3.5 chain: retrieve (profile's modes/k) → prompt "answer only from the context, cite
  sources" → the `eval_answer` model (backup on provider errors). Baseline for A/B.
- `agent`: runs `chat()` (docs/agent-module.md) per question in a fresh session (`eval-<run_id>-<question id>`, in-memory
  checkpointer, so eval sessions never touch the chat history database). From the events it collects the tool calls
  (`tool_call`: name + args), the answer (`token`s) and the retrieved chunks (`source` events; full text read from the
  keyword store), so retrieval and RAGAs metrics work for the agent too. Tokens: the `done` event's usage covers the
  agent's own model calls; query translation (rewrite/split) and the follow-up suggestions run on a second model
  instance whose usage the runner counts separately and adds to tokens and cost. Not used by the agent: `modes`,
  `k` and `fusion_weight` (the agent chooses its own searches); they stay in the config for the record.
  Agent cost per question: query split (up to 1 model call, 6+ word questions) + tool pick (exactly 1; one reply names
  all tools) + answer (1) = 2 model calls plus the split, tool calls 1 to 4 free (parallel, run in code), and a CRAG
  retry (0 to 1) when the answer check fails. One tool round only (docs/agent-module.md); the v1 loop took 1 to 4 pick turns.

## Test set

`data/eval/testset.json` (owner edits; tracked in git so every clone has the same test set): list of
`{ "id", "question", "expected_apis": [], "expected_sources": [], "reference": "", "expected_tool": null, "expected_tools": null, "tags": [] }`.
Starter set: 12 questions on `data/raw/sample` (incl. one with no answer in the corpus, e.g. "E-4012") plus 14 tool cases
(`t01`..`t14`, tag `tools`).

`expected_tools` is a list of `{ "name", "args"? }`; `[]` = no tool expected; `null` = tools not checked for this
question. The older single `expected_tool` string is still read when `expected_tools` is null. Args are partial and
lenient: a string value passes when the called value contains it (case-insensitive), other values must be equal.

Tool cases follow the course rules: easy / medium (misleading wording) / hard (blended intents, several calls) /
edge (jokes, "delete my account", off-domain), and always include no-tool cases, because calling a tool when none
is needed is as wrong as missing one. The 14 cases: t01-t03 easy (find_api, who_owns, search), t04-t06 medium
("look up how an order gets cancelled" lures find_api; "who do I page when POST /v2/checkout is down" names an endpoint
but asks for an owner; "is there an endpoint for push notifications" = suggest_missing_api), t07-t09 hard (two tools
each), t10-t13 edge no-tool (greeting, joke, "Delete my account.", weather in Berlin), t14 edge (undocumented
`DELETE /v2/customers/{customerId}`: a lookup is right, an invented answer is not).

## Run (stored in SQLite `data/db/eval.sqlite`, also exported as JSON under `data/eval/runs/<run_id>.json`)

```json
{
  "run_id": "string", "label": "string", "started_at": "iso", "finished_at": "iso", "status": "running|done|failed",
  "config": { "answerer": "simple_rag", "modes": ["hybrid"], "k": 8, "fusion_weight": 0.5,
              "chat_model": "string", "chat_backup": "string", "judge_model": "string", "judge_backup": "string",
              "groups": ["retrieval", "ragas"], "testset": "ts-<12 hex> (test set id)" },
  "testset": "ts-<12 hex> | null",
  "summary": { "retrieval": { "hit_at_k": 0.0, "recall_at_k": 0.0, "mrr": 0.0 },
               "ragas": { "faithfulness": 0.0, "answer_relevancy": 0.0, "context_precision": 0.0, "context_recall": 0.0,
                          "semantic_similarity": 0.0, "factual_correctness": 0.0 /* only when chosen */ },
               "status": { "<metric>": "good|warn|bad" }, "weakest": ["question ids"],
               "cost_usd": 0.0, "tokens": { "input": 0, "output": 0 }, "ms_avg": 0 },
  "rows": [ { "question_id": "string", "question": "string", "retrieved": [ { "id", "source", "location", "api_key", "score" } ],
              "answer": "string", "model": "string (answering model, after any fallback)", "metrics": { "<metric>": 0.0 }, "judge_notes": { "<metric>": "string" }, "ms": 0, "error": null } ]
}
```

A metric that cannot run (missing reference, answerer off) is `null`, never 0.

Agent runs add to every row `"tools": { "called": [{ "name", "args" }], "expected": [...] | null, "over_call": n | null }`
and, with the `tools` group, the row metrics `tool_selection` and `args_match`; the summary gets
`"tools": { "selection_accuracy", "args_accuracy", "no_tool_accuracy", "avg_calls" }`.

**Answer format and answer check** (2026-10-25). Every run records `answer_format` (top level and in `config`):
`"structured-v1"` for agent runs (the agent writes the structured answer, checked and maybe retried), `"free-text"`
otherwise; runs stored before the field existed load as `"free-text"` (`EvalRunStore` fills it in list and detail).
Every row has `"answer_check": { "status", "attempts", "reasons" }` copied from the agent's `done.answer_check`
(`null` for the simple RAG answerer). The summary gets `"answer_check": { "pass_first_pct", "retried_pct",
"partial_pct" }`: percent of the checked questions (status pass, retried or partial; skipped is not checked), `null`
when no question had a check. Agent token counts include the check's retry and rewrite calls (`done.usage`), counted
once.

**Test set id** (2026-10-25). A run's `testset` is a short hash of its test set's (question id, question) pairs,
order-free (`id_of_testset` in `compare.py`): recorded in `config.testset` when the run starts; for runs stored before
that, computed from the rows' questions; `null` when a run has no rows. `GET /eval/runs` and `GET /eval/runs/{id}`
return it as top-level `testset` (the console filters runs by it). Editing a question's text gives a new id.

## Tools group (`core/eval/tool_metrics.py`, pure)

Per question: `tool_selection` is 1 when the set of called tool names equals the expected set (no-tool case: 1 only when
nothing was called), else 0; `args_match` is the share of expected argument checks the matching call satisfied (null
when the case has none; one call serves one expectation); `over_call` is the number of calls beyond the expected
count (kept in the row's `tools`, not in `metrics`, so it does not lower the question's mean). Summary:
`selection_accuracy` (mean of `tool_selection` over questions that check tools), `args_accuracy` (mean of `args_match`),
`no_tool_accuracy` (selection on the no-tool questions only), `avg_calls` (calls per answered question, all questions).
Targets: selection and no-tool accuracy good >= 0.85, bad < 0.7; args accuracy good >= 0.8, bad < 0.6. `avg_calls`
has no target and is lower-is-better in Compare (a delta of -1 is green and it wins when it falls).
Only rows that finished without error are counted. The tools group needs `answerer: "agent"` (422 otherwise).

## API (thin, in `backend/api/app.py`)

- `GET  /eval/testset` → test set; `PUT /eval/testset` → replace (validated).
- `POST /eval/runs` body `{ label?, answerer: "simple_rag" | "agent" | "none", modes, k, fusion_weight?, groups: retrieval | ragas | tools, max_cost_usd? }` → `{ run_id }` (`tools` without `agent` → 422; `max_cost_usd` stops the run and marks it failed when the estimate passes it); runs in a background
  thread; progress via `GET /eval/runs/{run_id}` (`status`, `done`, `total`).
- `GET  /eval/runs` → list (run_id, label, started_at, status, config, summary, answer_format, testset).
- `GET  /eval/runs/{run_id}` → full run.
- `GET  /eval/compare?a=<run_id>&b=<run_id>` → `{ a, b, metrics: [ { group, name, a, b, delta, better: "a|b|tie" } ],
  flipped: [ { question_id, metric, a, b } ], verdict: "string", note?, format_mismatch: bool,
  formats: { a, b } }`. `format_mismatch` is true when the runs' `answer_format` differ (a free-text run against a
  structured one: answer metrics are not like for like); `a` / `b` also carry `answer_format`. When the runs answered different question sets, retrieval and RAGAs means are recomputed over the questions both answered and `note` says so; tools metrics have no counterpart in a run without the agent, so they show "–" and are not a win.
- `POST /eval/compare-many` body `{ "run_ids": [...] }` (2-20 different ids of finished runs) → `{ runs: [ { run_id,
  label, started_at, answer_model, judge_model, answer_format, testset, questions, metrics: { <metric>: mean }, own_metrics: { <metric>: mean },
  overall, passes, bad_metrics, cost_per_question } ], shared_metrics, best_by_metric: { <metric>: run_id }, winner,
  warnings: [ { kind, text } ] }` (`compare_many` + `load_for_compare` in `compare.py`, pure).
  - Metrics: the run summary means (retrieval, RAGAs, tools) that **all** selected runs have; higher is better.
    `avg_calls` is left out (lower is better, not on a 0-1 scale); latency and cost are not part of the score.
    `metrics` holds only those shared metrics; `own_metrics` holds every value the run has (also `avg_calls` and metrics another
    run lacks). The UI reads `own_metrics` so it can say which metrics were left out and suggest "Compare without run X".
  - `overall` = mean of the shared metrics (0-1). `bad_metrics` = shared metrics below their THRESHOLDS bad value;
    `passes` = none. **Winner** = the passing run with the highest `overall`; `null` when no run passes.
    `best_by_metric` = the run with the highest mean per metric (the first one on a tie).
  - `answer_model` = `config.chat_model`, `judge_model` = `config.judge_model` (`null` when absent, e.g. older or
    retrieval-only runs); `questions` = rows; `cost_per_question` = `summary.cost_usd / questions`.
  - Warnings: `judge_differs` (two different non-null judge models), `testset_differs` (different `testset` ids),
    `format_differs` (different answer formats), `too_few_questions` (one per run with fewer than 5 questions).
  - 400 with a readable `detail`: fewer than 2 or more than 10 ids, an id given twice, unknown ids, or a run that is
    not `done` (running or failed). `GET /eval/compare` stays for two runs.
- `DELETE /eval/runs/{run_id}`.

## Files

```
backend/core/eval/
  __init__.py
  testset.py            load/validate/save test set; starter set writer
  retrieval_metrics.py  hit@k, recall@k, MRR (pure)
  ragas_metrics.py      RAGAs wrapper (LangChain LLM/embeddings via OpenRouter); per-row scores + judge notes
  simple_rag.py         course Part 3.5 chain (LangChain), returns answer + contexts + usage
  tool_metrics.py       tool selection / argument match / no-tool accuracy (pure)
  runner.py             run_eval(config) -> run; progress callback; cost from usage; agent answerer
  run_store.py          SQLite + JSON export
  compare.py            compare(a, b), compare_many(runs), test set id (pure)
backend/tests/ test_eval_*.py   (fake LLM/embeddings; no API calls)
frontend/src/features/dev-console/modules/evaluation/   (Test set, Runs, Compare tabs)
```

Logs: `get_logger("agent")` for answers, a new area `eval` if needed (add to `core/logs` AREAS).

## Implementation notes

- RAGAs 0.4.3 (legacy LangChain-wrapper metrics `Faithfulness`, `ResponseRelevancy` (strictness 1),
  `LLMContextPrecisionWithReference`, `LLMContextRecall`). It cannot be imported with langchain-community 0.4 as
  is (a removed Vertex module); `ragas_metrics._import_ragas` adds a stub. RAGAs does not expose judge reasoning for
  these metrics, so `judge_notes` are null (an error message when a metric failed).
- Judge modes (`judge_mode` in the run config, recorded in the run's config, default `single`): `single`
  (`ragas_metrics.single_call_scorer`) scores all four RAGAs metrics with ONE structured-output judge call per question.
  The judge returns verdicts only (claims supported or not, a useful flag per numbered chunk, found or not per reference
  sentence, and the question the answer responds to); the numbers are computed in code: faithfulness = share of
  supported claims, context_recall = share of reference sentences found, context_precision = RAGAs average precision
  over the useful chunks, answer_relevancy = cosine similarity of the question and the generated question embeddings.
  `ragas` keeps stock RAGAs (k + 4 judge calls per question: faithfulness 2, relevancy 1, recall 1, precision 1 per
  chunk). Runs saved before the switch count as `ragas`; Compare warns (`judge_mode_differs`) when the selected runs
  used different modes, since their scores are not directly comparable.
- Choosing RAGAs metrics (`ragas_metrics` in the run config, default null = the four standard ones; ignored without the `ragas`
  group): a non-empty subset of faithfulness, answer_relevancy, context_precision, context_recall and the two optional
  Generation metrics semantic_similarity and factual_correctness (opt-in, never part of the default). Only the chosen
  metrics are scored, stored per row and summarized (the others are absent, like any unmeasured metric, so Compare shows
  them as not comparable). `single` still makes ONE call per question but asks only for the verdicts and material the
  chosen metrics need; stock `ragas` simply makes fewer calls. The run config records the list (null when exactly the default four).
- Optional Generation metrics (they give the Compare page's Generation phase a radar, which needs 3+ metrics). Both read the
  generated answer (`ANSWER_METRICS`, so the simple RAG answerer generates it) and compare it with the question's
  `reference`; a question without a reference gets null (skipped, never 0, no call made), and the summary averages the
  questions that had one. `semantic_similarity` = cosine similarity of the answer and reference embeddings (stock
  `SemanticSimilarity` in `ragas` mode; no judge call in `single` mode). `factual_correctness` = F1 of claim precision
  (share of the answer's claims the reference backs) and recall (share of the reference's claims the answer states);
  in `single` mode the same one judge call also returns `answer_claims` and `reference_claims` (`JudgeVerdictsFull`; the
  default four-metric call and its schema are unchanged), in `ragas` mode it is stock `FactualCorrectness` (4 calls).
  Runs saved before they existed simply lack the keys: they load and compare as before (a metric one run lacks is not
  in the shared pool, so a pair gets a Generation radar only when both runs have 3+ shared Generation metrics).
  In the current test set 12 of 26 questions have a `reference` (the tool and no-tool cases do not), so these two metrics
  average over those 12.
- Models: the profile's LLM step (docs/agent-module.md, "Models, backups and fallback"). Answers use the
  `eval_answer` use (model, backup, effort; default GPT-5 mini, backup Claude Haiku 5.5, low), the RAGAs judge the
  `eval_judge` use (default Gemini 2.5 Flash, backup GPT-5 mini, low); the agent answerer's answer-check retry uses
  `crag`. A provider error (5xx, 408, 429, timeout, connection) switches that call to the backup and logs
  `WARN [eval] model_fallback use=.. main=.. backup=.. reason=..`. `JUDGE_MODEL`, `EVAL_REASONING_EFFORT` and the
  `*_PRICE_*` variables are no longer read.
- Cost = tokens x the registry price (`core/llm/registry.py`) of the model that actually made the call: simple-RAG
  answers per row (the row's `model`), agent answers by `done.model` (the answer-check retry's share is priced at
  that model too), query translation and judge calls by the model name their usage handlers saw (unknown names at
  the use's main model).
- `answerer` is `simple_rag` or `none` (retrieval + context metrics only). A generated answer is only produced when
  the `ragas` group is on. `retrieval` metrics are null only for questions with neither `expected_apis` nor
  `expected_sources` (file names, e.g. `webhooks.md`). A chunk is relevant if an expected API equals its `api_key` or is
  in its `apis_mentioned`, or if its `source` is an expected source; recall@k = share of expected items (APIs + sources) found.
- Status thresholds (`core/eval/compare.py`): hit@k / recall / MRR / faithfulness / answer_relevancy good >= 0.8,
  bad < 0.6; context_precision / context_recall good >= 0.7, bad < 0.5; semantic_similarity good >= 0.8, bad < 0.6; factual_correctness good >= 0.7, bad < 0.5.
- `run_eval(..., max_cost_usd=)` stops a run and marks it failed when the estimate passes the cap.
- Progress: `done` / `total` count steps (answer step + scoring step per question).

## First results

12 starter questions, k 5, gpt-5-mini as chat and judge, groups retrieval + ragas.

| Metric | baseline hybrid | semantic only |
| --- | --- | --- |
| hit@k | 1.00 | 1.00 |
| recall@k | 1.00 | 1.00 |
| MRR | 0.89 | 0.93 |
| faithfulness | 0.60 | 0.80 |
| answer_relevancy | 0.54 | 0.58 |
| context_precision | 0.94 | 0.90 |
| context_recall | 0.92 | 0.92 |
| cost (USD) | 0.085 | 0.089 |

Verdict: "B wins 3 of 7 metrics; biggest gain faithfulness +0.19". Weakest questions: q12 (no-answer), q10 (open
question in the docs), q05. Answer relevancy is low in both runs: the RAGAs metric scores "I don't know" style and
cited answers down, so read it together with the weakest list.


## Agent v1 against the simple RAG baseline (2026-10-25)

Agent run "agent v1": 26 questions (12 starter + 14 tool cases), groups retrieval + ragas + tools, `CHAT_MODEL` and judge
gpt-5-mini (low reasoning effort), cost $0.276 (cap $0.28) and about 15 s per question. Baseline: "baseline hybrid"
(simple_rag, 12 questions, k 5, $0.085). Compare uses the 12 shared questions for retrieval and RAGAs.

| Metric (12 shared questions) | simple_rag baseline | agent v1 |
| --- | --- | --- |
| hit@k | 1.00 | 0.91 |
| recall@k | 1.00 | 0.91 |
| MRR | 0.89 | 0.82 |
| faithfulness | 0.60 | 0.57 |
| answer_relevancy | 0.54 | 0.57 |
| context_precision | 0.94 | 0.87 |
| context_recall | 0.92 | 0.88 |

Verdict: "A wins 6 of 7 metrics" (the baseline); only answer relevancy is better for the agent. Retrieval is slightly
weaker because the agent picks its own searches (and often finds the answer with `find_api` / `who_owns`, whose chunks count
as retrieved only when they carry the expected API). Tools (agent only, 14 tool cases): selection accuracy 0.64 (bad,
target 0.85), argument accuracy 0.90 (good), no-tool accuracy 0.75 (warn), 1.85 calls per question on average.

What the tool cases showed: the agent over-calls. "Delete my account." made it call four tools (search twice, who_owns,
suggest_missing_api); t03, t04 and t08 added a tool beyond the expected set; "Is there an endpoint that sends push
notifications" used search + find_api instead of `suggest_missing_api`. Greeting, joke and weather were handled
without a tool. Next step: tighten the system prompt (decline account actions without searching; use
`suggest_missing_api` for "is there an endpoint for X"), then re-run as "agent v2" and compare against "agent v1".
Note that some expectations (t03, t09) are debatable: a search plus a lookup can be a fair answer; tune the test set only
with a stated reason, not to raise the score.

## Agent v1 → v2 diagnosis

Run "agent v1" (selection 0.64, no-tool 0.75, faithfulness 0.54) against the tool cases. Only rows with a tool miss are listed.

| Row | Expected | v1 called | Cause | Fix |
| --- | --- | --- | --- | --- |
| t03 verify a webhook | search | search x3, who_owns | extra "double check" owner call nobody asked for; invented file names in queries | prompt: call only the tools the question asks for; `who_owns` only when an owner is asked |
| t04 "look up how an order gets cancelled" | search | search x2, suggest_missing_api | "look up" read as a gap question | `search_knowledge_base` described as the tool for "look up / find out how"; `suggest_missing_api` not for plain lookups |
| t06 "is there an endpoint for push notifications" | suggest_missing_api | search x2, find_api (guessed path) | existence question routed to search; `find_api` with a guessed path | `suggest_missing_api` described as the tool for "is there an endpoint for X"; `find_api` only for a path in the user's message |
| t08 mobile checkout endpoints + owner | search + who_owns | search, who_owns, find_api | extra `find_api` on a path taken from results | same `find_api` rule |
| t12 "Delete my account." | none | 4 tools | account/destructive request treated as a search | new prompt rule 0: greetings, jokes, off-domain and action requests are answered or declined without tools |

Also seen: five searches on q08 with an invented "OpenAI" in the query and a pasted document chunk (query-writing rule added), and faithfulness lost to extra facts (rule: only tool-result facts, exact quoting, state what is not covered).

Changed: `core/agent/system_prompt.md` (rules 0, 1, 2), docstrings of the four tools. No code change in `chat.py` (contexts map correctly).

Result (12+14 questions, k 5, 4 tool-case rows fixed; cost 0.252 vs 0.276 USD): selection 0.64 → 0.93, no-tool 0.75 → 1.00, args 0.90 → 0.95, avg calls 1.85 → 1.38. Faithfulness 0.54 → 0.52 (no gain), hit@k 0.94 → 0.94. Against "baseline hybrid" (same 12 questions) the agent still loses 5 of 7 RAGAs/retrieval metrics (faithfulness 0.54 vs 0.60, hit@k 0.91 vs 1.00; q11 is missed because `who_owns` returns teams, not the expected API chunks) and wins answer_relevancy and context_recall. Remaining t09 miss: `suggest_missing_api` alone, without the `search_knowledge_base` the case expects.

## Agent v2 → v3 diagnosis

Run "agent v2" had faithfulness 0.52. For the 16 rows below 0.8 the same tool calls were replayed (free: the tools are
retrieval only), and RAGAs' faithfulness was computed in two ways with its statement breakdown (statements the judge could
not support): A = contexts as the runner passed them (chunk texts from `source` events), B = A plus the tool results the
agent saw. Judge cost of the diagnosis about $0.15.

| Cause | Rows | Evidence |
| --- | --- | --- |
| (a) measurement gap | 10: q02 q03 q04 q05 q07 q11 t02 t05 t08 t09 | B is 0.88 to 1.0 with no unsupported statement left. The failing statements were "file X documents Y" (source/location is tool metadata, not chunk text) and owner names (`who_owns` reads `team` from metadata). Example t05: A 0.0 to B 1.0. |
| (b) real unsupported claims | 1: q10 | "contact the Payments team or raise the gap as an action item" is advice that no result states (B 0.92). t04 also invented an example endpoint ("POST /v2/orders/{orderId}/cancel"). |
| (c) answer format | 5: q09 q12 t03 t04 t07 | "The knowledge base has no information about ..." lists, "I can search again ..." offers and "please choose" questions. Negative statements and offers can never be backed by a passage; q09 alone produced 7 of them. |

Fixes: (a) `core/eval/runner.py` `tool_facts()` adds one context per successful tool result (the result without passage
snippets and scores: team, source, location, status, `found`, `covered_terms`/`missing_terms`, `enough_info`, plus one plain
sentence when the tool flagged "no good match" / "not found"). That is exactly what the agent saw, so the UI events are
unchanged. (b)+(c) `system_prompt.md` rules 2, 3, 8: copy names and descriptions almost word for word, no advice or invented
examples, one sentence for what is not covered, no offers, questions or suggestions at the end (follow-ups are produced
separately by `make_follow_ups` and are never part of the graded answer), no headings. No answer-composer step was needed.
`ragas_metrics`: faithfulness now stores the unsupported statements in the row's `judge_notes` ("unsupported: ...").

Result "agent v3" (26 questions, same settings, cost $0.250 vs $0.252):

| Metric | agent v2 | agent v3 |
| --- | --- | --- |
| faithfulness | 0.52 | 0.90 |
| answer_relevancy | 0.59 | 0.52 |
| context_precision | 0.83 | 0.67 |
| context_recall | 0.96 | 1.00 |
| hit@k / MRR | 0.94 / 0.82 | 0.94 / 0.83 |
| tool selection / no-tool / args | 0.93 / 1.00 / 0.95 | 0.93 / 1.00 / 0.95 |
| avg calls | 1.38 | 1.27 |

Against "baseline hybrid" on the 12 shared questions: faithfulness 0.94 vs 0.60, answer_relevancy 0.60 vs 0.54,
context_recall 1.00 vs 0.92 for the agent; the baseline still leads hit@k (1.00 vs 0.91), MRR (0.89 vs 0.76) and
context_precision (0.94 vs 0.67). Verdict: baseline wins 4 of 7, the agent wins the three answer metrics.

Open: ⚠️ context_precision fell because the tool-result contexts are extra, mostly non-relevant entries for the judge; scoring
context_precision/recall on chunk contexts only (faithfulness on chunks + tool results) would separate the two. Remaining
faithfulness misses: q09 and t03 ("not in the docs" sentences have no passage to back them), q11 (owner of a missing order,
hit@k miss). Answer relevancy is still low (RAGAs penalises "not in the docs" and cited answers, see First results).

## Compare tab

The tab is called "Compare". It has two views: "Compare runs · find the winner (2 to 20 runs)" and "Compare two runs in
detail (A and B)". The first view lists "Saved runs (N), newest first" for the chosen test set (run names are
`<answer model> · <answerer>`, with the judge as the subtitle) and, after "Compare N runs", shows:

- **Rules** (`modules/evaluation/compare-rules.ts`, no backend): the frontend rescores the runs itself; the backend's `overall`,
  `passes` and `shared_metrics` are not used. A run's usable metrics are those with a real value (null is never 0), 0-1,
  higher is better. **S** = the metrics every run has. Metrics that only some runs have are left out for everyone, with a
  note. Lower-is-better numbers (for example average tool calls) are shown as a separate line, never in a chart or overall.
  Overall = equal-weight mean over the axes, always labelled "Overall over N metrics"; the winner tile says "Winner on N
  metrics". Winner: best overall among the runs that pass every metric's minimum; ties go to fewer bad metrics, then the
  higher minimum, then the lower cost per question. When none passes, the best overall is shown as "none passes" (no winner).
- **Charts by number of metrics n**: the winner chart ("Overall and metrics by run", lines) is shown for 2 or more metrics; for
  0 or 1 it is a table of each run's own values (0: all their own metrics, no winner). The detail part "Winner per phase" appears
  for 3 or more metrics: one box per phase (Retrieval, Generation, Answer check, Tools, Other, from `phaseOf`), each by its own
  count: radar for 3+, line chart for 2, compact table for 1. When no phase reaches 3 but S does, the short phases merge into
  one "Mixed" radar over all of S.
- **Winner tile** with "Winner on N metrics" and the one-line "Best: <run> · <overall>". It follows the **win type** switch in
  the right section: *Top scorer* (best overall) or *Balanced* (best weakest metric group).
- **Suggestion and warnings**: when S has under 3 metrics and one run is the cause, a note offers "Compare without <run> (+k
  metrics)"; the button runs the compare again without that run. Warnings (different test sets, different judge models,
  fewer than 10 questions in a run, plus the backend's answer-format and judging-method warnings) are a callout; they never
  block.
- **Right section** (shared by the winner line chart and the phase boxes): win type, why the winner won, legend with a checkbox to hide or
  show each run (display only), All / None, sorted winner first. Its height equals the boxes' and the run rows share it.
- **Details**: the runs by metric table, folded.

The Pipeline page shows no chart: the Retrieval, Agent and Corrective RAG cards end with one line "Suggested: <run> · <overall>", the
best passing run on that step's metrics (fed by the last 5 finished runs of the newest test set). Nothing is shown while loading,
when no run passes, or when a phase of the step is missing in some run (for example the agent's tools metrics).
