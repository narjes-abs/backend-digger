#!/usr/bin/env python3
"""Convert an API documentation folder into files the ingest pipeline accepts.

    python scripts/convert_dataset.py SRC_DIR DEST_DIR [--openapi-as json|md]

- .yaml/.yml  OpenAPI 3 / Swagger 2 specs -> .json (same content; the ingest JSON loader then gives every endpoint
                its own chunk with an api_key). With --openapi-as md they become markdown instead (endpoints,
                parameters, request/response bodies, schemas). YAML files that are not OpenAPI are wrapped in a
                fenced yaml block in a .md file.
- .adoc       AsciiDoc -> markdown (headings, code blocks, tables, lists, links, admonitions).
- .md .json .txt .tex .pdf  copied unchanged.
- .DS_Store and any other type are skipped (and counted).

The folder structure is mirrored. SRC_DIR is never modified. Needs PyYAML (in the backend venv).
Prints counts per type, in and out.
"""

import json
import re
import shutil
import sys
from collections import Counter
from pathlib import Path

import yaml

COPY = {".md", ".json", ".txt", ".tex", ".pdf"}
METHODS = ("get", "put", "post", "delete", "options", "head", "patch", "trace")


# ----------------------------------------------------------------------------- OpenAPI -> markdown
class Spec:
    def __init__(self, doc: dict):
        self.doc = doc
        self.max_depth = 1  # how many levels of nested objects a body listing expands

    def resolve(self, ref: str):
        node = self.doc
        for part in ref.lstrip("#/").split("/"):
            node = node.get(part.replace("~1", "/").replace("~0", "~"), {}) if isinstance(node, dict) else {}
        return node

    def deref(self, node):
        seen = 0
        while isinstance(node, dict) and "$ref" in node and seen < 10:
            node = self.resolve(node["$ref"])
            seen += 1
        return node if isinstance(node, dict) else {}

    def type_of(self, s: dict) -> str:
        if "$ref" in s:
            return s["$ref"].split("/")[-1]
        t = s.get("type") or ("object" if "properties" in s else "")
        if t == "array":
            return f"array of {self.type_of(s.get('items') or {})}"
        for key in ("oneOf", "anyOf", "allOf"):
            if key in s:
                return f"{key}(" + ", ".join(self.type_of(x) for x in s[key]) + ")"
        extra = []
        if s.get("format"):
            extra.append(s["format"])
        if s.get("enum"):
            extra.append("enum: " + ", ".join(str(e) for e in s["enum"][:20]))
        for k in ("minLength", "maxLength", "pattern", "minimum", "maximum", "default"):
            if k in s:
                extra.append(f"{k}: {s[k]}")
        return t + (f" ({'; '.join(extra)})" if extra else "")

    def props(self, schema, depth=0, seen=(), prefix="", max_depth=None) -> list[str]:
        max_depth = self.max_depth if max_depth is None else max_depth
        """Bullet lines for the properties of a schema, resolving refs a few levels deep."""
        lines: list[str] = []
        raw = schema if isinstance(schema, dict) else {}
        ref = raw.get("$ref")
        if ref and (ref in seen or depth > max_depth):
            return lines
        s = self.deref(raw)
        seen = seen + ((ref,) if ref else ())
        for sub in s.get("allOf", []):
            lines += self.props(sub, depth, seen, prefix, max_depth)
        for key in ("oneOf", "anyOf"):
            for sub in s.get(key, []):
                lines.append(f"{'  ' * depth}- {key} option: {self.type_of(sub)}")
                lines += self.props(sub, depth + 1, seen, prefix, max_depth)
        if s.get("type") == "array" and s.get("items"):
            lines.append(f"{'  ' * depth}- items: {self.type_of(s['items'])}")
            lines += self.props(s["items"], depth + 1, seen, prefix, max_depth)
        required = set(s.get("required") or [])
        for name, ps in (s.get("properties") or {}).items():
            pd = self.deref(ps)
            desc = " ".join(str(pd.get("description") or ps.get("description") or "").split()) if isinstance(ps, dict) else ""
            req = ", required" if name in required else ""
            ex = pd.get("example", ps.get("example") if isinstance(ps, dict) else None)
            tail = f" Example: `{ex}`" if ex is not None and not isinstance(ex, (dict, list)) else ""
            lines.append(f"{'  ' * depth}- `{prefix}{name}` ({self.type_of(ps if isinstance(ps, dict) else {})}{req}): {desc}{tail}".rstrip())
            if pd.get("properties") or pd.get("items") or pd.get("allOf"):
                lines += self.props(ps, depth + 1, seen, prefix, max_depth)
        return lines


