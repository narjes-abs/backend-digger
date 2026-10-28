#!/usr/bin/env python3
"""Spread the timestamps of freshly seeded demo data over the last N days, consistently in every store.

Run it after scripts/seed_demo_data.py, while the app is IDLE (no requests, no ingest or eval run in flight).
The script rewrites files in place (same inode) so the running backend keeps working; it never needs a restart
for the logs and the SQLite stores.

How it works: every timestamp found anywhere (log lines, SQLite text columns incl. JSON blobs, chunk metadata in
Chroma and the keyword index, the new eval run JSON files) is collected and grouped into *spans* (one ingest run,
one chat session, one eval run, a cluster of untagged activity). Each span gets a new start time on a realistic
timetable (mostly weekdays, working hours in the local zone, a few quiet days); every timestamp is then mapped as
new_start + (t - old_start) * stretch. Ordering inside a span is kept, so a run starts before it finishes, and
spans keep their original order inside each phase (ingest first, then questions, a refresh, then evaluations).

Usage:  backend/.venv/bin/python scripts/backdate_demo_data.py  (Python 3.11+)
        [--days 14] [--dry-run] [--backup-dir DIR]
        [--data-dir data] [--manifest data/db/seed_manifest.json] [--seed 28]
Restore: copy the files from the backup dir back over data/ (the backend stopped), see the printed list.
Not touched: LangGraph checkpoint files (binary), the date inside eval run ids (cosmetic).
"""

from __future__ import annotations

import argparse
import bisect
import json
import os
import random
import re
import shutil
import sqlite3
import sys
import time
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
STAMP = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:Z|\+00:00)|\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?![\d.])")
KEY_IN_LINE = re.compile(r"\b(?:run_id|session|session_id)=(?:\"([^\"]*)\"|(\S+))")
LOG_LINE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z ")
KEY_COLUMNS = ("run_id", "last_run_id", "session_id")
SKIP_TABLES = {"chunks_fts", "chunks_fts_data", "chunks_fts_idx", "chunks_fts_docsize", "chunks_fts_config",
               "embedding_fulltext_search", "embedding_fulltext_search_data", "embedding_fulltext_search_idx",
               "embedding_fulltext_search_docsize", "embedding_fulltext_search_config", "embedding_fulltext_search_content"}
STRETCH = {"chat": 5.0, "assistant": 40.0, "anon": 30.0}  # turns minutes apart, a debugging hour, searches a few minutes apart


def parse(text: str) -> datetime:
    if " " in text and "T" not in text:
        return datetime.strptime(text, "%Y-%m-%d %H:%M:%S").replace(tzinfo=UTC)
    return datetime.fromisoformat(text.replace("Z", "+00:00")).astimezone(UTC)


def render(moment: datetime, like: str) -> str:
    """The timestamp `moment` in the same format as the original text `like`."""
    if " " in like and "T" not in like:
        return moment.strftime("%Y-%m-%d %H:%M:%S")
    if like.endswith("Z"):
        return moment.strftime("%Y-%m-%dT%H:%M:%S.") + f"{moment.microsecond // 1000:03d}Z"
    return moment.replace(microsecond=0).isoformat(timespec="seconds")


@dataclass
class Span:
    start: float
    end: float
    keys: set[str] = field(default_factory=set)
    kind: str = "anon"
    new_start: float = 0.0
    stretch: float = 1.0


