"""Feed mock: ask the LLM for a messy documentation corpus (one call per team, in parallel), inject file-level
defects in Python, write the files plus EXPECTED.txt and manifest.json to data/mock/<timestamp>/.

The LLM is a parameter: `llm(system_prompt, instruction) -> str` (the reply text). Tests pass a fake one.
"""

import json
import random
import re
from collections import Counter
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from core.config import get_settings
from core.ingest.loaders import LOADERS

from .cases import (
    CONTENT_CASES,
    EXT,
    FILE_DEFECTS,
    FORMAT_HINT,
    FORMATS,
    NAME_SUFFIX,
    QUALITY,
    TEAM_TITLE,
    TEAMS,
    ContentCase,
)
from .defects import GenFile, apply_defects
from .pdf import make_pdf

try:
    import yaml
except ImportError:  # pragma: no cover
    yaml = None

PROMPTS_DIR = Path(__file__).parent / "prompts"
FOLDER_RE = re.compile(r"^\d{8}-\d{6}$")
LLM = Callable[[str, str], str]
METHODS = ("get", "post", "put", "patch", "delete", "head", "options")
_API_RE = re.compile(r"^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(/\S*)$", re.IGNORECASE)
MAX_FILE_CHARS = 2500


def default_llm() -> LLM:
    """The app's OpenRouter chat model (core/agent/model.py), built on the first call."""
    from langchain_core.messages import HumanMessage, SystemMessage

    from core.agent.model import make_chat_model

    settings = get_settings()
    model = make_chat_model(settings, timeout=170.0, max_retries=1, effort="low")

    def call(system: str, instruction: str) -> str:
        reply = model.invoke([SystemMessage(system), HumanMessage(instruction)])
        content = reply.content
        if isinstance(content, list):
            content = "".join(p.get("text", "") if isinstance(p, dict) else str(p) for p in content)
        return str(content)

    return call


def list_prompts() -> list[Path]:
    return sorted(PROMPTS_DIR.glob("*.md"))


# ---- plan ----------------------------------------------------------------------------------------------------

def _norm_path(path: str) -> str:
    path = re.sub(r"[?#].*$", "", path.strip())
    path = re.sub(r"\{\{[^}]*\}\}|\{[^}]*\}|:[A-Za-z_]\w*", "{}", path)  # path parameters: the name does not matter
    path = "/" + path.strip("/")
    return re.sub(r"/{2,}", "/", path)


def _api(method: str, path: str) -> str:
    return f"{method.upper()} {_norm_path(path)}"


def apis_from_manifest(items: Any) -> list[str]:
    out = []
    for item in items if isinstance(items, list) else []:
        m = _API_RE.match(str(item).strip())
        if m:
            out.append(_api(m.group(1), m.group(2)))
    return out


def apis_from_swagger(text: str, as_yaml: bool) -> set[str] | None:
    try:
        data = yaml.safe_load(text) if as_yaml and yaml is not None else json.loads(text)
    except Exception:  # noqa: BLE001
        return None
    paths = data.get("paths") if isinstance(data, dict) else None
    if not isinstance(paths, dict):
        return None
    return {_api(m, p) for p, item in paths.items() if isinstance(item, dict) for m in item if str(m).lower() in METHODS}


def apis_from_postman(text: str) -> set[str] | None:
    try:
        data = json.loads(text)
    except ValueError:
        return None
    if not isinstance(data, dict) or not isinstance(data.get("item"), list):
        return None
    found: set[str] = set()

    def walk(items: list) -> None:
        for it in items:
            if not isinstance(it, dict):
                continue
            if isinstance(it.get("item"), list):
                walk(it["item"])
            req = it.get("request")
            if not isinstance(req, dict) or not req.get("method"):
                continue
            url = req.get("url")
            if isinstance(url, dict) and isinstance(url.get("path"), list):
                path = "/" + "/".join(p if isinstance(p, str) else str(p.get("value", "")) for p in url["path"])
            else:
                raw = url.get("raw", "") if isinstance(url, dict) else str(url or "")
                path = re.sub(r"^(\w+://)?(\{\{[^}/]*\}\}|[^/]+)", "", raw.strip(), count=1) or "/"
            found.add(_api(str(req["method"]), path))

    walk(data["item"])
    return found


