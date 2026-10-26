"""Build the interactive user-journey page from docs/diagrams/model/system.yaml.

Run: uv run -q --with pyyaml python scripts/build_journey.py
Writes docs/diagrams/views/user-journey.html (self-contained, works from file://).
Slices inherit from the parent node when missing (same rule as scripts/model_tree.py).
"""
import json
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
MODEL = ROOT / "docs/diagrams/model/system.yaml"
OUT = ROOT / "docs/diagrams/views/user-journey.html"

m = yaml.safe_load(MODEL.read_text(encoding="utf-8"))
order = list(m["meta"]["slices"])
nodes = {}


def walk(items, par, inherited, inherited_code):
    for n in items:
        nid = n["id"]
        if nid in nodes:
            raise SystemExit(f"duplicate id {nid}")
        sl = n.get("slice", inherited)
        if sl not in order:
            raise SystemExit(f"{nid}: bad slice {sl}")
        kids = n.get("children", [])
        nodes[nid] = {
            "id": nid,
            "title": n.get("title", nid),
            "slice": sl,
            "details": n.get("details", ""),
            "code": n.get("code", ""),
            "codeFrom": "" if n.get("code") else (inherited_code[1] if inherited_code else ""),
            "inheritedCode": "" if n.get("code") else (inherited_code[0] if inherited_code else ""),
            "parent": par,
            "children": [k["id"] for k in kids],
        }
        code = (n["code"], nid) if n.get("code") else inherited_code
        walk(kids, nid, sl, code)


walk(m["system"], None, "S1", None)

edges = []
for e in m.get("edges", []):
    for k in ("from", "to"):
        if e[k] not in nodes:
            raise SystemExit(f"edge {e['from']} -> {e['to']}: unknown {e[k]}")
    edges.append({"from": e["from"], "to": e["to"], "type": e.get("type", "flow"),
                  "label": e.get("label", ""), "slice": e.get("slice", "S1")})

rules = [{"id": r["id"], "title": r["title"], "governs": r["governs"], "slice": r.get("slice", "S1")}
         for r in m.get("rules", [])]

journey = []
for j in m.get("journey", []):
    for u in j["uses"]:
        if u not in nodes:
            raise SystemExit(f"journey {j['id']}: unknown {u}")
    journey.append({"id": j["id"], "title": j["title"], "uses": j["uses"], "slice": j.get("slice", ""),
                    "actor": j.get("actor", "user")})

# Which page each actor works on (shown in the lane title). Unknown actors fall back to their title only.
PAGES = {"developer": "developer console (separate page)", "user": "chat page"}
PREFIX = {"developer": "D", "user": "U"}
actors = []
for a in m.get("actors") or [{"id": "user", "title": "User"}]:
    actors.append({"id": a["id"], "title": a.get("title", a["id"]), "details": a.get("details", ""),
                   "page": PAGES.get(a["id"], a.get("title", a["id"])),
                   "prefix": PREFIX.get(a["id"], a["id"][:1].upper())})
for j in journey:
    if j["actor"] not in {a["id"] for a in actors}:
        raise SystemExit(f"journey {j['id']}: unknown actor {j['actor']}")


def label(actor_id, pick):
    """'D1 Feed the knowledge base' style names for the knowledge-base arrows."""
    steps = [j for j in journey if j["actor"] == actor_id]
    pre = PREFIX.get(actor_id, actor_id[:1].upper())
    return " / ".join(f"{pre}{i + 1} {s['title']}" for i, s in enumerate(steps) if pick(s))


feeds = lambda s: any(u in ("ingest", "api.ingest", "ui.ingest") for u in s["uses"])
reads = lambda s: any(u in ("agent.chat", "retrieval", "agent.generate") for u in s["uses"])
kb = {"feed": label("developer", feeds) or "the developer", "use": label("user", reads) or "the user",
      "node": "storage" if "storage" in nodes else ""}

