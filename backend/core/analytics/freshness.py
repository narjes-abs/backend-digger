"""Freshness: how old is each source's last index run, and which sources are stale (older than STALE_DAYS)."""

from datetime import datetime
from typing import Any

from core.analytics._common import log_ref
from core.logs.reader import parse_time


def freshness_report(sources: list[dict[str, Any]], now: datetime, stale_days: int) -> dict[str, Any]:
    """`sources` are the rows of core.ingest.catalog.list_sources (id, name, last_indexed, documents, chunks, failed)."""
    rows, undated = [], 0
    for s in sources:
        at = parse_time(s.get("last_indexed") or "")
        if at is None:
            undated += 1
            continue
        age = max((now - at).total_seconds() / 86400, 0.0)
        rows.append({"source_id": s["id"], "name": s["name"], "age_days": round(age, 2), "stale": age > stale_days,
                     "last_indexed": s["last_indexed"], "documents": s.get("documents", 0), "chunks": s.get("chunks", 0),
                     "failed": s.get("failed", 0)})
    rows.sort(key=lambda r: -r["age_days"])
    stale = [r for r in rows if r["stale"]]
    if not rows:
        text = "No sources indexed yet"
    elif stale:
        names = ", ".join(r["name"] for r in stale[:3]) + (f" and {len(stale) - 3} more" if len(stale) > 3 else "")
        text = f"{len(stale)} source{'s' if len(stale) != 1 else ''} stale (> {stale_days} days): {names}"
    else:
        text = f"All {len(rows)} source{'s' if len(rows) != 1 else ''} indexed within {stale_days} days"
    highlights = []
    if rows:
        highlights.append({"metric": "Age", "best": f"freshest {rows[-1]['name']} ({rows[-1]['age_days']:.1f} d)",
                           "worst": f"oldest {rows[0]['name']} ({rows[0]['age_days']:.1f} d)"})
    return {
        "briefing": {"text": text, "module": "ingest", "log": log_ref("ingest")},
        "sources": rows,
        "summary": {"sources": len(rows), "stale": len(stale), "stale_days": stale_days, "undated": undated,
                    "oldest": rows[0] if rows else None, "freshest": rows[-1] if rows else None, "highlights": highlights},
    }