def count_apis(files: list[GenFile]) -> tuple[int, dict[str, int]]:
    """Distinct method+path over the generated files (defect copies and broken files are left out).
    Swagger and Postman are parsed; for the rest the LLM's per-file manifest is used."""
    apis: set[str] = set()
    sources = {"parsed": 0, "manifest": 0}
    for f in files:
        if f.origin != "generated" or f.unintended:
            continue
        got = None
        if f.kind in ("swagger_yaml", "swagger_json"):
            got = apis_from_swagger(f.text, f.kind == "swagger_yaml")
        elif f.kind == "postman":
            got = apis_from_postman(f.text)
        if got is not None:
            sources["parsed"] += 1
            apis |= got
        else:
            sources["manifest"] += 1
            apis |= set(f.apis)
    return len(apis), sources


def plan_files(rng: random.Random) -> tuple[list[str], list[dict[str, str]]]:
    """(chosen formats, requested files). At least 4 formats; 6-12 files so every team writes at least one."""
    formats = rng.sample(FORMATS, rng.randint(4, len(FORMATS)))
    total = rng.randint(max(len(TEAMS), len(formats)), 12)
    cycle = list(formats) * 3
    rng.shuffle(cycle)
    ordered = list(formats) + cycle[: total - len(formats)]
    rng.shuffle(ordered)
    requested, used = [], Counter()
    for i, fmt in enumerate(ordered):
        team = TEAMS[i % len(TEAMS)]
        base = f"{team}-{NAME_SUFFIX.get(fmt, 'docs' if fmt != 'json' else 'reference')}"
        used[base + fmt] += 1
        n = used[base + fmt]
        name = f"{base}{'' if n == 1 else f'-{n}'}.{EXT[fmt]}"
        while any(r["name"] == name for r in requested):
            name = f"{base}-{rng.randint(10, 99)}.{EXT[fmt]}"
        requested.append({"team": team, "format": fmt, "name": name})
    return formats, requested


def pick_content_cases(requested: list[dict[str, str]], chance: float, rng: random.Random) -> dict[str, list[ContentCase]]:
    """Roll each content case independently; give it to a random team whose files fit it. team -> cases."""
    per_team: dict[str, list[ContentCase]] = {t: [] for t in TEAMS}
    for case in CONTENT_CASES:
        if not rng.random() * 100 < chance:
            continue
        fits = [r for r in requested if case.needs is None or r["format"] in case.needs]
        if fits:
            per_team[rng.choice(fits)["team"]].append(case)
    return per_team


# ---- LLM calls ------------------------------------------------------------------------------------------------

def build_instruction(team: str, quality: str, files: list[dict[str, str]], cases: list[ContentCase]) -> str:
    lines = [
        f"You are writing the documentation of the {TEAM_TITLE[team]} team. Documentation quality of this team: {quality}.",
        "Write exactly these files (use these exact names):",
    ]
    lines += [f'- "{f["name"]}": {FORMAT_HINT[f["format"]]}' for f in files]
    if cases:
        lines.append("Work these into the files naturally, where the file type allows it. Never mention, label or hint at them in the files:")
        lines += [f"- {c.text}" for c in cases]
    lines += [
        f"Keep every file compact (at most about {MAX_FILE_CHARS} characters). All secrets and personal data must be obviously fake.",
        'Reply with ONLY a JSON object, no markdown fence: {"files":[{"name":"...","content":"<the full file text>","apis":["GET /path", "POST /other/{id}"]}]}',
        '"apis" lists every endpoint (METHOD /path) the file documents; use [] when it documents none.',
        "REQUESTED_FILES: " + json.dumps(files),
    ]
    return "\n".join(lines)


def parse_reply(text: str) -> list[dict[str, Any]]:
    """The `files` list of the model's reply (a fence or chatter around the JSON is tolerated)."""
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip())
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        raise ValueError("no JSON object in the reply")
    files = json.loads(text[start:end + 1]).get("files")
    if not isinstance(files, list):
        raise ValueError('the reply has no "files" list')  # noqa: TRY004
    return [f for f in files if isinstance(f, dict) and "content" in f]


def _ask_team(llm: LLM, system: str, instruction: str, attempts: int = 2) -> list[dict[str, Any]]:
    last: Exception | None = None
    for _ in range(attempts):
        try:
            return parse_reply(llm(system, instruction))
        except Exception as exc:  # noqa: BLE001 - a bad reply or a provider error: try once more, then give up
            last = exc
    raise RuntimeError(f"{type(last).__name__}: {last}")