def _para(text) -> str:
    return str(text).strip() if text else ""


def _norm_swagger2(doc: dict) -> dict:
    """Light adaptation so Swagger 2 specs render with the same code (definitions -> components.schemas)."""
    if "swagger" in doc and "components" not in doc:
        doc = dict(doc)
        doc["components"] = {"schemas": doc.get("definitions", {}), "parameters": doc.get("parameters", {})}
    return doc


def openapi_to_md(doc: dict, filename: str) -> str:
    doc = _norm_swagger2(doc)
    sp = Spec(doc)
    info = doc.get("info", {})
    out = [f"# {info.get('title', filename)}", ""]
    meta = [f"Source file: {filename}", f"Spec version: {doc.get('openapi') or doc.get('swagger')}",
            f"API version: {info.get('version', '')}"]
    for s in doc.get("servers") or []:
        meta.append(f"Server: {s.get('url')} {s.get('description') or ''}".strip())
    if doc.get("host"):
        meta.append(f"Server: {doc.get('schemes', ['https'])[0]}://{doc['host']}{doc.get('basePath', '')}")
    out += [f"- {m}" for m in meta if m.split(': ', 1)[-1].strip()] + [""]
    if info.get("description"):
        out += ["## Overview", "", _demote(_para(info["description"])), ""]
    tags = doc.get("tags") or []
    if tags:
        out += ["## Tags", ""] + [f"- **{t.get('name')}**: {' '.join(str(t.get('description') or '').split())}" for t in tags] + [""]
    sec = (doc.get("components") or {}).get("securitySchemes") or doc.get("securityDefinitions") or {}
    if sec:
        out += ["## Security schemes", ""]
        for n, s in sec.items():
            out.append(f"- `{n}`: type {s.get('type')} {s.get('scheme') or ''} {s.get('in') or ''} {' '.join(str(s.get('description') or '').split())}".rstrip())
        out.append("")
    out += ["## Endpoints", ""]
    for path, item in (doc.get("paths") or {}).items():
        if not isinstance(item, dict):
            continue
        common = item.get("parameters", [])
        for method in METHODS:
            op = item.get(method)
            if not isinstance(op, dict):
                continue
            out += [f"### {method.upper()} {path}", ""]
            if op.get("summary"):
                out += [f"Summary: {op['summary']}", ""]
            if op.get("operationId"):
                out.append(f"- operationId: `{op['operationId']}`")
            if op.get("tags"):
                out.append(f"- tags: {', '.join(op['tags'])}")
            if op.get("deprecated"):
                out.append("- deprecated: true")
            if op.get("description"):
                out += ["", _demote(_para(op["description"], ), 4)]
            params = [sp.deref(p) for p in (common + (op.get("parameters") or []))]
            if params:
                out += ["", "Parameters:", ""]
                for p in params:
                    sch = p.get("schema") or p
                    out.append(f"- `{p.get('name')}` (in {p.get('in')}, {sp.type_of(sch)}{', required' if p.get('required') else ''}): "
                               f"{' '.join(str(p.get('description') or '').split())}")
            rb = sp.deref(op.get("requestBody") or {})
            if rb:
                out += ["", f"Request body{' (required)' if rb.get('required') else ''}: {' '.join(str(rb.get('description') or '').split())}", ""]
                for ctype, body in (rb.get("content") or {}).items():
                    out.append(f"- content type `{ctype}`: {sp.type_of((body or {}).get('schema') or {})}")
                    out += ["  " + ln for ln in sp.props((body or {}).get("schema") or {}, 1)]
            body_param = next((p for p in params if p.get("in") == "body"), None)
            if body_param and not rb:
                out += ["", "Request body schema:"] + sp.props(body_param.get("schema") or {}, 1)
            resp = op.get("responses") or {}
            if resp:
                out += ["", "Responses:", ""]
                for code, r in resp.items():
                    rd = sp.deref(r)
                    out.append(f"- **{code}**: {' '.join(str(rd.get('description') or '').split())}")
                    for h, hv in (rd.get("headers") or {}).items():
                        out.append(f"  - header `{h}`: {' '.join(str(sp.deref(hv).get('description') or '').split())}")
                    contents = rd.get("content") or ({"": {"schema": rd["schema"]}} if "schema" in rd else {})
                    for ctype, body in contents.items():
                        out.append(f"  - content `{ctype}`: {sp.type_of((body or {}).get('schema') or {})}")
                        out += ["  " + ln for ln in sp.props((body or {}).get("schema") or {}, 1)]
            out.append("")
    schemas = (doc.get("components") or {}).get("schemas") or {}
    if schemas:
        out += ["## Schemas", ""]
        for name, s in schemas.items():
            sd = sp.deref(s)
            out += [f"### Schema {name}", ""]
            if sd.get("description"):
                out += [" ".join(str(sd["description"]).split()), ""]
            out.append(f"Type: {sp.type_of(s)}")
            out += sp.props(s, 0, (f"#/components/schemas/{name}",), max_depth=0)
            out.append("")
    return "\n".join(out).rstrip() + "\n"


