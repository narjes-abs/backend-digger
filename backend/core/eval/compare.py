"""Compare two runs or 2-20 runs (pure), the good/warn/bad status thresholds and the test set id of a run."""

import hashlib
import json
from collections.abc import Callable, Iterable
from typing import Any

GROUPS = {
    "retrieval": ("hit_at_k", "recall_at_k", "mrr"),
    "ragas": ("faithfulness", "answer_relevancy", "context_precision", "context_recall",
              "semantic_similarity", "factual_correctness"),  # the last two are optional: absent in most runs
    "tools": ("selection_accuracy", "args_accuracy", "no_tool_accuracy", "avg_calls"),
}
# per-question metrics of the tools group (summary names above are their means, plus avg_calls)
ROW_GROUPS = {"retrieval": GROUPS["retrieval"], "ragas": GROUPS["ragas"], "tools": ("tool_selection", "args_match")}
LOWER_IS_BETTER = {"avg_calls"}  # fewer tool calls is better; not a quality target, so it has no threshold
# (good at or above, bad below); everything between is warn. Higher is better for every metric.
THRESHOLDS = {
    "hit_at_k": (0.8, 0.6), "recall_at_k": (0.8, 0.6), "mrr": (0.8, 0.6),
    "faithfulness": (0.8, 0.6), "answer_relevancy": (0.8, 0.6),
    "semantic_similarity": (0.8, 0.6), "factual_correctness": (0.7, 0.5),  # answer vs reference answer
    "context_precision": (0.7, 0.5), "context_recall": (0.7, 0.5),  # < 0.7 = fix retrieval first
    "selection_accuracy": (0.85, 0.7), "no_tool_accuracy": (0.85, 0.7), "args_accuracy": (0.8, 0.6),
    "tool_selection": (0.85, 0.7), "args_match": (0.8, 0.6),  # per question: 1 = right, 0 = wrong
}
TIE_EPS = 0.005


def status_for(metric: str, value: float | None) -> str | None:
    if value is None or metric not in THRESHOLDS:
        return None
    good, bad = THRESHOLDS[metric]
    return "good" if value >= good else "bad" if value < bad else "warn"


def _delta_better(a: float | None, b: float | None, lower_is_better: bool = False) -> tuple[float | None, str]:
    if a is None or b is None:
        return None, "tie"
    d = round(b - a, 4)
    if abs(d) < TIE_EPS:
        return d, "tie"
    return d, "b" if (d > 0) != lower_is_better else "a"


def _shared_means(a: dict[str, Any], b: dict[str, Any]) -> tuple[dict[str, dict], dict[str, dict], list[str]] | None:
    """When the runs answered different question sets, group means over the questions both answered (retrieval and
    RAGAs only: tools metrics have no counterpart in a run without the agent). None when the sets are equal."""
    ra = {r["question_id"]: r for r in a.get("rows", [])}
    rb = {r["question_id"]: r for r in b.get("rows", [])}
    shared = [q for q in ra if q in rb]
    if not shared or set(ra) == set(rb):
        return None

    def means(rows: dict[str, Any]) -> dict[str, dict]:
        out: dict[str, dict] = {}
        for g in ("retrieval", "ragas"):
            out[g] = {}
            for name in GROUPS[g]:
                v = [x for q in shared if (x := (rows[q].get("metrics") or {}).get(name)) is not None]
                out[g][name] = round(sum(v) / len(v), 4) if v else None
        return out

    return means(ra), means(rb), shared