class Store:
    """Everything that holds timestamps; `collect` reads, `rewrite` writes back through the mapping."""

    def __init__(self, data: Path) -> None:
        self.data = data
        self.logs = sorted((data / "logs").glob("*.log"))
        self.dbs = [p for p in sorted((data / "db").glob("*.sqlite")) if "checkpoints" not in p.name]
        self.dbs += [p for p in [data / "db" / "chroma" / "chroma.sqlite3"] if p.exists()]

    # -- reading ------------------------------------------------------------------------------------------------
    def collect(self, eval_files: list[Path]) -> list[tuple[float, str | None]]:
        out: list[tuple[float, str | None]] = []
        for path in self.logs:
            for rec in log_records(path):
                m = KEY_IN_LINE.search(rec[0])
                key = (m.group(1) or m.group(2)) if m else None
                out += [(parse(s).timestamp(), key) for s in STAMP.findall("\n".join(rec))]
        for path in self.dbs:
            for _, _, _, value, key in self._db_values(path):
                out += [(parse(s).timestamp(), key) for s in STAMP.findall(value)]
        for path in eval_files:
            out += [(parse(s).timestamp(), path.stem) for s in STAMP.findall(path.read_text(encoding="utf-8"))]
        return out

    def _db_values(self, path: Path):
        """(table, rowid-selector, column, text value, span key) of every text cell that holds a timestamp."""
        con = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=30)
        try:
            tables = [r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'") if r[0] not in SKIP_TABLES
                      and not r[0].startswith("sqlite_")]
            for t in tables:
                cols = [r[1] for r in con.execute(f'PRAGMA table_info("{t}")')]
                for rowid, *vals in con.execute(f'SELECT rowid, * FROM "{t}"'):
                    row = dict(zip(cols, vals, strict=True))
                    key = next((str(row[c]) for c in KEY_COLUMNS if row.get(c)), None)
                    if key is None and t == "embedding_metadata":
                        got = con.execute("SELECT string_value FROM embedding_metadata WHERE id=? AND key='run_id'", (row["id"],)).fetchone()
                        key = got[0] if got else None
                    if key is None and t == "embeddings":
                        got = con.execute("SELECT string_value FROM embedding_metadata WHERE id=? AND key='run_id'", (row["id"],)).fetchone()
                        key = got[0] if got else None
                    if key is None and t == "chunks_fts_content":
                        key = None
                    for c, v in row.items():
                        if isinstance(v, str) and STAMP.search(v):
                            yield t, rowid, c, v, key
        finally:
            con.close()

    # -- writing ------------------------------------------------------------------------------------------------
    def rewrite(self, fmap, eval_files: list[Path]) -> dict[str, int]:
        done: dict[str, int] = {}
        for path in self.logs:  # in place (same inode): the running handler appends to this file
            text = path.read_text(encoding="utf-8")
            records = log_records(path)
            mapped = [[STAMP.sub(lambda m: fmap(m.group(0)), line) for line in rec] for rec in records]
            mapped.sort(key=lambda rec: rec[0][:24])  # stable: equal stamps keep their order
            with path.open("r+", encoding="utf-8") as f:
                f.write("\n".join("\n".join(r) for r in mapped) + ("\n" if text.endswith("\n") else ""))
                f.truncate()
            done[f"log:{path.name}"] = len(mapped)
        for path in self.dbs:
            n = 0
            con = sqlite3.connect(path, timeout=30)
            try:
                for table, rowid, col, value, _ in list(self._db_values(path)):
                    new = STAMP.sub(lambda m: fmap(m.group(0)), value)
                    if new != value:
                        con.execute(f'UPDATE "{table}" SET "{col}"=? WHERE rowid=?', (new, rowid))
                        n += 1
                con.commit()
            finally:
                con.close()
            done[f"db:{path.name}"] = n
        for path in eval_files:
            text = path.read_text(encoding="utf-8")
            path.write_text(STAMP.sub(lambda m: fmap(m.group(0)), text), encoding="utf-8")
            done[f"eval-json:{path.name}"] = len(STAMP.findall(text))
        return done


def log_records(path: Path) -> list[list[str]]:
    """The records of a log file: a line that starts with a stamp, plus any continuation lines after it."""
    records: list[list[str]] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if LOG_LINE.match(line) or not records:
            records.append([line])
        else:
            records[-1].append(line)
    return records


def build_spans(points: list[tuple[float, str | None]], gap_s: float) -> list[Span]:
    keyed: dict[str, Span] = {}
    for t, key in points:
        if key:
            s = keyed.setdefault(key, Span(t, t))
            s.start, s.end = min(s.start, t), max(s.end, t)
            s.keys.add(key)
    spans = sorted(keyed.values(), key=lambda s: s.start)
    merged: list[Span] = []
    for s in spans:  # overlapping keyed spans are one span (a time maps to exactly one span)
        if merged and s.start <= merged[-1].end:
            merged[-1].end = max(merged[-1].end, s.end)
            merged[-1].keys |= s.keys
        else:
            merged.append(s)
    starts = [s.start for s in merged]
    loose: list[float] = []
    for t, key in points:
        if key:
            continue
        i = bisect.bisect_right(starts, t) - 1
        if not (i >= 0 and t <= merged[i].end):
            loose.append(t)
    loose.sort()
    anon: list[Span] = []
    for t in loose:
        if anon and t - anon[-1].end <= gap_s:
            anon[-1].end = t
        else:
            anon.append(Span(t, t))
    allspans = sorted(merged + anon, key=lambda s: s.start)
    out: list[Span] = []
    for s in allspans:  # an anon cluster may now touch a keyed span: merge so spans never overlap
        if out and s.start <= out[-1].end:
            out[-1].end = max(out[-1].end, s.end)
            out[-1].keys |= s.keys
        else:
            out.append(s)
    return out