def _demote(text: str, to: int = 3) -> str:
    """Push headings inside long descriptions below the heading level they sit under."""
    def fix(m):
        return "#" * min(6, max(len(m.group(1)), 1) + to) + " " + m.group(2)
    in_code = False
    lines = []
    for ln in text.split("\n"):
        if ln.strip().startswith("```"):
            in_code = not in_code
        lines.append(ln if in_code else re.sub(r"^(#{1,6}) +(.*)$", fix, ln))
    return "\n".join(lines)


def load_openapi(path: Path):
    docs = [d for d in yaml.safe_load_all(path.read_text(encoding="utf-8", errors="replace")) if d is not None]
    if len(docs) == 1 and isinstance(docs[0], dict) and ("openapi" in docs[0] or "swagger" in docs[0]):
        return docs[0]
    return None


def yaml_to_md(path: Path) -> str:
    text = path.read_text(encoding="utf-8", errors="replace")
    docs = [d for d in yaml.safe_load_all(text) if d is not None]
    if len(docs) == 1 and isinstance(docs[0], dict) and ("openapi" in docs[0] or "swagger" in docs[0]):
        return openapi_to_md(docs[0], path.name)
    return f"# {path.name}\n\n```yaml\n{text.rstrip()}\n```\n"


# ----------------------------------------------------------------------------- AsciiDoc -> markdown
_INLINE = [
    (re.compile(r"xref:([^\[\s]+)\[([^\]]*)\]"), lambda m: f"[{m.group(2) or m.group(1)}]({m.group(1)})"),
    (re.compile(r"<<([^,>]+),([^>]+)>>"), lambda m: m.group(2)),
    (re.compile(r"<<([^>]+)>>"), lambda m: m.group(1)),
    (re.compile(r"(https?://[^\s\[]+)\[([^\]]*)\]"), lambda m: f"[{m.group(2) or m.group(1)}]({m.group(1)})"),
    (re.compile(r"link:([^\[\s]+)\[([^\]]*)\]"), lambda m: f"[{m.group(2) or m.group(1)}]({m.group(1)})"),
    (re.compile(r"image:{1,2}([^\[\s]+)\[([^\]]*)\]"), lambda m: f"![{m.group(2)}]({m.group(1)})"),
    (re.compile(r"(?<![\w*])\*([^\s*][^*]*?)\*(?![\w*])"), lambda m: f"**{m.group(1)}**"),
    (re.compile(r"\+\+\+(.*?)\+\+\+"), lambda m: m.group(1)),
    (re.compile(r"(?<![\w`+])\+([^\s+][^+]*?)\+(?![\w`+])"), lambda m: f"`{m.group(1)}`"),
    (re.compile(r"kbd:\[([^\]]*)\]"), lambda m: f"`{m.group(1)}`"),
]
_ADMON = {"NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"}


def _inline(line: str) -> str:
    parts = re.split(r"(`[^`]*`)", line)  # leave code spans alone
    for i in range(0, len(parts), 2):
        for rx, fn in _INLINE:
            parts[i] = rx.sub(fn, parts[i])
    return "".join(parts)


