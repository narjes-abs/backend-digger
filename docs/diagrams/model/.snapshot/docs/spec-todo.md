# Spec to-do list

Things to cover when the spec is written. Add new items at the bottom.

- [ ] 1. **Graph view.** Show the graph (documents, APIs, features and how they link) in the style of
      the owner's "mind graph". Reference screens received and analysed: see `design-graph-view.md`. Needs: a reference of that style (screenshot or link), what the nodes
      and edges are, and where the graph appears (its own screen, or inside search results).

## Unfinished work (2026-10-26, after the evaluation form rework)

Items 2 to 9 are not started unless it says otherwise. Item 2 and 3 come from the same request.

- [ ] 2. **Compare tab redesign and "Set winner".** *Chart part built (2026-10-27): line chart standard (right-section legend with hide/show, Top scorer / Balanced winner, zoomed axis, minimum line), per-phase radars, "Winner for this step" folds on the Pipeline page; "Set winner" is item 3. Open: model-only winner (setup held fixed), Runs tab on TileGrid.* Apply the information structure of the model-comparison chart
      (one line per run across the compared settings, best point marked, hover card with every metric, a
      one-line "Best: <run> · <score>", a title that says what is compared, saved runs list newest first). Add
      an action on the winner that writes its settings into a profile (see 3). Check the current Compare title.
- [ ] 3. **Apply a winner to the config.** Button on the winner run: copies its retrieval mode, k, fusion weight,
      CRAG choice and answer model into the active profile (or a new profile). Shows the diff first, saves only
      on confirm. Needs a small backend endpoint or reuse of the profile save call.
- [ ] 4. **Redesign the other pages to the grid preference** (`design-dev-console.md` section 9): Overview, Data
      sources & ingest, Pipeline config, Test lab, Reports, Logs, Vector map. One page at a time, starting with
      the ones with the most forms (Pipeline config, Ingest). **Done: Pipeline config (step tiles, summary tile
      dropped) and Ingest (sources wide, Add data beside Run progress).** Remaining: Overview, Test lab, Reports, Logs, Vector map.
- [x] 5. **Agent in one tool round.** Built (2026-10-26): the model picks its tools in one reply, the tools run in
      parallel, one structured answer call writes the answer; the old loop is deleted for chat and eval (the dev
      assistant keeps its own loop). Reviewed once by a second model; one defect found and fixed (a repeated
      structured answer left an orphaned tool reply). Not tried against a real provider yet (forced answer-only
      call, parallel calls from real models): do that together with item 6. Known limits: if a direct answer fails
      validation the turn cannot search any more; malformed tool calls are not capped; the async agent path is
      unsupported (it already was).
- [ ] 6. **Check the one-call judge on real data.** Run the same test set once per judge method (custom one-call
      prompt and stock RAGAs) and compare the scores; costs money, needs the owner's yes. Until then the two
      methods are not known to agree.
- [x] 7. **Skip the answer when no metric needs it.** Simple RAG still writes an answer when only context
      precision or context recall is chosen; neither needs it (saves one model call per question).
- [ ] 8. **Not verified live:** Feed mock end to end (LLM, 1 to 3 minutes) and the folder opening in the file
      manager; a real eval run with the agent + CRAG and agent (no CRAG) options; the New run form and the orb
      at phone width and with reduced motion; the dropdown on a narrow pane.
- [ ] 9. **Docs and diagrams.** Check `pipeline` docs for any line that still says evaluation models are set in
      Pipeline; 4 items wait in `docs/diagrams/model/PENDING.md` (rebuild only when the owner asks).