def classify(spans: list[Span], manifest: dict) -> None:
    kinds = {"ingest": set(manifest.get("ingest_runs", [])), "chat": set(manifest.get("chat_sessions", [])),
             "assistant": set(manifest.get("assistant_sessions", [])), "eval": set(manifest.get("eval_runs", []))}
    for s in spans:
        s.kind = next((k for k, ids in kinds.items() if s.keys & ids), "anon")
        s.stretch = STRETCH.get(s.kind, 1.0)


DAY_WEIGHT = {0: 1.0, 1: 1.0, 2: 1.0, 3: 1.0, 4: 0.8, 5: 0.12, 6: 0.08}  # Monday=0
HOUR_WEIGHT = {8: 0.4, 9: 1.0, 10: 1.6, 11: 1.4, 12: 0.5, 13: 0.9, 14: 1.5, 15: 1.4, 16: 1.0, 17: 0.5}  # local hours


def plan(spans: list[Span], days: int, now: datetime, seed: int) -> None:
    """Give every span a new start. Phases keep their order: setup (ingest and what happens before the first question),
    questions and developer activity, a refresh re-index, then the evaluations and the Compare."""
    rng = random.Random(seed)
    local = now.astimezone()
    tz = local.tzinfo
    today = local.replace(hour=0, minute=0, second=0, microsecond=0)

    def at(day_back: int, hour: float) -> float:
        d = today - timedelta(days=day_back)
        return d.replace(hour=int(hour), minute=int((hour % 1) * 60), second=rng.randint(0, 59), tzinfo=tz).timestamp()

    first_q = next((i for i, s in enumerate(spans) if s.kind in ("chat", "assistant")), len(spans))
    last_q = max((i for i, s in enumerate(spans) if s.kind in ("chat", "assistant")), default=-1)
    first_eval = next((i for i, s in enumerate(spans) if s.kind == "eval"), len(spans))
    setup = spans[:first_q]
    middle = spans[first_q:first_eval]
    tail = spans[first_eval:]
    limit = now.timestamp() - 3600
    # setup: the first working day of the period, 25-40 minutes apart
    t = at(days - 1, 9.0)
    for s in setup:
        s.new_start = t
        t += (s.end - s.start) * s.stretch + rng.uniform(25, 40) * 60
    # a refresh re-index (ingest-kind span after the last question) goes to day -2; the rest of the middle is spread out
    refresh = [s for s in middle if s.kind == "ingest" and middle.index(s) > last_q - first_q]
    body = [s for s in middle if s not in refresh]
    def draw(n: int, newest_back: int) -> list[float]:
        """n start times on distinct days where possible (weekdays far more likely than weekends), working hours."""
        pool = list(range(newest_back, days - 1))
        found: list[float] = []
        while len(found) < n:
            order = sorted(pool, key=lambda b: rng.random() ** (1 / DAY_WEIGHT[(today - timedelta(days=b)).weekday()]), reverse=True)
            for back in order[: n - len(found)]:
                for _ in range(50):
                    hour = rng.choices(list(HOUR_WEIGHT), weights=list(HOUR_WEIGHT.values()))[0] + rng.random()
                    ts = at(back, hour)
                    if setup_end < ts < limit:
                        found.append(ts)
                        break
        return sorted(found)

    setup_end = (setup[-1].new_start + (setup[-1].end - setup[-1].start) + 3600) if setup else at(days - 1, 9.0)
    free = [s for s in body if s.kind in ("chat", "assistant")]  # questions may fall on any day, also the last two
    early = [s for s in body if s.kind not in ("chat", "assistant")]  # profiles and Playground: before the evaluations
    for group, newest in ((free, 0), (early, 3)):
        for s, ts in zip(group, draw(len(group), newest), strict=True):
            s.new_start = ts
    for s in refresh:
        s.new_start = at(2, 9.5 + 0.2 * refresh.index(s))
    # evaluations: day -2 afternoon, day -1 late morning, today morning; untagged spans around them follow the run before
    slots = [at(2, 14.5), at(1, 10.5), at(0, 8.5)]
    k, prev_end = 0, at(2, 9.5) + 3600
    for s in tail:
        if s.kind == "eval":
            s.new_start = max(slots[min(k, len(slots) - 1)], prev_end + 600)
            k += 1
        else:
            s.new_start = prev_end + rng.uniform(5, 20) * 60
        prev_end = s.new_start + (s.end - s.start) * s.stretch
    if prev_end > now.timestamp() - 300:
        raise SystemExit("the plan reaches into the future: run it earlier in the day or use fewer evaluation runs")
    ordered = sorted(spans, key=lambda s: s.new_start)
    for a, b in zip(ordered, ordered[1:], strict=False):  # never overlap
        if b.new_start < a.new_start + (a.end - a.start) * a.stretch:
            b.new_start = a.new_start + (a.end - a.start) * a.stretch + 120


