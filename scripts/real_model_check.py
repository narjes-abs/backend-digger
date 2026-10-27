"""One real evaluation run that compares two judges (one-call vs stock RAGAs) on the SAME agent answers.

Run from the repo root:  cd backend && uv run python ../scripts/real_model_check.py --out ~/checks/run1 --n 5
`--dry-run` prints the plan and checks the setup without any network call or model construction.
Reads OPENROUTER_API_KEY (never printed or written) and the usual DATA_DIR / DB_DIR settings.
"""

import argparse
import asyncio
import json
import math
import os
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend"))

from core.config import get_settings
from core.eval.ragas_metrics import METRICS

CONFIG = {"answerer": "agent", "crag": True, "groups": ["retrieval", "ragas", "tools"], "judge_mode": "single"}
CALLS_PER_Q = {"single": (3, 7), "both": (3, 7 + 9)}  # agent 2-6 calls + 1 single judge (+ up to ~9 RAGAs calls)
TOKENS_PER_CALL = (2_000, 8_000)  # rough input tokens per call; output is a tenth of it
CLOSE = 0.1


# ---- pure helpers -------------------------------------------------------------------------------------------

def mean(vals: list[float]) -> float | None:
    return round(sum(vals) / len(vals), 4) if vals else None


def mean_abs_diff(pairs: list[tuple[float, float]]) -> float | None:
    return mean([abs(a - b) for a, b in pairs])


def share_within(pairs: list[tuple[float, float]], tol: float = CLOSE) -> float | None:
    return round(sum(abs(a - b) <= tol + 1e-9 for a, b in pairs) / len(pairs), 4) if pairs else None


def _ranks(xs: list[float]) -> list[float]:
    order = sorted(range(len(xs)), key=lambda i: xs[i])
    ranks = [0.0] * len(xs)
    i = 0
    while i < len(order):
        j = i
        while j + 1 < len(order) and xs[order[j + 1]] == xs[order[i]]:
            j += 1
        for k in range(i, j + 1):
            ranks[order[k]] = (i + j) / 2 + 1  # ties share the average rank
        i = j + 1
    return ranks


def spearman(pairs: list[tuple[float, float]]) -> float | None:
    """Rank correlation (Pearson on average ranks); None with fewer than 2 pairs or a constant side."""
    if len(pairs) < 2:
        return None
    ra, rb = _ranks([a for a, _ in pairs]), _ranks([b for _, b in pairs])
    ma, mb = sum(ra) / len(ra), sum(rb) / len(rb)
    cov = sum((x - ma) * (y - mb) for x, y in zip(ra, rb, strict=True))
    va, vb = sum((x - ma) ** 2 for x in ra), sum((y - mb) ** 2 for y in rb)
    return round(cov / math.sqrt(va * vb), 4) if va and vb else None


def make_tee(single: Any, ragas: Any, side: dict[tuple[str, str], Any]) -> Any:
    """Scorer for run_eval: returns the single-call result and also stores the RAGAs result (or its failure) in
    `side[(question, name)]`. A failing RAGAs side never breaks the single side."""

    async def run_side(name: str, inp: Any) -> None:
        try:
            side[(inp.question, name)] = await ragas(name, inp)
        except Exception as exc:  # noqa: BLE001
            side[(inp.question, name)] = exc

    async def tee(name: str, inp: Any) -> Any:
        res, _ = await asyncio.gather(single(name, inp), run_side(name, inp))
        return res

    return tee


def _val(x: Any) -> float | None:
    if isinstance(x, tuple):
        x = x[0]
    if isinstance(x, Exception) or x is None:
        return None
    x = float(x)
    return None if math.isnan(x) else max(0.0, min(1.0, x))


def _note(x: Any) -> str | None:
    if isinstance(x, Exception):
        return f"failed: {type(x).__name__}: {str(x)[:160]}"
    return x[1] if isinstance(x, tuple) else None