def adoc_to_md(path: Path) -> str:
    lines = path.read_text(encoding="utf-8", errors="replace").split("\n")
    out: list[str] = []
    i, n = 0, len(lines)
    lang = ""
    title_set = False
    pending_title = ""
    while i < n:
        ln = lines[i]
        s = ln.strip()
        # comments
        if s.startswith("////"):
            i += 1
            while i < n and not lines[i].strip().startswith("////"):
                i += 1
            i += 1
            continue
        if s.startswith("//") and not s.startswith("///"):
            i += 1
            continue
        # code / listing / literal blocks
        if re.fullmatch(r"-{4,}|\.{4,}", s):
            delim = s
            i += 1
            block = []
            while i < n and lines[i].strip() != delim:
                block.append(lines[i])
                i += 1
            i += 1
            out += ([f"**{pending_title}**", ""] if pending_title else []) + [f"```{lang}", *block, "```", ""]
            lang = pending_title = ""
            continue
        # tables
        if re.fullmatch(r"\|={3,}", s):
            i += 1
            rows: list[list[str]] = []
            cur: list[str] = []
            header_flag = True
            cells: list[tuple[int, int, str]] = []  # (colspan, rowspan, text)
            first_row_cells = 0
            seen_cells = False
            while i < n and not re.fullmatch(r"\|={3,}", lines[i].strip()):
                row = lines[i].strip()
                m2 = re.match(r"^(?:(\d+)?(?:\.(\d+))?\+|\d+\*|[a-z])?\|(.*)$", row)
                if m2:
                    parts = [m2.group(3)] if True else []
                    body = m2.group(3)
                    pieces = re.split(r"\s\|", body)
                    cells.append((int(m2.group(1) or 1), int(m2.group(2) or 1), pieces[0].strip()))
                    cells += [(1, 1, c.strip()) for c in pieces[1:]]
                    if not seen_cells:
                        first_row_cells += len(pieces)
                elif row == "":
                    if cells:
                        seen_cells = True
                elif cells:
                    sp = cells[-1]
                    cells[-1] = (sp[0], sp[1], sp[2] + " " + row)
                i += 1
            i += 1
            width = max(first_row_cells, 1)
            rows, pending_span = [], {}
            k = 0
            while k < len(cells):
                row, col = [], 0
                while col < width and k < len(cells):
                    if pending_span.get(col, 0) > 0:
                        row.append(pending_span[col + 1000]); pending_span[col] -= 1; col += 1; continue
                    cs, rs, text = cells[k]; k += 1
                    for _ in range(cs):
                        row.append(text)
                        if rs > 1:
                            pending_span[col] = rs - 1; pending_span[col + 1000] = text
                        col += 1
                while col < width and pending_span.get(col, 0) > 0:
                    row.append(pending_span[col + 1000]); pending_span[col] -= 1; col += 1
                rows.append(row)
            out += _table(rows, header_flag, pending_title) + [""]
            pending_title = ""
            continue
        # block attributes, e.g. [source,json] [NOTE] [#id] [cols="1,2"]
        m = re.fullmatch(r"\[(.*)\]", s)
        if m and not s.startswith("[["):
            inner = m.group(1)
            first = inner.split(",")[0].strip()
            if first in ("source", "listing"):
                parts = [p.strip() for p in inner.split(",")]
                lang = parts[1] if len(parts) > 1 and "=" not in parts[1] else ""
            elif first.upper() in _ADMON:
                out.append(f"> **{first.upper()}:**")
                i += 1
                continue
            i += 1
            continue
        if re.fullmatch(r"\[\[.*\]\]", s):
            i += 1
            continue
        # example / sidebar / quote blocks: keep content
        if re.fullmatch(r"={4,}|_{4,}|\*{4,}", s):
            i += 1
            continue
        # attributes
        if re.match(r"^:[\w-]+!?:", s):
            i += 1
            continue
        # includes and conditionals
        if s.startswith("include::"):
            out += [f"(Included file: {s[len('include::'):].split('[')[0]})", ""]
            i += 1
            continue
        if re.match(r"^(ifdef|ifndef|ifeval|endif)::", s):
            i += 1
            continue
        # block title
        if re.match(r"^\.[^\s.]", s) and not s.startswith(".."):
            pending_title = s[1:]
            i += 1
            continue
        m = re.match(r"^(={1,6}) +(.*)$", s)
        if m:
            level = len(m.group(1))
            out += ["", f"{'#' * level} {_inline(m.group(2))}", ""]
            title_set = True
            i += 1
            continue
        m = re.match(r"^(\*+|-)\s+(.*)$", ln.rstrip())
        if m:
            out.append(f"{'  ' * (len(m.group(1)) - 1 if m.group(1) != '-' else 0)}- {_inline(m.group(2))}")
            i += 1
            continue
        m = re.match(r"^(\.+)\s+(.*)$", ln.rstrip())
        if m and not s.startswith(".."):
            out.append(f"{'   ' * (len(m.group(1)) - 1)}1. {_inline(m.group(2))}")
            i += 1
            continue
        m = re.match(r"^(NOTE|TIP|IMPORTANT|WARNING|CAUTION):\s+(.*)$", s)
        if m:
            out.append(f"> **{m.group(1)}:** {_inline(m.group(2))}")
            i += 1
            continue
        if s == "+":
            out.append("")
            i += 1
            continue
        if s.startswith("image::"):
            out += [_inline(s.replace("image::", "image:", 1)), ""]
            i += 1
            continue
        out.append(_inline(ln.rstrip()))
        i += 1
    text = "\n".join(out)
    text = re.sub(r"\n{3,}", "\n\n", text).strip() + "\n"
    if not text.lstrip().startswith("# "):
        text = f"# {path.stem}\n\n{text}" if not re.search(r"^#{1,2} ", text, re.M) else text
    return text


