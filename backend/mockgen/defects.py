"""File-level defects, applied in Python after generation. Each one adds a NEW file derived from a generated one
(the original stays as the clean truth) and is verified before it counts."""

import difflib
import hashlib
import json
import random
import re
from collections.abc import Callable
from dataclasses import dataclass, field

from .pdf import corrupt_pdf, make_pdf

try:  # PyYAML ships with the backend's dependencies, but this module must not break without it
    import yaml
except ImportError:  # pragma: no cover
    yaml = None

TEXT_KINDS = ("txt", "md", "tex")
JSON_KINDS = ("json", "swagger_json", "postman")


@dataclass
class GenFile:
    name: str
    kind: str  # one of cases.FORMATS
    data: bytes
    team: str = ""
    origin: str = "generated"  # generated | defect
    defect: str | None = None
    source: str | None = None  # name of the file a defect file was derived from
    apis: list[str] = field(default_factory=list)  # the LLM's manifest of its endpoints
    unintended: str | None = None  # invalid_json | invalid_yaml: the model's own output is broken (not injected)

    @property
    def text(self) -> str:
        return self.data.decode("utf-8", "replace")

    @property
    def sha(self) -> str:
        return hashlib.sha256(self.data).hexdigest()


def _split(name: str) -> tuple[str, str]:
    stem, dot, ext = name.rpartition(".")
    return (stem, "." + ext) if dot else (name, "")


def _unique(files: list[GenFile], name: str) -> str:
    taken = {f.name for f in files}
    stem, ext = _split(name)
    out, n = name, 2
    while out in taken:
        out, n = f"{stem}-{n}{ext}", n + 1
    return out


def _pick(files: list[GenFile], rng: random.Random, kinds: tuple[str, ...] | None) -> GenFile | None:
    base = [f for f in files if f.origin == "generated" and f.data and not f.unintended]
    pool = [f for f in base if kinds is None or f.kind in kinds] or base
    return rng.choice(pool) if pool else None


def _truncated_json(files, rng):
    src = _pick(files, rng, JSON_KINDS)
    if src is None:
        return None
    raw = src.data if src.kind in JSON_KINDS else json.dumps({"notes": src.text}, indent=2).encode()
    for frac in (0.6, 0.4, 0.2):
        cut = raw[: max(8, int(len(raw) * frac))]
        try:
            json.loads(cut.decode("utf-8", "ignore"))
        except ValueError:
            stem, _ = _split(src.name)
            return GenFile(_unique(files, f"{stem}-export.json"), "json" if src.kind not in JSON_KINDS else src.kind, cut)
    return None


def _empty_file(files, rng):
    return GenFile(_unique(files, "notes-empty.txt"), "txt", b"")


def _wrong_encoding(files, rng):
    src = _pick(files, rng, ("txt", "md"))
    if src is None:
        return None
    text = src.text + "\nCafé menü: üñî cödé – naïve façade\n"
    enc = rng.choice(("latin-1", "utf-16"))
    data = text.encode(enc, "replace")
    try:
        data.decode("utf-8")
        return None  # still valid UTF-8: not a defect
    except UnicodeDecodeError:
        pass
    stem, _ = _split(src.name)
    return GenFile(_unique(files, f"{stem}-legacy.txt"), "txt", data)


def _invalid_yaml(files, rng):
    src = _pick(files, rng, ("swagger_yaml",))
    text = src.text if src is not None and src.kind == "swagger_yaml" else "openapi: 3.0.3\ninfo:\n  title: Fragment API\npaths: {}\n"
    bad = text + "\n  - broken: [unclosed\n\t: bad\n    key: 'oops\n"
    if yaml is not None:
        try:
            yaml.safe_load(bad)
            return None
        except yaml.YAMLError:
            pass
    stem, _ = _split(src.name if src is not None else "spec")
    return GenFile(_unique(files, f"{stem}-draft.yaml"), "swagger_yaml", bad.encode())