def compare_judges(rows: list[dict[str, Any]], side: dict[tuple[str, str], Any]) -> dict[str, Any]:
    per_q, by_metric, gaps = [], {m: [] for m in METRICS}, []
    for r in rows:
        entry: dict[str, Any] = {"question_id": r["question_id"], "single": {}, "ragas": {}}
        for m in METRICS:
            s, other = (r["metrics"] or {}).get(m), side.get((r["question"], m))
            g = _val(other)
            entry["single"][m], entry["ragas"][m] = s, g
            if s is not None and g is not None:
                by_metric[m].append((s, g))
                gaps.append((abs(s - g), r["question_id"], m, s, g, (r.get("judge_notes") or {}).get(m), _note(other)))
        per_q.append(entry)
    stats = {m: {"n": len(p), "mean_single": mean([a for a, _ in p]), "mean_ragas": mean([b for _, b in p]),
                 "mad": mean_abs_diff(p), "spearman": spearman(p), "within_0_1": share_within(p)}
             for m, p in by_metric.items()}
    allp = [x for p in by_metric.values() for x in p]
    stats["all"] = {"n": len(allp), "mad": mean_abs_diff(allp), "spearman": spearman(allp), "within_0_1": share_within(allp)}
    top = [{"question_id": q, "metric": m, "single": s, "ragas": g, "diff": round(d, 4), "single_note": ns, "ragas_note": ng}
           for d, q, m, s, g, ns, ng in sorted(gaps, key=lambda t: -t[0])[:5]]
    return {"per_question": per_q, "stats": stats, "biggest_disagreements": top}


def provider_checks(rows: list[dict[str, Any]]) -> dict[str, int]:
    calls = lambda r: len(((r.get("tools") or {}).get("called")) or [])
    return {"rows": len(rows), "rows_with_error": sum(bool(r.get("error")) for r in rows),
            "rows_with_2plus_tool_calls": sum(calls(r) >= 2 for r in rows),
            "rows_with_empty_answer": sum(not (r.get("answer") or "").strip() for r in rows)}


def estimate(n: int, mode: str) -> dict[str, Any]:
    from core.llm.registry import model_for, price

    s = get_settings()
    p_in = [price(model_for(s, u)[0])[0] for u in ("eval_answer", "eval_judge")]
    lo_c, hi_c = (c * n for c in CALLS_PER_Q[mode])
    cost = lambda calls, tok, p: calls * tok * (p + p * 0.1 * 4) / 1_000_000
    return {"calls": [lo_c, hi_c], "cost_usd": [round(cost(lo_c, TOKENS_PER_CALL[0], min(p_in)), 3),
                                                round(cost(hi_c, TOKENS_PER_CALL[1], max(p_in)), 3)]}


def to_markdown(rep: dict[str, Any]) -> str:
    c, t = rep["compare"], rep["totals"]
    f = lambda v: "-" if v is None else f"{v:.3f}" if isinstance(v, float) else str(v)
    out = ["# Real model check", "", f"Questions: {rep['questions']}, modes: {rep['modes']}", "",
           "## Judges on the same answers", "", "| metric | n | single | ragas | MAD | Spearman | within 0.1 |", "|---|---|---|---|---|---|---|"]
    for m, s in c["stats"].items():
        out.append(f"| {m} | {s['n']} | {f(s.get('mean_single'))} | {f(s.get('mean_ragas'))} | {f(s['mad'])} | "
                   f"{f(s['spearman'])} | {f(s['within_0_1'])} |")
    out += ["", "## Per question (single / ragas)", "", "| question | " + " | ".join(METRICS) + " |", "|---|" + "---|" * len(METRICS)]
    for q in c["per_question"]:
        out.append(f"| {q['question_id']} | " + " | ".join(f"{f(q['single'][m])} / {f(q['ragas'][m])}" for m in METRICS) + " |")
    out += ["", "## Biggest disagreements", ""]
    out += [f"- {d['question_id']} {d['metric']}: single {f(d['single'])}, ragas {f(d['ragas'])}; "
            f"single note: {d['single_note']}; ragas note: {d['ragas_note']}" for d in c["biggest_disagreements"]] or ["- none"]
    out += ["", "## Run totals", "", f"- cost ${t['cost_usd']}, tokens {t['tokens']}, ms_avg {t['ms_avg']}, errors {t['errors']}",
            f"- judge cost: single ${rep['judge_cost_usd']['single']}, ragas ${rep['judge_cost_usd']['ragas']}",
            f"- answer_check: {t['answer_check']}", f"- tools: {json.dumps(t['tools'])}",
            f"- provider checks: {json.dumps(rep['provider_checks'])}", ""]
    return "\n".join(out)


def check_setup() -> list[str]:
    """Problems that would stop a real run (empty list = fine). Never reveals the key."""
    s, bad = get_settings(), []
    if not os.getenv("OPENROUTER_API_KEY"):
        bad.append("OPENROUTER_API_KEY is not set")
    if not (s.db_dir / "chroma").exists():
        bad.append("vector store missing under the data dir (chroma)")
    if not (s.db_dir / "keywords.sqlite").exists():
        bad.append("keyword store missing under the data dir (keywords.sqlite)")
    return bad