def _to_file(req: dict[str, str], item: dict[str, Any]) -> GenFile:
    content = item["content"]
    if not isinstance(content, str):
        content = json.dumps(content, indent=2, ensure_ascii=False)
    content = content.replace("\r\n", "\n")
    data = make_pdf(content) if req["format"] == "pdf" else content.encode("utf-8")
    return GenFile(req["name"], req["format"], data, team=req["team"], apis=apis_from_manifest(item.get("apis")))


def invalid_kind(f: GenFile) -> str | None:
    """invalid_json / invalid_yaml when a generated structured file does not parse, else None."""
    try:
        if f.kind in ("json", "swagger_json", "postman"):
            json.loads(f.data.decode("utf-8"))
        elif f.kind == "swagger_yaml" and yaml is not None:
            yaml.safe_load(f.data.decode("utf-8"))
    except Exception:  # noqa: BLE001 - any parse failure means the model wrote a broken file
        return "invalid_yaml" if f.kind == "swagger_yaml" else "invalid_json"
    return None


def _team_files(llm: LLM, system: str, instruction: str, mine: list[dict[str, str]]) -> tuple[list[GenFile], list[str]]:
    """One team's files. If a JSON/YAML file does not parse, the call is repeated once; files still invalid
    afterwards are kept and marked as unintended defects (source: the LLM)."""
    team = mine[0]["team"]

    def build(items: list[dict[str, Any]]) -> tuple[list[GenFile], list[str]]:
        by_name = {str(i.get("name")): i for i in items}
        leftovers = [i for i in items if str(i.get("name")) not in {r["name"] for r in mine}]
        out, errs = [], []
        for req in mine:
            item = by_name.get(req["name"]) or (leftovers.pop(0) if leftovers else None)
            if item is None:
                errs.append(f"{team}: no content for {req['name']}")
                continue
            f = _to_file(req, item)
            f.unintended = invalid_kind(f)
            out.append(f)
        return out, errs

    files, errors = build(_ask_team(llm, system, instruction))
    if any(f.unintended for f in files):
        try:
            again, again_errors = build(_ask_team(llm, system, instruction))
        except RuntimeError:
            pass  # keep the first reply
        else:
            if sum(bool(f.unintended) for f in again) <= sum(bool(f.unintended) for f in files):
                files, errors = again, again_errors
    return files, errors


# ---- output ---------------------------------------------------------------------------------------------------

def _near_pairs(files: list[GenFile]) -> int:
    return sum(f.defect == "near_duplicate" for f in files)


def _exact_groups(files: list[GenFile]) -> int:
    """Files whose bytes equal an earlier file's (non-empty), counted from the written bytes."""
    seen, extra = set(), 0
    for f in files:
        if not f.data:
            continue
        extra += f.sha in seen
        seen.add(f.sha)
    return extra


def build_manifest(ts: str, prompt: str, chance: float, seed: int, files: list[GenFile], content_done: list[str],
                   file_done: list[str], errors: list[str]) -> dict[str, Any]:
    n_apis, api_sources = count_apis(files)
    by_format = Counter(f.kind for f in files)
    unintended: dict[str, list[str]] = {}
    for f in files:
        if f.unintended:
            unintended.setdefault(f.unintended, []).append(f.name)
    return {
        "run": ts, "prompt": prompt, "buggy_chance": chance, "seed": seed,
        "files": [{"name": f.name, "kind": f.kind, "supported": Path(f.name).suffix.lower() in LOADERS, "team": f.team,
                   "origin": f.origin, "defect": f.defect, "unintended": f.unintended, "source": f.source, "bytes": len(f.data), "sha256": f.sha}
                  for f in files],
        "counts": {
            "files": len(files),
            "by_format": {k: by_format[k] for k in FORMATS if by_format[k]},
            "apis": n_apis,
            "api_sources": api_sources,
            "duplicates": {"exact": _exact_groups(files), "near": _near_pairs(files)},
            "unintended_defects": unintended,
            "file_defects": dict(Counter(file_done)),
            "content_defects": dict(Counter(content_done)),
            "skipped_by_importer": sorted(f.name for f in files if Path(f.name).suffix.lower() not in LOADERS),
        },
        "errors": errors,
    }