def _table(rows: list[list[str]], header: bool, title: str) -> list[str]:
    if not rows:
        return []
    width = max(len(r) for r in rows)
    # asciidoc tables without explicit rows put every cell in a row of `cols`; rows are already grouped by blank lines
    if len(rows) == 1 and width > 1:
        cols = width  # cannot know; keep as one row
    rows = [r + [""] * (width - len(r)) for r in rows]
    esc = lambda c: _inline(c).replace("|", "\\|")  # noqa: E731
    out = ([f"**{title}**", ""] if title else [])
    head = rows[0] if header or len(rows) > 1 else [""] * width
    body = rows[1:] if header or len(rows) > 1 else rows
    out.append("| " + " | ".join(esc(c) for c in head) + " |")
    out.append("|" + "---|" * width)
    out += ["| " + " | ".join(esc(c) for c in r) + " |" for r in body]
    return out


# ----------------------------------------------------------------------------- driver
def main(argv: list[str]) -> int:
    args = list(argv[1:])
    openapi_as = "json"
    if "--openapi-as" in args:
        k = args.index("--openapi-as")
        openapi_as = args[k + 1] if k + 1 < len(args) else ""
        del args[k:k + 2]
    if len(args) != 2 or openapi_as not in ("json", "md"):
        print(__doc__)
        return 2
    src, dest = Path(args[0]).expanduser().resolve(), Path(args[1]).expanduser().resolve()
    if not src.is_dir() or src == dest or dest in src.parents or src in dest.parents:
        print("SRC_DIR must be an existing folder, and DEST_DIR must be outside it")
        return 2
    cin, cout, skipped, errors = Counter(), Counter(), Counter(), []
    used: set[Path] = set()
    for f in sorted(src.rglob("*")):
        if not f.is_file():
            continue
        ext = f.suffix.lower()
        if f.name == ".DS_Store":
            skipped["ds_store"] += 1
            continue
        rel = f.relative_to(src)
        cin[ext] += 1
        try:
            if ext in COPY:
                target = dest / rel
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(f, target)
                cout[ext] += 1
            elif ext in (".yaml", ".yml") and openapi_as == "json" and (spec := load_openapi(f)) is not None:
                target = dest / rel.with_suffix(".json")
                if target in used or (src / rel.with_suffix(".json")).exists():
                    target = dest / (str(rel) + ".json")
                used.add(target)
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(json.dumps(spec, indent=1, ensure_ascii=False, default=str), encoding="utf-8")
                cout[".json (from " + ext + ")"] += 1
            elif ext in (".yaml", ".yml", ".adoc"):
                target = dest / rel.with_suffix(".md")
                if target in used or (dest / rel.with_suffix(".md")).exists() and (src / rel.with_suffix(".md")).exists():
                    target = dest / (str(rel) + ".md")  # keep both when a sibling .md has the same stem
                used.add(target)
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(yaml_to_md(f) if ext != ".adoc" else adoc_to_md(f), encoding="utf-8")
                cout[".md (from " + ext + ")"] += 1
            else:
                skipped[ext or "none"] += 1
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{rel}: {type(exc).__name__}: {exc}")
    print("in :", dict(cin))
    print("out:", dict(cout))
    print("skipped:", dict(skipped))
    for e in errors:
        print("ERROR", e)
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
