"""Know what changed in the docs since the diagrams were last updated.

  uv run --with pyyaml python scripts/diagram_sync.py status   # docs changed since last sync + pending log entries
  uv run --with pyyaml python scripts/diagram_sync.py diff     # the changes themselves (unified diff)
  uv run --with pyyaml python scripts/diagram_sync.py mark     # after updating the model and rebuilding: take a new snapshot

Tracked: README.md and docs/**/*.md, except docs/diagrams/** (the diagrams themselves).
Snapshot of the tracked files at the last sync: docs/diagrams/model/.snapshot/
Log of things noted while writing docs: docs/diagrams/model/PENDING.md
"""
import difflib, shutil, sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SNAP = ROOT / "docs/diagrams/model/.snapshot"
PENDING = ROOT / "docs/diagrams/model/PENDING.md"


def tracked():
    files = [ROOT / "README.md"] + sorted((ROOT / "docs").rglob("*.md"))
    return {str(f.relative_to(ROOT)): f for f in files if f.exists() and "docs/diagrams/" not in str(f.relative_to(ROOT))}


def changes():
    now, out = tracked(), []
    old = {str(f.relative_to(SNAP)): f for f in SNAP.rglob("*.md")} if SNAP.exists() else {}
    for rel, f in now.items():
        if rel not in old:
            out.append(("new", rel))
        elif f.read_text(encoding="utf-8") != old[rel].read_text(encoding="utf-8"):
            out.append(("changed", rel))
    out += [("deleted", rel) for rel in old if rel not in now]
    return out, old


def open_entries():
    if not PENDING.exists():
        return []
    text = PENDING.read_text(encoding="utf-8").split("## Done", 1)[0]
    return [l for l in text.splitlines() if l.startswith("- [ ]")]


cmd = sys.argv[1] if len(sys.argv) > 1 else "status"
ch, old = changes()
if cmd == "status":
    if not SNAP.exists():
        print("No snapshot yet: run `mark` once the diagrams match the docs.")
    print(f"Docs changed since last diagram sync: {len(ch)}")
    for kind, rel in ch:
        print(f"  {kind:8} {rel}")
    entries = open_entries()
    print(f"Open entries in PENDING.md: {len(entries)}")
    for e in entries:
        print("  " + e)
    print("Diagrams look up to date." if not ch and not entries else "Update needed: review these, edit the model, rebuild, then run `mark`.")
elif cmd == "diff":
    for kind, rel in ch:
        a = old[rel].read_text(encoding="utf-8").splitlines() if rel in old else []
        b = (ROOT / rel).read_text(encoding="utf-8").splitlines() if kind != "deleted" else []
        sys.stdout.writelines(l + "\n" for l in difflib.unified_diff(a, b, f"last-sync/{rel}", rel, lineterm="", n=1))
elif cmd == "mark":
    if SNAP.exists():
        shutil.rmtree(SNAP)
    for rel, f in tracked().items():
        dst = SNAP / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(f, dst)
    if PENDING.exists():
        head, _, done = PENDING.read_text(encoding="utf-8").partition("## Done")
        lines = head.splitlines()
        open_ = [l for l in lines if l.startswith("- [ ]")]
        keep = [l for l in lines if not l.startswith("- [ ]")]
        closed = [l.replace("- [ ]", f"- [x] {date.today().isoformat()}", 1) for l in open_]
        PENDING.write_text("\n".join(keep).rstrip() + "\n\n## Done\n" + "\n".join(closed + done.strip().splitlines()) + "\n", encoding="utf-8")
    print(f"Snapshot taken of {len(tracked())} docs; {len(open_entries())} open entries left.")
else:
    sys.exit(__doc__)