def render_expected(m: dict[str, Any]) -> str:
    c = m["counts"]
    out = ["EXPECTED", "",
           "run", f"  folder:        {m['run']}", f"  prompt:        {m['prompt']}",
           f"  buggy_chance:  {m['buggy_chance']:g}", f"  seed:          {m['seed']}", "",
           f"files: {c['files']}"]
    out += [f"  {k}: {v}" for k, v in c["by_format"].items()]
    out += ["", f"apis (distinct method+path, original files only): {c['apis']}",
            f"  from parsed swagger/postman: {c['api_sources']['parsed']} files; from the LLM manifest: {c['api_sources']['manifest']} files",
            "", "duplicates", f"  exact: {c['duplicates']['exact']}", f"  near:  {c['duplicates']['near']}", "",
            f"file defects (injected in Python, verified): {sum(c['file_defects'].values())}"]
    out += [f"  {k}: {v}" for k, v in c["file_defects"].items()]
    out += ["", f"content defects (requested from the LLM, written unlabelled, not verified): {sum(c['content_defects'].values())}"]
    out += [f"  {k}: {v}" for k, v in c["content_defects"].items()]
    if c.get("unintended_defects"):
        out += ["", "unintended defects (model output invalid, not injected)"]
        for k, names in c["unintended_defects"].items():
            out += [f"  {k}: {len(names)}"] + [f"    {n}" for n in names]
    out += ["", f"importer will skip (unsupported type): {len(c['skipped_by_importer'])}"]
    out += [f"  {n}" for n in c["skipped_by_importer"]]
    if m["errors"]:
        out += ["", "generation errors"] + [f"  {e}" for e in m["errors"]]
    return "\n".join(out) + "\n"


def _free_folder(root: Path, now: datetime) -> tuple[str, Path]:
    while True:
        ts = now.strftime("%Y%m%d-%H%M%S")
        if not (root / ts).exists():
            return ts, root / ts
        now += timedelta(seconds=1)


def generate(buggy_chance: float, *, llm: LLM | None = None, out_root: Path | None = None, seed: int | None = None,
             prompt: str | None = None, now: datetime | None = None, workers: int = 6) -> dict[str, Any]:
    """Make one mock corpus; returns the manifest (also written to the folder)."""
    if not 0 <= buggy_chance <= 100:
        raise ValueError("buggy_chance must be between 0 and 100")
    seed = random.SystemRandom().randrange(1, 2**31) if seed is None else seed
    rng = random.Random(seed)
    prompts = list_prompts()
    if not prompts:
        raise RuntimeError("no prompt files in mockgen/prompts")
    chosen = next((p for p in prompts if p.name == prompt), None) if prompt else rng.choice(prompts)
    if chosen is None:
        raise ValueError(f"unknown prompt file: {prompt}")
    system = chosen.read_text(encoding="utf-8")
    llm = llm or default_llm()

    _, requested = plan_files(rng)
    per_team_cases = pick_content_cases(requested, buggy_chance, rng)
    quality = {t: rng.choice(QUALITY) for t in TEAMS}
    jobs = []
    for team in TEAMS:
        mine = [r for r in requested if r["team"] == team]
        if mine:
            jobs.append((team, mine, build_instruction(team, quality[team], mine, per_team_cases[team])))

    files: list[GenFile] = []
    errors: list[str] = []
    content_done: list[str] = []
    with ThreadPoolExecutor(max_workers=max(1, min(workers, len(jobs)))) as pool:
        futures = [(team, pool.submit(_team_files, llm, system, instr, mine)) for team, mine, instr in jobs]
        for team, fut in futures:
            try:
                got, errs = fut.result()
            except Exception as exc:  # noqa: BLE001
                errors.append(f"{team}: {exc}")
                continue
            files += got
            errors += errs
    if not files:
        raise RuntimeError("the model returned no usable files: " + "; ".join(errors))
    # a content case counts only if some file of its team could carry it
    kinds_by_team: dict[str, set[str]] = {}
    for f in files:
        kinds_by_team.setdefault(f.team, set()).add(f.kind)
    for team, cases in per_team_cases.items():
        for c in cases:
            if team in kinds_by_team and (c.needs is None or kinds_by_team[team] & set(c.needs)):
                content_done.append(c.id)

    file_done = apply_defects(files, buggy_chance, rng, FILE_DEFECTS)

    root = out_root if out_root is not None else get_settings().data_dir / "mock"
    ts, folder = _free_folder(root, now or datetime.now())
    folder.mkdir(parents=True)
    for f in files:
        (folder / f.name).write_bytes(f.data)
    manifest = build_manifest(ts, chosen.name, buggy_chance, seed, files, content_done, file_done, errors)
    (folder / "EXPECTED.txt").write_text(render_expected(manifest), encoding="utf-8")
    (folder / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest
