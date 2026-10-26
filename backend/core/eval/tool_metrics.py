"""Tool-call metrics (pure, deterministic): was the right tool chosen, with the right arguments?

Expected calls come from the test set (`expected_tools`: list of `{name, args?}`; `[]` = no tool expected;
`None` = not checked). Called tools are `{name, args}` dicts from the agent's `tool_call` events.

- `tool_selection` 1/0: the set of called tool names equals the set of expected names (no-tool case: 1 only when
  nothing was called). Repeating one tool does not change the set; `over_call` counts that.
- `args_match`: share of the expected argument checks that the matching call satisfied (None when the case has
  no argument checks). A check is lenient: a string expectation matches when the called value contains it
  (case-insensitive); any other expectation must be equal.
- `over_call`: calls beyond the number expected.
"""

from typing import Any

ROW_METRICS = ("tool_selection", "args_match")


def _arg_ok(expected: Any, actual: Any) -> bool:
    if actual is None:
        return False
    if isinstance(expected, str):
        return expected.strip().lower() in str(actual).lower()
    return expected == actual


def _checks_passed(exp_args: dict[str, Any], called_args: dict[str, Any]) -> int:
    return sum(1 for k, v in exp_args.items() if _arg_ok(v, (called_args or {}).get(k)))


def score_tools(called: list[dict[str, Any]], expected: list[dict[str, Any]] | None) -> dict[str, Any] | None:
    """Row result `{tool_selection, args_match, over_call, no_tool}`; None when the case does not check tools."""
    if expected is None:
        return None
    exp_names = {e["name"] for e in expected}
    called_names = {c["name"] for c in called}
    selection = 1.0 if called_names == exp_names else 0.0
    total = sum(len(e.get("args") or {}) for e in expected)
    args_match: float | None = None
    if total:
        pool = list(called)
        passed = 0
        for e in expected:
            exp_args = e.get("args") or {}
            same = [c for c in pool if c["name"] == e["name"]]
            if not exp_args or not same:
                continue
            best = max(same, key=lambda c: _checks_passed(exp_args, c.get("args") or {}))
            passed += _checks_passed(exp_args, best.get("args") or {})
            pool.remove(best)  # one call serves one expectation
        args_match = round(passed / total, 4)
    return {"tool_selection": selection, "args_match": args_match, "over_call": max(0, len(called) - len(expected)),
            "no_tool": not expected}


def _mean(vals: list[float]) -> float | None:
    return round(sum(vals) / len(vals), 4) if vals else None


def tools_summary(results: list[tuple[dict[str, Any] | None, int]]) -> dict[str, float | None]:
    """`results`: per answered question `(score_tools(...), number of calls)`. Summary of the `tools` group."""
    scored = [(s, n) for s, n in results if s is not None]
    no_tool = [s["tool_selection"] for s, _ in scored if s.get("no_tool")]
    args = [s["args_match"] for s, _ in scored if s["args_match"] is not None]
    return {
        "selection_accuracy": _mean([s["tool_selection"] for s, _ in scored]),
        "args_accuracy": _mean(args),
        "no_tool_accuracy": _mean(no_tool),
        "avg_calls": _mean([float(n) for _, n in results]),  # every answered question, checked or not
    }
