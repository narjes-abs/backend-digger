"""Read-only tools of the developer assistant. Every tool returns a small JSON dict; none of them writes anything.

search_project, get_eval_run, compare_runs, get_log_stats, get_ingest_status, get_profiles.
`make_tools(index)` builds them over a project index; the stores they read (eval runs, records) are opened on first
use. Failures come back as {"ok": False, "error": ...} so the model can say what is missing. Every call is logged to
the agent log with `assistant=True`, and paths are scrubbed from results (no home or repo path reaches the model).
"""

import functools
import json
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from langchain_core.runnables import RunnableConfig
from langchain_core.tools import BaseTool, StructuredTool

from core.assistant import console_map as CM
from core.assistant.project_index import ProjectIndex, scrub
from core.config import Settings, get_settings
from core.eval.compare import compare
from core.eval.run_store import EvalRunStore
from core.logs import AREAS, get_logger, log_event, reader
from core.storage import SQLiteRecordStore

SNIPPET_CHARS = 300
FINISHED = "done"
WEAKEST_ROWS = 3
MAX_RECENT_ERRORS = 5


def _scrubbed(value: Any) -> Any:
    return json.loads(scrub(json.dumps(value, default=str, ensure_ascii=False)))


def _logged(name: str, fn: Callable[..., dict]) -> Callable[..., dict]:
    """Errors become {"ok": False}; the call is logged (tool, ms, ok, assistant=True); the result is path-scrubbed."""

    @functools.wraps(fn)
    def wrapper(*args: Any, **kwargs: Any) -> dict:
        t0 = time.perf_counter()
        try:
            out = fn(*args, **kwargs)
        except Exception as exc:  # noqa: BLE001  the model gets a readable message, not a traceback
            out = {"ok": False, "error": f"{type(exc).__name__}: {exc}"}
        log_event(get_logger("agent"), "INFO" if out.get("ok") else "WARN", "assistant tool call", assistant=True,
                  tool=name, ms=round((time.perf_counter() - t0) * 1000), ok=out.get("ok", False))
        return _scrubbed(out)

    return wrapper


def _row_score(row: dict[str, Any]) -> float:
    values = [v for v in (row.get("metrics") or {}).values() if isinstance(v, int | float)]
    return sum(values) / len(values) if values else 0.0


def _brief_run(run: dict[str, Any]) -> dict[str, Any]:
    return {"run_id": run["run_id"], "label": run.get("label"), "status": run.get("status"),
            "started_at": run.get("started_at"), "answerer": (run.get("config") or {}).get("answerer")}