def _corrupt_pdf(files, rng):
    src = _pick(files, rng, ("pdf",))
    data = src.data if src is not None and src.kind == "pdf" else make_pdf((_pick(files, rng, None) or GenFile("x", "txt", b"Fragment")).text)
    bad = corrupt_pdf(data)
    try:
        from io import BytesIO

        from pypdf import PdfReader

        PdfReader(BytesIO(bad), strict=True).pages[0].extract_text()
    except Exception:  # noqa: BLE001 - any failure means the PDF is really broken
        stem, _ = _split(src.name if src is not None else "guide.pdf")
        return GenFile(_unique(files, f"{stem}-print.pdf"), "pdf", bad)
    return None  # still readable strictly: not corrupt


def _exact_duplicate(files, rng):
    src = _pick(files, rng, None)
    if src is None:
        return None
    stem, ext = _split(src.name)
    return GenFile(_unique(files, f"{stem}-copy{ext}"), src.kind, src.data, source=src.name)


def _tweak_json(node, budget: list[int]):
    """Edit the first prose strings of a JSON value (never paths or short identifiers)."""
    if isinstance(node, dict):
        return {k: _tweak_json(v, budget) for k, v in node.items()}
    if isinstance(node, list):
        return [_tweak_json(v, budget) for v in node]
    if isinstance(node, str) and budget[0] > 0 and len(node) > 20 and " " in node and not node.startswith(("/", "{", "http")):
        budget[0] -= 1
        return node.replace(" the ", " this ", 1) + " (see the release notes)"
    return node


def _near_duplicate(files, rng):
    src = _pick(files, rng, TEXT_KINDS + JSON_KINDS + ("swagger_yaml",))
    if src is None or src.kind == "pdf":
        return None
    text = src.text
    new = None
    if src.kind in JSON_KINDS:
        try:
            new = json.dumps(_tweak_json(json.loads(text), [2]), indent=2, ensure_ascii=False)
        except ValueError:
            new = None
    if new is None:
        new = re.sub(r"\b(\d+)\b", lambda m: str(int(m.group(1)) + 1), text, count=2)
        new = re.sub(r"\b(the)\b", "this", new, count=2) + "\n\nLast reviewed: see the release notes.\n"
    if new == text or difflib.SequenceMatcher(None, text, new, autojunk=False).quick_ratio() < 0.9:
        return None
    stem, ext = _split(src.name)
    return GenFile(_unique(files, f"{stem}-v2{ext}"), src.kind, new.encode(), source=src.name)


def _tiny_fragment(files, rng):
    src = _pick(files, rng, None)
    snippet = re.sub(r"\s+", " ", src.text).strip()[:70] if src is not None else "Orders API"
    n = 1 + sum(f.defect == "tiny_fragment" for f in files)
    return GenFile(_unique(files, f"fragment-{n}.txt"), "txt", (snippet or "Orders API").encode())


APPLY: dict[str, Callable[[list[GenFile], random.Random], GenFile | None]] = {
    "truncated_json": _truncated_json,
    "empty_file": _empty_file,
    "wrong_encoding": _wrong_encoding,
    "invalid_yaml": _invalid_yaml,
    "corrupt_pdf": _corrupt_pdf,
    "exact_duplicate": _exact_duplicate,
    "near_duplicate": _near_duplicate,
    "tiny_fragment": _tiny_fragment,
}


def apply_defects(files: list[GenFile], chance: float, rng: random.Random, order: tuple[str, ...]) -> list[str]:
    """Roll each file-level defect independently with probability `chance` percent; add the verified result.
    Returns the defect ids actually injected (one file each)."""
    done: list[str] = []
    for defect in order:
        if not rng.random() * 100 < chance:
            continue
        for _ in range(3):  # a few attempts: some random edits can turn out to be no defect
            new = APPLY[defect](files, rng)
            if new is not None:
                new.origin, new.defect = "defect", defect
                files.append(new)
                done.append(defect)
                break
    return done