def compare(a: dict[str, Any], b: dict[str, Any]) -> dict[str, Any]:
    metrics = []
    shared = _shared_means(a, b)

    def value(run: dict[str, Any], side: int, group: str, name: str) -> float | None:
        if shared and group in shared[side]:
            return shared[side][group].get(name)
        return ((run.get("summary") or {}).get(group) or {}).get(name)

    for group, names in GROUPS.items():
        for name in names:
            av, bv = value(a, 0, group, name), value(b, 1, group, name)
            if av is None and bv is None:
                continue
            delta, better = _delta_better(av, bv, name in LOWER_IS_BETTER)
            metrics.append({"group": group, "name": name, "a": av, "b": bv, "delta": delta, "better": better})

    rows_a = {r["question_id"]: r for r in a.get("rows", [])}
    flipped = []
    for rb in b.get("rows", []):
        ra = rows_a.get(rb["question_id"])
        if not ra:
            continue
        for name, bv in (rb.get("metrics") or {}).items():
            av = (ra.get("metrics") or {}).get(name)
            if av is None or bv is None:
                continue
            if status_for(name, av) != status_for(name, bv):
                flipped.append({"question_id": rb["question_id"], "metric": name, "a": av, "b": bv})
    formats = {"a": answer_format(a), "b": answer_format(b)}
    out = {"a": _brief(a), "b": _brief(b), "metrics": metrics, "flipped": flipped, "verdict": _verdict(metrics),
           "format_mismatch": formats["a"] != formats["b"], "formats": formats}
    if shared:
        out["note"] = (f"Retrieval and RAGAs are compared on the {len(shared[2])} questions both runs answered "
                       f"(A answered {len(a.get('rows', []))}, B {len(b.get('rows', []))}).")
    return out


def answer_format(run: dict[str, Any]) -> str:
    """The run's answer format: `structured-v1` (agent, structured answer) or `free-text`; runs stored before the
    field existed are free text."""
    return run.get("answer_format") or (run.get("config") or {}).get("answer_format") or "free-text"


def _brief(run: dict[str, Any]) -> dict[str, Any]:
    return {k: run.get(k) for k in ("run_id", "label", "config")} | {"summary": run.get("summary"),
                                                                     "answer_format": answer_format(run)}


def _verdict(metrics: list[dict[str, Any]]) -> str:
    comparable = [m for m in metrics if m["delta"] is not None]
    if not comparable:
        return "Nothing to compare: the runs share no metric with values."
    wins_a = [m for m in comparable if m["better"] == "a"]
    wins_b = [m for m in comparable if m["better"] == "b"]
    n = len(comparable)
    if not wins_a and not wins_b:
        return f"A and B are level on all {n} metrics."
    if len(wins_a) == len(wins_b):
        return f"A and B split the {n} metrics: {len(wins_a)} each."
    side, wins = ("B", wins_b) if len(wins_b) > len(wins_a) else ("A", wins_a)
    best = max(wins, key=lambda m: abs(m["delta"]))
    return f"{side} wins {len(wins)} of {n} metrics; biggest gain {best['name']} {abs(best['delta']):+.2f}"


# ---- test set identity ---------------------------------------------------------------------------------------------

def id_of_testset(pairs: Iterable[tuple[str, str]]) -> str | None:
    """Stable id of a test set: a short hash of its (question id, question) pairs, order-free. None when empty."""
    items = sorted({(str(q), str(text or "")) for q, text in pairs})
    if not items:
        return None
    return "ts-" + hashlib.sha256(json.dumps(items, ensure_ascii=False).encode("utf-8")).hexdigest()[:12]


def run_testset(run: dict[str, Any]) -> str | None:
    """The test set a run used: the id recorded in its config, else (older runs) the id of its rows' questions,
    else None (no rows)."""
    stored = (run.get("config") or {}).get("testset")
    if stored:
        return stored
    return id_of_testset((r.get("question_id"), r.get("question")) for r in run.get("rows") or [] if r.get("question_id"))


# ---- many runs -----------------------------------------------------------------------------------------------------

MANY_MIN, MANY_MAX = 2, 20
TOO_FEW_QUESTIONS = 5


def load_for_compare(run_ids: list[str], get: Callable[[str], dict[str, Any] | None]) -> list[dict[str, Any]]:
    """The runs to compare, checked: 2-20 different ids of finished runs. Raises ValueError with a readable message."""
    if not isinstance(run_ids, list) or not all(isinstance(i, str) and i for i in run_ids):
        raise ValueError("run_ids must be a list of run ids")
    if len(run_ids) < MANY_MIN or len(run_ids) > MANY_MAX:
        raise ValueError(f"pick {MANY_MIN} to {MANY_MAX} runs to compare (got {len(run_ids)})")
    if len(set(run_ids)) != len(run_ids):
        raise ValueError("each run can be picked once")
    runs, unknown = [], []
    for rid in run_ids:
        run = get(rid)
        if run is None:
            unknown.append(rid)
        else:
            runs.append(run)
    if unknown:
        raise ValueError(f"unknown run id(s): {', '.join(unknown)}")
    unfinished = [f"{r['run_id']} ({r.get('status')})" for r in runs if r.get("status") != "done" or not r.get("summary")]
    if unfinished:
        raise ValueError(f"only finished runs can be compared: {', '.join(unfinished)}")
    return runs