data = {
    "actors": actors,
    "kb": kb,
    "title": m["meta"].get("title", "System"),
    "slices": [{"id": s, "label": lbl} for s, lbl in m["meta"]["slices"].items()],
    "nodes": nodes,
    "edges": edges,
    "rules": rules,
    "journey": journey,
}
payload = json.dumps(data, ensure_ascii=False).replace("</", "<\\/")

HTML = r"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>User Journey</title>
<style>
:root {
  --bg: #f7f8fa; --ink: #1d2330; --muted: #6b7280; --line: #d7dbe3; --card: #ffffff;
  --accent: #3b6fd8; --new: #f5b400; --panel: #ffffff;
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--ink);
  font: 14px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
header { padding: 16px 20px 8px; }
h1 { margin: 0 0 4px; font-size: 20px; }
.sub { color: var(--muted); font-size: 13px; }
.controls { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; padding: 8px 20px 12px; }
.seg, .chips { display: flex; gap: 4px; flex-wrap: wrap; }
.seg button, .chips button { border: 1px solid var(--line); background: #fff; color: var(--ink);
  padding: 4px 10px; border-radius: 999px; cursor: pointer; font: inherit; font-size: 13px; }
.seg button.on, .chips button.on { background: var(--accent); border-color: var(--accent); color: #fff; }
.chips button.later { border-style: dashed; }
.slice-note { color: var(--muted); font-size: 12px; }
.sub2 { font-size: 14px; margin-bottom: 2px; }
.journey { display: flex; flex-direction: column; gap: 0; padding: 8px 20px 40px; }
.lane { background: #fff; border: 1px solid var(--line); border-radius: 14px; padding: 10px 0 4px; }
.lanehead { display: flex; flex-wrap: wrap; align-items: baseline; gap: 10px; padding: 0 14px; }
.lanename { font-weight: 700; font-size: 15px; }
.lanedet { color: var(--muted); font-size: 12px; }
.lanerow { display: flex; align-items: flex-start; overflow-x: auto; padding: 10px 14px 12px; }
.you { flex: 0 0 auto; display: flex; flex-direction: column; align-items: center; margin-top: 4px; }
.you .dot { min-width: 76px; height: 40px; padding: 0 10px; border-radius: 20px; background: var(--ink); color: #fff;
  display: grid; place-items: center; font-weight: 600; font-size: 13px; }
.kb { display: flex; flex-direction: column; align-items: flex-start; padding: 0 0 0 150px; }
.kbarrow { display: flex; align-items: stretch; gap: 10px; min-height: 40px; padding-left: 40px; }
.kbarrow .vline { width: 2px; background: #8a93a6; position: relative; flex: 0 0 2px; }
.kbarrow .vline::after { content: ""; position: absolute; bottom: -1px; left: -5px; border: 6px solid transparent;
  border-top-color: #8a93a6; border-bottom: 0; }
.kblabel { color: var(--muted); font-size: 12px; align-self: center; }
.kbbox { background: #eef3fb; border: 1px solid #b9c8e6; border-radius: 10px; padding: 10px 14px; max-width: 460px; }
.kbbox.click { cursor: pointer; }
.kbbox.click:hover { border-color: var(--accent); }
.kbtitle { font-weight: 700; }
.kbnote { color: var(--muted); font-size: 12px; margin-top: 2px; }
@media (max-width: 700px) { .kb { padding-left: 16px; } }
.arrow { flex: 0 0 34px; height: 2px; background: #8a93a6; margin-top: 30px; position: relative; }
.arrow::after { content: ""; position: absolute; right: -1px; top: -5px; border: 6px solid transparent;
  border-left-color: #8a93a6; border-right: 0; }
.arrow.later { background: repeating-linear-gradient(90deg, #8a93a6 0 5px, transparent 5px 9px); }
.col { flex: 0 0 260px; background: hsl(var(--h) 70% 96%); border: 1px solid hsl(var(--h) 45% 82%);
  border-radius: 12px; padding: 10px; }
.col.later { border-style: dashed; border-width: 2px; }
.col.collapsed { flex-basis: 150px; }
.col.collapsed .colbody { display: none; }
.colhead { display: flex; align-items: center; gap: 8px; }
.num { flex: 0 0 auto; min-width: 26px; height: 24px; padding: 0 5px; border-radius: 12px; background: hsl(var(--h) 55% 45%);
  color: #fff; display: grid; place-items: center; font-size: 12px; font-weight: 600; }
.coltitle { font-weight: 600; flex: 1; }
.colbtn { border: 1px solid hsl(var(--h) 40% 75%); background: #fff; border-radius: 6px; cursor: pointer;
  width: 26px; height: 24px; font-size: 12px; color: var(--ink); }
.colbody { margin-top: 10px; display: flex; flex-direction: column; gap: 8px; }
.empty { color: var(--muted); font-style: italic; font-size: 13px; padding: 6px 2px; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 7px 9px;
  cursor: pointer; }
.card:hover { border-color: var(--accent); }
.card.sel { outline: 2px solid var(--accent); }
.card.slice-Later { border-style: dashed; }
.card.old { color: #9aa1ad; background: #f4f5f7; }
.card.old > .row > .tag { background: #eceef2; color: #9aa1ad; }
.card.newin { box-shadow: 0 0 0 2px var(--new); }
.card .row { display: flex; align-items: flex-start; gap: 6px; }
.card .t { flex: 1; }
.caret { border: 0; background: none; cursor: pointer; color: var(--muted); padding: 0 2px; font-size: 12px; }
.kids { margin-top: 6px; display: flex; flex-direction: column; gap: 5px; }
.card.closed > .kids, .card.closed > .det { display: none; }
.card .card { padding: 5px 8px; font-size: 13px; }
.det { color: var(--muted); font-size: 12px; margin-top: 4px; }
.tag { flex: 0 0 auto; font-size: 11px; padding: 1px 6px; border-radius: 4px; background: #e8edf7;
  color: #3a4a6b; font-weight: 600; }
.tag.Later { background: #fff; border: 1px dashed #9aa3b5; color: var(--muted); }
.band { border-top: 1px dashed hsl(var(--h) 40% 72%); padding-top: 8px; }
.bandhead { display: flex; align-items: center; gap: 6px; width: 100%; border: 0; background: none;
  cursor: pointer; padding: 0 0 6px; font: inherit; font-size: 12px; color: var(--muted);
  text-transform: uppercase; letter-spacing: .04em; }
.band .cards { display: flex; flex-direction: column; gap: 5px; }
.band .card { font-size: 12.5px; padding: 5px 8px; background: #fbfcfd; }
aside { position: fixed; top: 0; right: 0; bottom: 0; width: min(380px, 100vw); background: var(--panel);
  border-left: 1px solid var(--line); box-shadow: -6px 0 20px rgba(0,0,0,.06); padding: 18px 20px;
  overflow-y: auto; transform: translateX(105%); transition: transform .18s ease; }
aside.open { transform: none; }
aside h2 { margin: 0 32px 6px 0; font-size: 17px; }
aside h3 { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); margin: 16px 0 6px; }
aside .close { position: absolute; top: 12px; right: 12px; border: 1px solid var(--line); background: #fff;
  border-radius: 6px; cursor: pointer; width: 28px; height: 28px; }
aside code { background: #f0f2f6; padding: 1px 5px; border-radius: 4px; font-size: 12px; }
aside ul { margin: 0; padding-left: 0; list-style: none; }
aside li { padding: 4px 0; border-bottom: 1px solid #f0f1f4; }
aside a { color: var(--accent); text-decoration: none; }
aside a:hover { text-decoration: underline; }
.elabel { color: var(--muted); font-size: 12px; }
.muted { color: var(--muted); }
@media (max-width: 600px) {
  header, .controls, .journey { padding-left: 16px; padding-right: 16px; }
}
</style>
</head>
<body>
<header>
  <h1 id="title"></h1>
  <div class="sub2">Two separate pages with separate access. For the demo both run at the same time.</div>
  <div class="sub">Each lane shows what that person does, the features they see, and what makes them possible. Click a card for details.</div>
</header>
<div class="controls">
  <div class="seg" id="mode">
    <button data-mode="upto" class="on">Up to this slice</button>
    <button data-mode="new">New in this slice</button>
  </div>
  <div class="chips" id="chips"></div>
  <span class="slice-note" id="sliceNote"></span>
</div>
<main class="journey" id="journey"></main>
<aside id="panel" aria-label="Details"><button class="close" id="closePanel" aria-label="Close">&times;</button><div id="panelBody"></div></aside>
<script id="model" type="application/json">__DATA__</script>
<script>
(function () {
  const D = JSON.parse(document.getElementById("model").textContent);
  const N = D.nodes, ORDER = D.slices.map(s => s.id);
  const idx = s => ORDER.indexOf(s);
  const state = { mode: "upto", slice: ORDER.includes("S6") ? "S6" : ORDER[ORDER.length - 2], selected: null };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const isUI = id => id === "ui" || id.startsWith("ui.");
  const visible = s => idx(s) <= idx(state.slice);
  const nodeVisible = id => visible(N[id].slice);
  const edgeVisible = e => visible(e.slice) && nodeVisible(e.from) && nodeVisible(e.to);

  document.getElementById("title").textContent = D.title + " — journeys";

  // slice chips
  const chips = document.getElementById("chips");
  D.slices.forEach(s => {
    const b = el("button", s.id === "Later" ? "later" : "", s.id);
    b.dataset.slice = s.id; b.title = s.label;
    b.onclick = () => { state.slice = s.id; render(); };
    chips.appendChild(b);
  });
  document.querySelectorAll("#mode button").forEach(b => b.onclick = () => { state.mode = b.dataset.mode; render(); });

  function tag(slice) { return el("span", "tag " + slice, slice); }

  function makeCard(id, opts) {
    const n = N[id];
    if (!nodeVisible(id)) return null;
    const c = el("div", "card slice-" + n.slice);
    c.dataset.id = id;
    if (state.mode === "new") c.classList.add(n.slice === state.slice ? "newin" : "old");
    if (state.selected === id) c.classList.add("sel");
    const row = el("div", "row");
    const kids = n.children.map(k => makeCard(k, { child: true })).filter(Boolean);
    const hasMore = kids.length || n.details;
    const caret = el("button", "caret", "");
    if (hasMore) {
      caret.setAttribute("aria-label", "Expand or collapse");
      caret.onclick = ev => { ev.stopPropagation(); c.classList.toggle("closed"); caret.textContent = c.classList.contains("closed") ? "▸" : "▾"; };
    } else caret.style.visibility = "hidden";
    row.append(caret, el("span", "t", n.title), tag(n.slice));
    c.appendChild(row);
    if (n.details) c.appendChild(el("div", "det", n.details));
    if (kids.length) { const k = el("div", "kids"); kids.forEach(x => k.appendChild(x)); c.appendChild(k); }
    if (opts.closed && hasMore) c.classList.add("closed");
    caret.textContent = c.classList.contains("closed") ? "▸" : "▾";
    c.onclick = ev => { ev.stopPropagation(); openPanel(id); };
    return c;
  }

  const colState = {}; // per journey step: {collapsed, bandOpen}

  function render() {
    document.querySelectorAll("#mode button").forEach(b => b.classList.toggle("on", b.dataset.mode === state.mode));
    document.querySelectorAll("#chips button").forEach(b => b.classList.toggle("on", b.dataset.slice === state.slice));
    const lbl = (D.slices.find(s => s.id === state.slice) || {}).label || "";
    document.getElementById("sliceNote").textContent = (state.mode === "upto" ? "Showing everything up to " : "New in ") + state.slice + ": " + lbl;

    const J = document.getElementById("journey");
    J.innerHTML = "";
    D.actors.forEach((actor, ai) => {
      if (ai > 0) J.appendChild(kbBand());
      const lane = el("section", "lane");
      lane.dataset.actor = actor.id;
      const lh = el("div", "lanehead");
      lh.append(el("span", "lanename", actor.title + " · " + actor.page));
      if (actor.details) lh.append(el("span", "lanedet", actor.details));
      lane.appendChild(lh);
      const row = el("div", "lanerow");
      const mk = el("div", "you"); mk.appendChild(el("div", "dot", actor.title)); row.appendChild(mk);
      D.journey.filter(s => s.actor === actor.id).forEach((step, i) => row.append(...stepCol(step, i, actor, ai)));
      lane.appendChild(row);
      J.appendChild(lane);
    });
    if (state.selected && !nodeVisible(state.selected)) closePanel();
    else if (state.selected) openPanel(state.selected);
  }

  function kbBand() {
    const kb = D.kb;
    const band = el("section", "kb");
    const left = el("div", "kbarrow");
    left.append(el("div", "vline"), el("div", "kblabel", "From " + kb.feed + ": “documents the developer fed”"));
    const box = el("div", "kbbox");
    box.append(el("div", "kbtitle", "Knowledge base (shared)"),
      el("div", "kbnote", "Only the developer console writes here. The user never adds data: the chat page only reads from it."));
    if (kb.node && N[kb.node]) { box.classList.add("click"); box.title = "Show details"; box.onclick = () => openPanel(kb.node); }
    const right = el("div", "kbarrow");
    right.append(el("div", "vline"), el("div", "kblabel", "Into " + kb.use + ": “answers grounded in it”"));
    band.append(left, box, right);
    return band;
  }

  function stepCol(step, i, actor, ai) {
      const later = step.slice === "Later";
      const out = [el("div", "arrow" + (later ? " later" : ""))];
      const cs = colState[step.id] || (colState[step.id] = { collapsed: false, bandOpen: false });
      const col = el("section", "col" + (later ? " later" : "") + (cs.collapsed ? " collapsed" : ""));
      col.style.setProperty("--h", String((ai === 0 ? 150 : 215) + i * 28));
      col.dataset.step = step.id;
      const head = el("div", "colhead");
      const btn = el("button", "colbtn", cs.collapsed ? "+" : "–");
      btn.title = cs.collapsed ? "Expand column" : "Collapse column";
      btn.setAttribute("aria-label", btn.title);
      btn.onclick = () => { cs.collapsed = !cs.collapsed; render(); };
      head.append(el("span", "num", actor.prefix + (i + 1)), el("span", "coltitle", step.title), btn);
      if (step.slice) head.appendChild(tag(step.slice));
      col.appendChild(head);

      const body = el("div", "colbody");
      const ui = step.uses.filter(isUI).map(id => makeCard(id, {})).filter(Boolean);
      const sys = step.uses.filter(id => !isUI(id)).map(id => makeCard(id, { closed: !cs.bandOpen })).filter(Boolean);
      ui.forEach(c => body.appendChild(c));
      if (sys.length) {
        const band = el("div", "band");
        const bh = el("button", "bandhead");
        bh.append(el("span", "", cs.bandOpen ? "▾" : "▸"), el("span", "", "Made possible by (" + sys.length + ")"));
        bh.onclick = () => { cs.bandOpen = !cs.bandOpen; render(); };
        band.appendChild(bh);
        const cards = el("div", "cards"); sys.forEach(c => cards.appendChild(c)); band.appendChild(cards);
        body.appendChild(band);
      }
      if (!ui.length && !sys.length) body.appendChild(el("div", "empty", "nothing yet in this slice"));
      col.appendChild(body);
      out.push(col);
      return out;
  }

  function descendants(id, out) { out.add(id); N[id].children.forEach(k => descendants(k, out)); return out; }

  function connections(id) {
    const start = descendants(id, new Set());
    const seen = new Set(start), hops = [[], []];
    let frontier = [...start];
    for (let h = 0; h < 2; h++) {
      const next = [];
      D.edges.filter(edgeVisible).forEach(e => {
        [[e.from, e.to, "→"], [e.to, e.from, "←"]].forEach(([a, b, dir]) => {
          if (frontier.includes(a) && !seen.has(b)) {
            seen.add(b); next.push(b);
            hops[h].push({ node: b, via: a, dir, label: e.label, type: e.type });
          }
        });
      });
      frontier = next;
    }
    return hops;
  }

  function openPanel(id) {
    const n = N[id];
    state.selected = id;
    document.querySelectorAll(".card.sel").forEach(c => c.classList.remove("sel"));
    document.querySelectorAll('.card[data-id="' + CSS.escape(id) + '"]').forEach(c => c.classList.add("sel"));
    const P = document.getElementById("panelBody");
    P.innerHTML = "";
    P.appendChild(el("h2", "", n.title));
    const meta = el("div", ""); meta.append(tag(n.slice), document.createTextNode(" "), el("code", "", n.id));
    const sl = D.slices.find(s => s.id === n.slice);
    if (sl) meta.appendChild(el("span", "muted", "  " + sl.label));
    P.appendChild(meta);
    P.appendChild(el("h3", "", "Details"));
    P.appendChild(el("div", n.details ? "" : "muted", n.details || "No details yet."));
    P.appendChild(el("h3", "", "Code"));
    const code = el("div", "");
    if (n.code) code.appendChild(el("code", "", n.code));
    else if (n.inheritedCode) { code.appendChild(el("code", "", n.inheritedCode)); code.appendChild(el("span", "muted", " (from " + N[n.codeFrom].title + ")")); }
    else code.appendChild(el("span", "muted", "Not set."));
    P.appendChild(code);
    const rules = D.rules.filter(r => r.governs === id && visible(r.slice));
    if (rules.length) {
      P.appendChild(el("h3", "", "Rules"));
      const ul = el("ul"); rules.forEach(r => { const li = el("li"); li.append(document.createTextNode(r.title + " "), tag(r.slice)); ul.appendChild(li); }); P.appendChild(ul);
    }
    const hops = connections(id);
    P.appendChild(el("h3", "", "Connects to (up to 2 hops)"));
    if (!hops[0].length) P.appendChild(el("div", "muted", "No connections in this slice."));
    hops.forEach((list, h) => {
      if (!list.length) return;
      P.appendChild(el("div", "muted", h === 0 ? "Direct" : "Two steps away"));
      const ul = el("ul");
      list.forEach(c => {
        const li = el("li");
        const a = el("a", "", N[c.node].title); a.href = "system-map.html#" + encodeURIComponent(c.node);
        const pair = c.dir === "→" ? N[c.via].title + " → " + N[c.node].title : N[c.node].title + " → " + N[c.via].title;
        li.append(a, document.createTextNode(" "), tag(N[c.node].slice), el("div", "elabel", c.type + (c.label ? " “" + c.label + "”" : "") + " · " + pair));
        ul.appendChild(li);
      });
      P.appendChild(ul);
    });
    document.getElementById("panel").classList.add("open");
  }
  function closePanel() {
    state.selected = null;
    document.getElementById("panel").classList.remove("open");
    document.querySelectorAll(".card.sel").forEach(c => c.classList.remove("sel"));
  }
  document.getElementById("closePanel").onclick = closePanel;
  document.addEventListener("keydown", e => { if (e.key === "Escape") closePanel(); });
  render();
})();
</script>
</body>
</html>
"""

OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text(HTML.replace("__DATA__", payload), encoding="utf-8")
print(f"wrote {OUT.relative_to(ROOT)}: {len(journey)} steps, {len(nodes)} nodes, {len(edges)} edges")