def make_map(spans: list[Span]):
    starts = [s.start for s in spans]

    def fmap(text: str) -> str:
        t = parse(text).timestamp()
        i = max(bisect.bisect_right(starts, t) - 1, 0)
        s = spans[i]
        new = s.new_start + (t - s.start) * s.stretch
        return render(datetime.fromtimestamp(new, UTC), text)

    return fmap


def backup(files: list[Path], data: Path, dest: Path) -> None:
    for src in files:
        target = dest / src.relative_to(data)
        target.parent.mkdir(parents=True, exist_ok=True)
        if src.suffix in (".sqlite", ".sqlite3"):  # a plain copy of a live WAL database can be broken
            a, b = sqlite3.connect(f"file:{src}?mode=ro", uri=True), sqlite3.connect(target)
            a.backup(b)
            a.close()
            b.close()
        else:
            shutil.copy2(src, target)


def utimes(spans: list[Span], manifest: dict, data: Path, fmap) -> int:
    """Folders of ingest runs (data/raw/<run>, data/failed/<run>): the catalogue reads their modification time."""
    n = 0
    for s in spans:
        for key in s.keys & set(manifest.get("ingest_runs", [])):
            for root in ("raw", "failed"):
                p = data / root / key
                if p.exists():
                    ts = fmap(datetime.fromtimestamp(s.start, UTC).strftime("%Y-%m-%dT%H:%M:%S.000Z"))
                    t = parse(ts).timestamp()
                    for q in [p, *p.rglob("*")]:
                        os.utime(q, (t, t))
                    n += 1
    return n


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data-dir", type=Path, default=REPO / "data")
    ap.add_argument("--manifest", type=Path, default=None, help="seed manifest (default: <data-dir>/db/seed_manifest.json)")
    ap.add_argument("--days", type=int, default=14)
    ap.add_argument("--seed", type=int, default=28)
    ap.add_argument("--gap", type=float, default=90.0, help="seconds of silence that split untagged activity into clusters")
    ap.add_argument("--backup-dir", type=Path, default=None, help="where originals are copied (default: <data-dir>/.backup-pre-backdate)")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--allow-busy", action="store_true", help="skip the idle check")
    a = ap.parse_args()
    data = a.data_dir.resolve()
    manifest = json.loads((a.manifest or data / "db" / "seed_manifest.json").read_text())
    eval_files = [data / "eval" / "runs" / f"{r}.json" for r in manifest.get("eval_runs", []) if (data / "eval" / "runs" / f"{r}.json").exists()]
    st = Store(data)

    if not a.allow_busy:  # idle check: logs stop growing, no eval or ingest run in flight
        before = [p.stat().st_size for p in st.logs]
        time.sleep(6)
        if before != [p.stat().st_size for p in st.logs]:
            sys.exit("the logs are still growing: the app is not idle")
        ev = data / "db" / "eval.sqlite"
        if ev.exists():
            con = sqlite3.connect(f"file:{ev}?mode=ro", uri=True)
            if con.execute("SELECT count(*) FROM eval_runs WHERE status='running'").fetchone()[0]:
                sys.exit("an evaluation run is still running")

    points = st.collect(eval_files)
    spans = build_spans(points, a.gap)
    classify(spans, manifest)
    now = datetime.now(UTC)
    plan(spans, a.days, now, a.seed)
    fmap = make_map(spans)
    print(f"{len(points)} timestamps in {len(spans)} spans")
    for s in spans:
        print(f"  {s.kind:9} {datetime.fromtimestamp(s.start, UTC):%m-%d %H:%M:%S} -> "
              f"{datetime.fromtimestamp(s.new_start).astimezone():%a %m-%d %H:%M} local  x{s.stretch:g}  {sorted(s.keys)[:1]}")
    if a.dry_run:
        return
    dest = a.backup_dir or data / ".backup-pre-backdate"
    touched = [*st.logs, *st.dbs, *eval_files]
    backup(touched, data, dest)
    print("backup of", len(touched), "files in", dest)
    done = st.rewrite(fmap, eval_files)
    for k, v in done.items():
        print(f"  rewrote {k}: {v}")
    print("folder times set for", utimes(spans, manifest, data, fmap), "ingest run folders")


if __name__ == "__main__":
    main()