def _summary_value(run: dict[str, Any], group: str, name: str) -> float | None:
    v = ((run.get("summary") or {}).get(group) or {}).get(name)
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def compare_many(runs: list[dict[str, Any]]) -> dict[str, Any]:
    """Compare 2-20 finished runs on the summary metrics all of them have (higher is better; `avg_calls`, lower is
    better and not on a 0-1 scale, is left out). `overall` = mean of those metrics; a run passes when none of them is
    below its THRESHOLDS bad value; the winner is the passing run with the highest overall (None if none passes).
    `metrics` holds only the shared ones; `own_metrics` holds every value of the run."""
    shared = [(g, n) for g, names in GROUPS.items() for n in names
              if n not in LOWER_IS_BETTER and all(_summary_value(r, g, n) is not None for r in runs)]
    names = [n for _g, n in shared]
    out_runs = []
    for r in runs:
        cfg = r.get("config") or {}
        metrics = {n: _summary_value(r, g, n) for g, n in shared}
        # every value the run has (also those some other run lacks, and avg_calls): the UI works out which metrics to drop
        own = {n: v for g, names in GROUPS.items() for n in names if (v := _summary_value(r, g, n)) is not None}
        vals = [v for v in metrics.values() if v is not None]
        bad = [n for n, v in metrics.items() if status_for(n, v) == "bad"]
        questions = len(r.get("rows") or []) or int(r.get("total") or 0)
        cost = (r.get("summary") or {}).get("cost_usd")
        out_runs.append({
            "run_id": r["run_id"], "label": r.get("label") or "", "started_at": r.get("started_at"),
            "answer_model": cfg.get("chat_model"), "judge_model": cfg.get("judge_model"),
            "judge_mode": cfg.get("judge_mode") or ("ragas" if cfg.get("judge_model") else None),
            "answer_format": answer_format(r), "testset": run_testset(r), "questions": questions,
            "metrics": metrics, "own_metrics": own, "overall": round(sum(vals) / len(vals), 4) if vals else None,
            "passes": bool(vals) and not bad, "bad_metrics": bad,
            "cost_per_question": round(float(cost) / questions, 6) if isinstance(cost, (int, float)) and questions else None,
        })
    best = {}
    for n in names:
        top = max(out_runs, key=lambda x: x["metrics"][n])  # first of equal values wins
        best[n] = top["run_id"]
    passing = [x for x in out_runs if x["passes"] and x["overall"] is not None]
    winner = max(passing, key=lambda x: x["overall"])["run_id"] if passing else None
    return {"runs": out_runs, "shared_metrics": names, "best_by_metric": best, "winner": winner,
            "warnings": _many_warnings(out_runs)}


def _many_warnings(runs: list[dict[str, Any]]) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    judges = sorted({r["judge_model"] for r in runs if r["judge_model"]})
    if len(judges) > 1:
        out.append({"kind": "judge_differs",
                    "text": f"The runs were scored by different judge models ({', '.join(judges)}); RAGAs scores are "
                            "not fully comparable."})
    modes = sorted({r["judge_mode"] for r in runs if r.get("judge_mode")})
    if len(modes) > 1:
        out.append({"kind": "judge_mode_differs",
                    "text": f"The runs were scored by different judging methods ({', '.join(modes)}); the scores are "
                            "not directly comparable."})
    sets = {r["testset"] for r in runs if r["testset"]}
    if len(sets) > 1:
        out.append({"kind": "testset_differs",
                    "text": "The runs used different test sets; their scores come from different questions."})
    formats = sorted({r["answer_format"] for r in runs})
    if len(formats) > 1:
        out.append({"kind": "format_differs",
                    "text": f"The runs used different answer formats ({', '.join(formats)}); answer metrics may "
                            "differ for that reason alone."})
    for r in runs:
        if r["questions"] < TOO_FEW_QUESTIONS:
            name = r["label"] or r["run_id"]
            out.append({"kind": "too_few_questions",
                        "text": f"{name} has only {r['questions']} question(s); its means can swing a lot."})
    return out