# ---- the run ------------------------------------------------------------------------------------------------

def real_run(args: argparse.Namespace, items: list[Any]) -> dict[str, Any]:
    from langchain_core.callbacks import UsageMetadataCallbackHandler

    from core.eval import simple_rag
    from core.eval.ragas_metrics import ragas_scorer, single_call_scorer
    from core.eval.runner import EvalConfig, _handler_cost, run_eval
    from core.ingest.embedder import make_embeddings
    from core.retrieval import Stores
    from core.storage import ChromaVectorStore, SQLiteKeywordStore

    s = get_settings()
    emb = make_embeddings(s)
    stores = Stores(ChromaVectorStore(emb), SQLiteKeywordStore())  # as api/app.py builds app.state.stores
    h1, h2 = UsageMetadataCallbackHandler(), UsageMetadataCallbackHandler()
    llm1 = simple_rag.make_use_model("eval_judge", s, callbacks=[h1])
    single = single_call_scorer(llm1, emb, METRICS)
    side: dict[tuple[str, str], Any] = {}
    scorer = single
    if args.modes == "both":
        llm2 = simple_rag.make_use_model("eval_judge", s, callbacks=[h2])
        scorer = make_tee(single, ragas_scorer(llm2, emb), side)
    run = run_eval(EvalConfig(**CONFIG), "real model check", stores=stores, testset=items, store=None, settings=s,
                   scorer=scorer, max_cost_usd=args.max_cost)
    fb = s.llm_eval_judge_model
    return {"run": run, "side": side,
            "judge_cost_usd": {"single": round(_handler_cost(h1, fb), 5), "ragas": round(_handler_cost(h2, fb), 5)}}


def build_report(out: dict[str, Any], args: argparse.Namespace, n: int) -> dict[str, Any]:
    run = out["run"]
    sm, rows = run["summary"] or {}, run["rows"]
    return {"questions": n, "modes": args.modes, "status": run["status"], "error": run.get("error"),
            "compare": compare_judges(rows, out["side"]) if args.modes == "both" else None,
            "judge_cost_usd": out["judge_cost_usd"], "provider_checks": provider_checks(rows),
            "totals": {"cost_usd": sm.get("cost_usd"), "tokens": sm.get("tokens"), "ms_avg": sm.get("ms_avg"),
                       "errors": sum(bool(r.get("error")) for r in rows), "answer_check": sm.get("answer_check"),
                       "tools": sm.get("tools")}}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--n", type=int, default=None, help="first N questions (default all)")
    ap.add_argument("--modes", choices=["both", "single"], default="both")
    ap.add_argument("--max-cost", type=float, default=None, help="stop the run above this many USD")
    ap.add_argument("--out", required=True, help="report folder (choose one outside the git tree)")
    ap.add_argument("--dry-run", action="store_true", help="print the plan and check the setup; no network")
    args = ap.parse_args(argv)

    from core.eval.testset import load_testset

    items = load_testset()[: args.n] if args.n else load_testset()
    est = estimate(len(items), args.modes)
    print(f"config: {CONFIG}, modes: {args.modes}, questions: {len(items)}, max cost: {args.max_cost}")
    print(f"expected model calls: {est['calls'][0]}-{est['calls'][1]}, cost: ${est['cost_usd'][0]}-${est['cost_usd'][1]} (rough)")
    problems = check_setup() + ([] if items else ["the test set is empty"])
    if args.dry_run:
        for p in problems:
            print(f"problem: {p}")
        print("dry run: ready" if not problems else "dry run: not ready")
        return 1 if problems else 0
    if problems:
        print("\n".join(f"problem: {p}" for p in problems))
        return 1
    out_dir = Path(args.out).expanduser()
    out_dir.mkdir(parents=True, exist_ok=True)
    report = build_report(real_run(args, items), args, len(items))
    (out_dir / "report.json").write_text(json.dumps(report, indent=2, default=str), encoding="utf-8")
    (out_dir / "report.md").write_text(to_markdown(report) if report["compare"] else
                                       "# Real model check\n\n```json\n" + json.dumps(report, indent=2, default=str) + "\n```\n",
                                       encoding="utf-8")
    print(f"report written to {out_dir}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