def make_tools(index: ProjectIndex, eval_store: EvalRunStore | None = None, records: SQLiteRecordStore | None = None,
               settings: Settings | None = None, console_map_path: Path | None = None) -> list[BaseTool]:
    """The assistant's tools. `eval_store` and `records` default to the real stores, opened on first use; `console_map_path`
    is the console map file (read at call time; None -> no map). The page's own targets arrive in the run config
    (`configurable.page_targets`)."""
    state: dict[str, Any] = {"eval": eval_store, "records": records}

    def runs() -> EvalRunStore:
        state["eval"] = state["eval"] or EvalRunStore()
        return state["eval"]

    def recs() -> SQLiteRecordStore:
        state["records"] = state["records"] or SQLiteRecordStore()
        return state["records"]

    def cfg() -> Settings:
        return settings or get_settings()

    def search_project(query: str, k: int = 5) -> dict:
        hits = index.search(query, k=max(1, min(int(k), 8)))
        results = [{"source": h["source"], "location": h["location"], "score": h["score"], "weak": h["weak"],
                    "snippet": h["snippet"][:SNIPPET_CHARS], "id": h["id"]} for h in hits]
        return {"ok": True, "query": query, "results": results,
                "no_good_match": not any(not r["weak"] for r in results)}

    def get_eval_run(run_id: str | None = None) -> dict:
        store = runs()
        recent = [_brief_run(r) for r in store.list()[:5]]
        run = store.get(run_id) if run_id else next((store.get(r["run_id"]) for r in store.list() if r["status"] == FINISHED), None)
        if not run:
            return {"ok": False, "error": "run not found" if run_id else "no finished evaluation run yet", "recent_runs": recent}
        rows = sorted(run.get("rows") or [], key=_row_score)[:WEAKEST_ROWS]
        return {"ok": True, **_brief_run(run), "config": run.get("config"), "summary": run.get("summary"),
                "error": run.get("error"), "questions": len(run.get("rows") or []),
                "weakest_questions": [{"question_id": r["question_id"], "question": r["question"][:140],
                                       "metrics": r.get("metrics"), "error": r.get("error")} for r in rows],
                "recent_runs": recent}

    def compare_runs(a: str | None = None, b: str | None = None) -> dict:
        store = runs()
        finished = [r for r in store.list() if r["status"] == FINISHED]
        if not (a and b):  # default: the two newest finished runs, older one as A
            if len(finished) < 2:
                return {"ok": False, "error": "need two finished runs to compare",
                        "recent_runs": [_brief_run(r) for r in store.list()[:5]]}
            b, a = finished[0]["run_id"], finished[1]["run_id"]
        ra, rb = store.get(a), store.get(b)
        if not ra or not rb:
            return {"ok": False, "error": f"run not found: {a if not ra else b}",
                    "recent_runs": [_brief_run(r) for r in store.list()[:5]]}
        out = compare(ra, rb)
        ca, cb = ra.get("config") or {}, rb.get("config") or {}
        diff = [{"key": k, "a": ca.get(k), "b": cb.get(k)} for k in dict.fromkeys([*ca, *cb])
                if ca.get(k) != cb.get(k) and not isinstance(ca.get(k, cb.get(k)), dict)]
        sa, sb = ra.get("summary") or {}, rb.get("summary") or {}
        extra = {k: {"a": sa.get(k), "b": sb.get(k)} for k in ("cost_usd", "ms_avg", "tokens") if k in sa or k in sb}
        return {"ok": True, "a": _brief_run(ra), "b": _brief_run(rb), "verdict": out["verdict"], "note": out.get("note"),
                "metrics": out["metrics"], "flipped": out["flipped"][:8], "flipped_total": len(out["flipped"]),
                "config_diff": diff, "cost_and_speed": extra}

    def get_log_stats(area: str = "agent", range: str = "24h") -> dict:
        if area not in AREAS:
            return {"ok": False, "error": f"unknown log area {area!r}; choose one of {', '.join(AREAS)}"}
        s = reader.area_stats(area, range)
        errors = reader.read_entries(area, level="error", limit=MAX_RECENT_ERRORS)
        return {"ok": True, "area": area, "range": range, "verdict": s["verdict"], "total": s["total"],
                "counts": s["counts"], "error_share": s["error_share"], "top_messages": s["top_messages"][:5],
                "recent_errors": [{"time": e["time"], "line": e["line"], "text": e["text"][:200], "fields": {
                    k: str(v)[:160] for k, v in list(e["fields"].items())[:6]}} for e in errors["entries"]],
                "areas": list(AREAS)}

    def get_ingest_status() -> dict:
        from core.ingest.catalog import list_sources

        r = recs()
        sources = list_sources(r)
        failed = r.documents_by_status("failed")
        errors = r.query("ingest_errors", order_by="at DESC")[:MAX_RECENT_ERRORS]
        return {"ok": True, "sources": [{k: s[k] for k in ("name", "documents", "chunks", "failed", "stale", "status", "last_indexed")}
                                         for s in sources],
                "documents": sum(s["documents"] for s in sources), "chunks": sum(s["chunks"] for s in sources),
                "failed_files": [{"file": d.get("source"), "code": d.get("error_code")} for d in failed[:10]],
                "recent_errors": [{"file": e.get("file"), "code": e.get("code"), "stage": e.get("stage"),
                                   "message": str(e.get("message"))[:160], "at": e.get("at")} for e in errors]}

    def get_profiles(a: str | None = None, b: str | None = None) -> dict:
        from core.profiles import ProfileStore, diff_values, resolve_settings
        from core.retrieval.modes import default_mode, enabled_modes

        s = cfg()
        if not (s.db_dir / "profiles.sqlite").exists():
            active_settings, profiles, active, reindex = s, [], "default", []
        else:
            store = ProfileStore(settings=s)
            profiles = [{"id": p["id"], "name": p["name"], "active": p["active"]} for p in store.list()]
            active = store.active_id()
            active_settings, reindex = resolve_settings(None, s, store), store.reindex_keys(None)
        out: dict[str, Any] = {
            "ok": True, "profiles": profiles or [{"id": "default", "name": "default", "active": True}], "active": active,
            "retrieval": {"modes": [m.value for m in enabled_modes(active_settings)],
                          "default_mode": default_mode(active_settings).value, "k": active_settings.retrieval_k,
                          "fusion_weight": active_settings.fusion_weight, "min_similarity": active_settings.min_similarity,
                          "chunk_size": active_settings.chunk_size, "chat_model": active_settings.chat_model,
                          "embedding_model": active_settings.embedding_model,
                          "max_tool_calls": active_settings.agent_max_tool_calls},
            "reindex_needed_for": reindex}
        if a and b:
            store = ProfileStore(settings=s)
            out["diff"] = [{k: d[k] for k in ("key", "label", "left", "right", "reindex")}
                           for d in diff_values(store.get(a)["values"], store.get(b)["values"])]
        return out


    def page_targets(config: RunnableConfig | None) -> dict[str, str]:
        raw = ((config or {}).get("configurable") or {}).get("page_targets") or []
        return {str(t["id"]): str(t.get("label") or t["id"]) if isinstance(t, dict) else str(t)
                for t in raw if (isinstance(t, dict) and t.get("id")) or isinstance(t, str)}

    def find_in_app(query: str) -> dict:
        cmap = CM.load_console_map(console_map_path)
        matches = CM.search_map(cmap, query)
        return {"ok": True, "query": query, "matches": matches, "map_available": bool(cmap),
                **({} if matches else {"note": "nothing in the console map matches; say so and suggest the closest module"})}

    def navigate_to(module: str, tab: str | None = None, params: dict[str, Any] | None = None) -> dict:
        cmap = CM.load_console_map(console_map_path)
        mod = CM.find_module(cmap, module)
        if not mod:
            return {"ok": False, "error": f"unknown module {module!r}", "modules": [str(m["id"]) for m in CM.modules(cmap)]}
        tab_entry = CM.find_tab(mod, tab) if tab else None
        if tab and not tab_entry and mod.get("tabs"):
            return {"ok": False, "error": f"unknown tab {tab!r} in {mod['id']}",
                    "tabs": [str(t.get("id")) for t in mod["tabs"] if isinstance(t, dict)]}
        entry = tab_entry or ({"id": tab} if tab else None)
        route = CM._route(mod, entry, {str(k): v for k, v in (params or {}).items() if isinstance(v, str | int | float)})
        label = str(mod.get("label", mod["id"])) + (f" > {tab_entry.get('label', tab)}" if tab_entry else "")
        return {"ok": True, "route": route, "label": label, "ui_action": {"action": "navigate", "route": route, "label": label}}

    def highlight(target_id: str, config: RunnableConfig = None) -> dict:  # type: ignore[assignment]
        here = page_targets(config)
        known = {t["id"]: t for t in CM.all_targets(CM.load_console_map(console_map_path))}
        if target_id in here:
            label, where = here[target_id], "current page"
        elif target_id in known:
            label, where = str(known[target_id]["label"]), known[target_id]["route"]
        else:
            return {"ok": False, "error": f"unknown target {target_id!r}", "page_targets": list(here)[:20],
                    "hint": "use find_in_app to look it up"}
        out: dict[str, Any] = {"ok": True, "target": target_id, "label": label, "on": where,
                               "ui_action": {"action": "highlight", "target": target_id, "label": label}}
        if where != "current page":
            out["note"] = f"this target is on {where}; call navigate_to first if the developer is not there"
        return out

    specs: list[tuple[str, Callable[..., dict], str]] = [
        ("search_project", search_project,
         ("Search this project's own docs and code summaries (docs/*.md, README, backend core/api docstrings and "
         "signatures, console frontend files). Use it for questions about how the project is built, where something is "
         "implemented, which rule or design applies. Returns passages with source file, location (file path plus "
         "symbol or heading), score and a weak flag. query: a full standalone sentence or key terms; k: 1-8 results. "
         "If every result is weak, say the docs do not cover it.")),
        ("get_eval_run", get_eval_run,
         ("Read one evaluation run (default: the latest finished one): label, answerer, config, summary metrics, cost, "
         "weakest questions. run_id: an id like 20261025-141237-a484.")),
        ("compare_runs", compare_runs,
         ("Compare two evaluation runs A and B (default: the two newest finished runs): verdict, metric table with "
         "the better side per metric, questions that changed status, config differences, cost and speed. Use it for "
         "'why is run X better than Y'. a, b: run ids (take them from the current page context when it names runs).")),
        ("get_log_stats", get_log_stats,
         ("Statistics of one log area (ingest, retrieval, agent, api, guards, eval): counts per level, error share, "
         "top messages, verdict and the most recent errors with their fields. area: one of those names; range: "
         "24h, 7d or 30d.")),
        ("get_ingest_status", get_ingest_status,
         ("Data sources of the product's knowledge base: sources with documents, chunks, failed and stale counts, "
         "failed files and the latest ingest errors.")),
        ("get_profiles", get_profiles,
         ("Pipeline profiles (named settings sets), which is active, the active retrieval configuration (modes, k, "
         "fusion weight, models, tool-call limit) and whether a re-index is needed. a, b: optional profile ids to diff.")),
        ("find_in_app", find_in_app,
         ("Search the console map for pages, tabs and on-screen targets that match what the developer looks for "
         "(for example 'where do I see faithfulness?'). Returns matches with module, tab, label, route and target_id. "
         "Use it for 'where do I find / see ...' questions, then navigate_to and/or highlight.")),
        ("navigate_to", navigate_to,
         ("Open a console page for the developer. module: evaluation, logs, ingest, pipeline, testlab, vectors, "
         "reports, overview or diagrams; tab: optional tab id from find_in_app; params: optional query parameters "
         "(strings or numbers) such as a run id. Opens the page in the console.")),
        ("highlight", highlight,
         ("Highlight one element on screen (scrolls to it). target_id must be a target id from the current page's "
         "targets or from find_in_app. If the target is on another page, navigate_to it first.")),
    ]
    return [StructuredTool.from_function(_logged(name, fn), name=name, description=desc) for name, fn, desc in specs]
