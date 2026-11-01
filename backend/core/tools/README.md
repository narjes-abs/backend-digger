Domain tools (6). One file per tool; each has a schema, a pure function and tests.

Document tools (results are hits: they feed sources, result events and the answer check):
`search_knowledge_base`, `find_api`, `who_owns`, `suggest_missing_api`.

- `list_sources` (no parameters): which sources and how many documents the knowledge base holds. Read from the
  record store through `core.ingest.catalog.list_sources`, grouped by source (name, documents, chunks, status) with
  totals; at most 30 groups, `more` counts the rest. Not hit-based: it adds no sources or results.
- `ask_llm(question)`: a plain model call (`make_chat_model`, no retrieval, no tools) for questions no other tool
  fits. Returns `{"ok": true, "answer", "source": "model knowledge"}`; the answer is NOT from the documents and the
  agent must say so. The model is built by `build_model()` so tests replace it. Its tokens are noted under the
  turn's `chat` use.

A turn whose only tools were `ask_llm` / `list_sources` skips the "backed by tool results" answer check (check
status `skipped`, reason `model_knowledge`); the answer is still built.
