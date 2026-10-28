"""Build docs/diagrams/views/system-map.html, an interactive collapsible map of docs/diagrams/model/system.yaml.

Run: uv run -q --with pyyaml python scripts/build_system_map.py
The page is self-contained (data embedded, libraries from jsDelivr) and works when opened from disk.
"""
import json
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "docs/diagrams/model/system.yaml"
OUT = ROOT / "docs/diagrams/views/system-map.html"

m = yaml.safe_load(SRC.read_text(encoding="utf-8"))
order = list(m["meta"]["slices"])
nodes = []


def walk(items, parent, inherited, depth):
    for n in items:
        sl = n.get("slice", inherited)
        kids = n.get("children", [])
        nodes.append({
            "id": n["id"], "title": n["title"], "slice": sl, "parent": parent, "depth": depth,
            "area": n["id"].split(".")[0], "code": n.get("code"), "details": n.get("details"),
            "pkg": bool(kids),
        })
        walk(kids, n["id"], sl, depth + 1)


walk(m["system"], None, "S1", 1)
ids = {n["id"] for n in nodes}

edges = []
for i, e in enumerate(m["edges"]):
    assert e["from"] in ids and e["to"] in ids, f"edge {e} points at an unknown node"
    edges.append({"id": f"e{i}", "from": e["from"], "to": e["to"], "type": e["type"],
                  "label": e.get("label", ""), "slice": e.get("slice", "S1")})

rules = []
for r in m["rules"]:
    assert r["governs"] in ids, f"rule {r['id']} governs an unknown node"
    rules.append({"id": r["id"], "title": r["title"], "governs": r["governs"], "slice": r.get("slice", "S1")})

data = {
    "title": m["meta"]["title"],
    "slices": [{"id": k, "text": v} for k, v in m["meta"]["slices"].items()],
    "nodes": nodes, "edges": edges, "rules": rules,
    "actors": [{"id": a["id"], "title": a["title"], "details": a.get("details")} for a in m.get("actors", [])],
    "journey": [{"id": j["id"], "title": j["title"], "uses": j["uses"], "slice": j.get("slice"), "actor": j.get("actor")}
                for j in m.get("journey", [])],
    "paths": [{"id": p["id"], "title": p["title"], "steps": p["steps"]} for p in m.get("paths", [])],
}
blob = json.dumps(data, ensure_ascii=False).replace("</", "<\\/")

HTML = r"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>System map</title>
<script src="https://cdn.jsdelivr.net/npm/cytoscape@3.30.2/dist/cytoscape.min.js"></script>
<script src="https://cdn.jsdelivr.net/npm/elkjs@0.9.3/lib/elk.bundled.js"></script>
<script src="https://cdn.jsdelivr.net/npm/cytoscape-elk@2.2.0/dist/cytoscape-elk.js"></script>
<script src="https://cdn.jsdelivr.net/npm/cytoscape-expand-collapse@4.1.1/cytoscape-expand-collapse.js"></script>
<style>
  :root { --bg:#f7f8fa; --panel:#fff; --ink:#1f2328; --muted:#6b7280; --line:#d8dce3; --accent:#2563eb; }
  * { box-sizing: border-box; }
  html, body { margin:0; height:100%; background:var(--bg); color:var(--ink);
    font: 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; }
  #app { display:grid; grid-template-rows:auto 1fr; height:100%; }
  header { background:var(--panel); border-bottom:1px solid var(--line); padding:8px 12px; display:flex; flex-wrap:wrap; gap:8px 16px; align-items:center; }
  header h1 { font-size:15px; margin:0 8px 0 0; }
  .group { display:flex; gap:4px; align-items:center; flex-wrap:wrap; }
  .group .lbl { color:var(--muted); font-size:12px; margin-right:2px; }
  button, select { font:inherit; font-size:12px; border:1px solid var(--line); background:#fff; border-radius:6px; padding:3px 8px; cursor:pointer; color:var(--ink); }
  button:hover { border-color:#9aa3af; }
  button.on { background:var(--accent); border-color:var(--accent); color:#fff; }
  #main { --sidew:340px; position:relative; display:grid; grid-template-columns:minmax(0,1fr) var(--sidew); min-height:0; }
  #main.side-wide { --sidew:600px; }
  #main.side-closed { grid-template-columns:minmax(0,1fr) 0; }
  #main.side-closed #side { display:none; }
  #sidetools { display:flex; justify-content:flex-end; gap:6px; margin:-4px -4px 6px 0; position:sticky; top:-12px; background:var(--panel); padding:4px 0; z-index:2; }
  #sidetools button { padding:2px 8px; }
  #side-open { position:absolute; right:0; top:45%; z-index:30; display:none; writing-mode:vertical-rl; padding:10px 4px; border-radius:6px 0 0 6px; border-right:0; }
  #main.side-closed #side-open { display:block; }
  #cy { position:relative; min-height:0; }
  #side { background:var(--panel); border-left:1px solid var(--line); overflow:auto; padding:12px 14px; }
  #side h2 { font-size:15px; margin:0 0 4px; }
  #side h3 { font-size:12px; text-transform:uppercase; letter-spacing:.04em; color:var(--muted); margin:14px 0 4px; }
  #side ul { margin:0; padding-left:16px; }
  #side li { margin:2px 0; }
  #side a { color:var(--accent); cursor:pointer; text-decoration:none; }
  #side a:hover { text-decoration:underline; }
  .tag { display:inline-block; font-size:11px; padding:0 6px; border-radius:8px; background:#eef1f5; color:#374151; margin-right:4px; }
  .muted { color:var(--muted); }
  #step { font-size:12px; color:var(--ink); min-width:220px; }
  #legend { position:absolute; right:10px; bottom:10px; background:rgba(255,255,255,.94); border:1px solid var(--line); border-radius:8px; padding:8px 10px; font-size:11px; z-index:5; max-width:300px; }
  #legend .row { display:flex; align-items:center; gap:6px; margin:2px 0; }
  #legend .sw { width:12px; height:12px; border-radius:3px; border:1.5px solid; display:inline-block; }
  #legend svg { flex:none; }
  #legend .cols { display:grid; grid-template-columns:1fr 1fr; gap:0 10px; }
  #hint { position:absolute; right:10px; top:8px; background:rgba(255,255,255,.92); padding:2px 6px; border-radius:6px; pointer-events:none; font-size:11px; color:var(--muted); z-index:5; }
  @media (max-width: 760px) { #main { grid-template-columns:1fr; grid-template-rows:1fr 40%; } #side { border-left:0; border-top:1px solid var(--line); } }
</style>
</head>
<body>
<div id="app">
  <header>
    <h1 id="title"></h1>
    <div class="group"><span class="lbl">View</span>
      <button data-view="areas">Areas only</button><button data-view="l2">Level 2</button><button data-view="all">Expand all</button><button id="fit">Fit</button>
    </div>
    <div class="group" id="chips"><span class="lbl">Slice</span></div>
    <div class="group"><span class="lbl">Mode</span>
      <button data-mode="only">Only this slice</button><button data-mode="upto">Up to this slice</button><button data-mode="new">New in this slice</button>
      <button id="later">Show Later</button>
    </div>
    <div class="group"><span class="lbl">Follow</span>
      <select id="path"><option value="">(off)</option></select>
      <button id="prev">Prev</button><button id="next">Next</button><button id="play">Play</button>
      <span id="step" class="muted"></span>
    </div>
  </header>
  <div id="main">
    <div id="cy">
      <div id="hint">Double-click a package (or its +/- badge) to collapse or expand. Click a box to see its arrow labels.</div>
      <div id="legend"></div>
    </div>
    <button type="button" id="side-open" title="Open the details panel">Details ‹</button><aside id="side"><div id="sidetools"><button type="button" id="side-wide" title="Make the panel wider or narrower">⇔ Wider</button><button type="button" id="side-close" title="Close the panel" aria-label="Close panel">✕ Close</button></div><div id="sidebody"><p class="muted">Click a node to see its details, rules, edges and journey steps.</p></div></aside>
  </div>
</div>
<script>
const DATA = __DATA__;
const ORDER = DATA.slices.map(s => s.id);
const sIdx = s => ORDER.indexOf(s);
const LATER = ORDER.indexOf('Later');
const AREA = {
  ui:{fill:'#dbeafe',line:'#2563eb'}, api:{fill:'#ede9fe',line:'#7c3aed'}, guards:{fill:'#fee2e2',line:'#dc2626'},
  agent:{fill:'#e4dcf5',line:'#5b21b6'}, retrieval:{fill:'#dcfce7',line:'#16a34a'}, ingest:{fill:'#cdebd6',line:'#166534'},
  storage:{fill:'#e5e7eb',line:'#4b5563'}, models:{fill:'#ffedd5',line:'#ea580c'}, obs:{fill:'#f3f4f6',line:'#6b7280'},
};
const TYPE_COLOR = { flow:'#374151', calls:'#4b5563', reads:'#6b7280', writes:'#6b7280', loop:'#d97706', governs:'#a3a3a3' };

const N = {}; DATA.nodes.forEach(n => N[n.id] = n);
const R = {}; DATA.rules.forEach(r => R[r.id] = r);
const ACT = {}; (DATA.actors || []).forEach(a => ACT[a.id] = a);
const ancestors = id => { const a = []; let p = N[id] && N[id].parent; while (p) { a.push(p); p = N[p].parent; } return a; };
const edgeSlice = e => Math.max(sIdx(e.slice), sIdx(N[e.from].slice), sIdx(N[e.to].slice));
const ruleSlice = r => Math.max(sIdx(r.slice), sIdx(N[r.governs].slice));
const ruleParent = r => N[r.governs].parent;   // sibling of the node it governs, never inside it

const state = { mode:'upto', slice:ORDER.indexOf('S6'), later:false, collapsed:new Set(), path:'', step:-1, timer:null };
let present = new Set();      // node ids currently in the graph after slice filtering
let busy = false;

document.getElementById('title').textContent = DATA.title;

// ---------- slice filtering ----------
function within(idx) {        // does this slice index pass the slice filter (ignoring context)?
  if (idx === LATER) return state.later || state.slice === LATER;
  if (state.mode === 'only') return idx === state.slice;
  return idx <= state.slice;
}
function filtered() {
  const nodeCls = {}, keep = new Set();
  const add = (id, cls) => { if (!(id in nodeCls)) nodeCls[id] = cls; };
  for (const n of DATA.nodes) {
    const i = sIdx(n.slice);
    if (!within(i)) continue;
    add(n.id, state.mode === 'new' ? (i === state.slice ? 'new' : 'old') : '');
  }
  const edges = [];
  for (const e of DATA.edges) {
    const i = edgeSlice(e);
    if (!within(i)) continue;
    if (state.mode === 'only') { [e.from, e.to].forEach(x => add(x, 'ctx')); }
    if (!(e.from in nodeCls) || !(e.to in nodeCls)) continue;
    edges.push({ e, cls: state.mode === 'new' ? (i === state.slice ? 'new' : 'old') : '' });
  }
  const rules = [];
  for (const r of DATA.rules) {
    const i = ruleSlice(r);
    if (!within(i)) continue;
    if (state.mode === 'only') add(r.governs, 'ctx');
    if (!(r.governs in nodeCls)) continue;
    rules.push({ r, cls: state.mode === 'new' ? (i === state.slice ? 'new' : 'old') : '' });
  }
  // keep the packages of every shown node so children never lose their area
  for (const id of Object.keys(nodeCls)) for (const a of ancestors(id)) add(a, 'ctx');
  return { nodeCls, edges, rules };
}

// ---------- element building ----------
function sizeFor(label, rule) {
  const max = rule ? 20 : 22, lines = [];
  let cur = '';
  for (const w of label.split(' ')) { if ((cur + ' ' + w).trim().length > max && cur) { lines.push(cur); cur = w; } else cur = (cur + ' ' + w).trim(); }
  lines.push(cur);
  const longest = Math.max(...lines.map(l => l.length));
  const w = Math.round(longest * 7.4 + 30);
  return { w, h: lines.length * 16 + 18, tw: w - 18 };
}
function elements() {
  const f = filtered(), els = [];
  present = new Set(Object.keys(f.nodeCls));
  for (const n of DATA.nodes) {
    if (!present.has(n.id)) continue;
    const label = `${n.title} · ${n.slice}`;
    const sz = sizeFor(label);
    const cls = [ 'a-' + n.area, f.nodeCls[n.id], n.slice === 'Later' ? 'later' : '', n.area === 'storage' && n.depth > 1 ? 'store' : '', 'd' + n.depth ].filter(Boolean).join(' ');
    els.push({ group:'nodes', data:{ id:n.id, label, parent:n.parent && present.has(n.parent) ? n.parent : undefined, w:sz.w, h:sz.h, tw:sz.tw, kind:'node', clabel:label }, classes:cls });
  }
  for (const { r, cls } of f.rules) {
    const label = '◇ ' + r.title;
    const sz = sizeFor(label, true);
    const p = ruleParent(r);
    els.push({ group:'nodes', data:{ id:r.id, label, parent:p && present.has(p) ? p : undefined, w:sz.w, h:sz.h - 2, tw:sz.tw, kind:'rule' }, classes:['rule', 'a-' + N[r.governs].area, cls].filter(Boolean).join(' ') });
    els.push({ group:'edges', data:{ id:'g_' + r.id, source:r.id, target:r.governs, etype:'governs', label:'governs', kind:'governs' }, classes:['governs', cls].filter(Boolean).join(' ') });
  }
  for (const { e, cls } of f.edges) {
    els.push({ group:'edges', data:{ id:e.id, source:e.from, target:e.to, etype:e.type, label:e.label ? `${e.type}: ${e.label}` : e.type, base:e.label || e.type }, classes:[e.type, cls].filter(Boolean).join(' ') });
  }
  return els;
}

// ---------- cytoscape ----------
const cy = cytoscape({
  container: document.getElementById('cy'),
  minZoom: 0.15, maxZoom: 3,
  style: [
    { selector:'node', style:{ 'shape':'round-rectangle', 'label':'data(label)', 'width':'data(w)', 'height':'data(h)',
      'text-wrap':'wrap', 'text-max-width':'data(tw)', 'text-valign':'center', 'text-halign':'center', 'font-size':11,
      'color':'#1f2328', 'border-width':1.5, 'background-color':'#fff', 'border-color':'#9ca3af' } },
    { selector:':parent', style:{ 'text-valign':'top', 'text-halign':'center', 'text-margin-y':17, 'text-max-width':'400px', 'font-size':12, 'font-weight':'bold',
      'padding':'30px', 'background-opacity':0.35, 'border-width':1.5, 'shape':'round-rectangle' } },
    { selector:':parent.d1', style:{ 'font-size':14, 'border-width':2 } },
    ...Object.entries(AREA).map(([a, c]) => ({ selector:'node.a-' + a, style:{ 'background-color':c.fill, 'border-color':c.line } })),
    { selector:'node.a-obs', style:{ 'border-style':'dashed' } },
    { selector:'node.later', style:{ 'border-style':'dashed' } },
    { selector:'node.store', style:{ 'shape':'barrel' } },
    { selector:'node.rule', style:{ 'shape':'cut-rectangle', 'background-color':'#fffbeb', 'border-color':'#b45309', 'border-width':1,
      'font-size':10, 'color':'#78350f', 'font-style':'italic' } },
    { selector:'node.cy-expand-collapse-collapsed-node', style:{ 'width':'data(w)', 'height':'data(h)', 'font-weight':'bold',
      'border-width':2.5, 'background-opacity':1, 'label':'data(clabel)', 'text-valign':'center' } },
    { selector:'edge', style:{ 'curve-style':'bezier', 'width':1.6, 'line-color':'#6b7280', 'target-arrow-color':'#6b7280',
      'target-arrow-shape':'triangle', 'arrow-scale':0.9, 'label':'', 'font-size':9, 'color':'#111827',
      'text-background-color':'#fff', 'text-background-opacity':0.9, 'text-background-padding':2, 'text-rotation':'none' } },
    { selector:'edge.flow', style:{ 'width':2, 'line-color':TYPE_COLOR.flow, 'target-arrow-color':TYPE_COLOR.flow } },
    { selector:'edge.calls', style:{ 'width':1, 'line-color':TYPE_COLOR.calls, 'target-arrow-color':TYPE_COLOR.calls, 'target-arrow-shape':'vee' } },
    { selector:'edge.reads, edge.writes', style:{ 'line-style':'dashed', 'line-dash-pattern':[6,4], 'line-color':TYPE_COLOR.reads, 'target-arrow-color':TYPE_COLOR.reads } },
    { selector:'edge.loop', style:{ 'line-style':'dashed', 'line-color':TYPE_COLOR.loop, 'target-arrow-color':TYPE_COLOR.loop, 'width':2,
      'curve-style':'unbundled-bezier', 'control-point-distances':[-70], 'control-point-weights':[0.5] } },
    { selector:'edge.governs', style:{ 'line-style':'dotted', 'line-color':'#b45309', 'target-arrow-shape':'none', 'width':1.2, 'opacity':0.8 } },
    { selector:'edge.cy-expand-collapse-collapsed-edge', style:{ 'width':'mapData(count, 1, 8, 2, 5)', 'label':'data(label)' } },
    { selector:'edge.showlabel, edge.hover, edge.cy-expand-collapse-collapsed-edge.zoomlabel', style:{ 'label':'data(label)' } },
    { selector:'.old', style:{ 'opacity':0.3 } },
    { selector:'.ctx', style:{ 'opacity':0.45 } },
    { selector:':parent.ctx, :parent.old', style:{ 'opacity':0.75, 'background-opacity':0.12 } },
    { selector:'node.new', style:{ 'border-width':3, 'border-color':'#2563eb', 'underlay-color':'#93c5fd', 'underlay-opacity':0.5, 'underlay-padding':4 } },
    { selector:'edge.new', style:{ 'line-color':'#2563eb', 'target-arrow-color':'#2563eb', 'width':2.6 } },
    { selector:'node.sel', style:{ 'underlay-color':'#2563eb', 'underlay-opacity':0.25, 'underlay-padding':6 } },
    { selector:'node.step', style:{ 'border-width':4, 'border-color':'#f59e0b', 'underlay-color':'#fbbf24', 'underlay-opacity':0.6, 'underlay-padding':7, 'opacity':1 } },
    { selector:'node.visited', style:{ 'border-color':'#f59e0b', 'border-width':2.5 } },
    { selector:'edge.stepedge', style:{ 'line-color':'#f59e0b', 'target-arrow-color':'#f59e0b', 'width':4, 'label':'data(label)', 'z-index':99, 'opacity':1 } },
  ],
});

window.__cy = cy;   // handy for debugging from the console
const ec = cy.expandCollapse({ layoutBy:null, fisheye:false, animate:false, undoable:false, cueEnabled:true,
  expandCollapseCuePosition:'top-left', expandCollapseCueSize:12, groupEdgesOfSameTypeOnCollapse:true,
  edgeTypeInfo: function () { return this.data('etype') + '>' + this.source().id(); } });

function relabelCollapsed() {
  cy.nodes('.cy-expand-collapse-collapsed-node').forEach(n => {
    const kids = descendantsCount(n.id());
    n.data('clabel', `⊞ ${N[n.id()].title} · ${N[n.id()].slice}\n(${kids} inside)`);
    const sz = sizeFor(N[n.id()].title + ' · ' + N[n.id()].slice + ' xx');
    const cw = Math.max(Math.round(sz.w * 1.2) + 20, 140); n.data('w', cw); n.data('h', sz.h + 22); n.data('tw', cw - 20);   // bold label needs extra room
  });
  cy.edges('.cy-expand-collapse-collapsed-edge').forEach(e => {
    const flat = flatEdges(e);
    const type = flat[0] ? flat[0].data('etype') : '?';
    e.addClass(type); e.data('etype', type); e.data('count', flat.length);
    e.data('label', `${type} ×${flat.length}`);
  });
}
function flatEdges(e) {
  const inner = e.data('collapsedEdges');
  if (!inner || !inner.length) return [e];
  let out = []; inner.forEach(x => out = out.concat(flatEdges(x))); return out;
}
function descendantsCount(id) { return DATA.nodes.filter(n => present.has(n.id) && ancestors(n.id).includes(id)).length; }

function updateLabels() {
  // full edge labels only for the selected node's edges (and on hover); merged ×n labels always show
  cy.edges().removeClass('showlabel');
  cy.nodes('.sel').connectedEdges().addClass('showlabel');
  cy.edges('.cy-expand-collapse-collapsed-edge').addClass('zoomlabel');
}
cy.on('zoom', updateLabels);
cy.on('tap', () => setTimeout(updateLabels, 0));
cy.on('mouseover', 'edge', ev => ev.target.addClass('hover'));
cy.on('mouseout', 'edge', ev => ev.target.removeClass('hover'));
cy.on('mouseover', 'node', ev => ev.target.connectedEdges().addClass('hover'));
cy.on('mouseout', 'node', ev => ev.target.connectedEdges().removeClass('hover'));

function render(opts = {}) {
  busy = true; window.__ready = false;
  cy.elements().remove();
  cy.add(elements());
  // collapse deepest packages first so nesting is kept
  const ids = [...state.collapsed].filter(id => present.has(id)).sort((a, b) => N[b].depth - N[a].depth);
  for (const id of ids) { const n = cy.getElementById(id); if (n.nonempty() && n.isParent()) ec.collapse(n); }
  ec.collapseAllEdges({ groupEdgesOfSameTypeOnCollapse:true, edgeTypeInfo: function () { return this.data('etype') + '>' + this.source().id(); } });
  relabelCollapsed();
  updateLabels();
  const lay = cy.layout({
    name:'elk', fit:true, padding:30, animate:false,
    nodeDimensionsIncludeLabels:true,   // plain layoutDimensions can report 1px for freshly collapsed packages
    nodeLayoutOptions: n => n.isParent() ? { 'elk.padding':'[top=48,left=20,bottom=20,right=20]' } : {},
    elk:{ algorithm:'layered', 'elk.direction':'RIGHT', 'elk.hierarchyHandling':'INCLUDE_CHILDREN',
      'elk.layered.spacing.nodeNodeBetweenLayers':80, 'elk.spacing.nodeNode':28, 'elk.spacing.edgeNode':22, 'elk.spacing.edgeEdge':12,
      'elk.layered.nodePlacement.strategy':'BRANDES_KOEPF', 'elk.layered.considerModelOrder.strategy':'NODES_AND_EDGES' },
  });
  lay.one('layoutstop', () => {
    busy = false; markButtons(); applyFollow(); applySelection();
    if (opts.center) { const n = cy.getElementById(opts.center); if (n.nonempty()) cy.animate({ center:{ eles:n }, zoom:Math.max(cy.zoom(), 0.9) }, { duration:250 }); }
    updateLabels();
    window.__ready = true;
  });
  // run on the next frame: freshly collapsed packages report a 1px size until the renderer has settled them
  requestAnimationFrame(() => setTimeout(() => lay.run(), 0));
}

// the +/- badge (extension cue) changes the graph itself; mirror that into state, then re-layout
cy.on('expandcollapse.aftercollapse', ev => { if (busy) return; state.collapsed.add(ev.target.id()); setTimeout(render, 0); });
cy.on('expandcollapse.afterexpand', ev => { if (busy) return; state.collapsed.delete(ev.target.id()); setTimeout(render, 0); });
cy.on('dbltap', 'node', ev => {
  const id = ev.target.id(); if (!N[id] || !N[id].pkg) return;
  if (state.collapsed.has(id)) state.collapsed.delete(id); else state.collapsed.add(id);
  render();
});

// ---------- toolbar ----------
const pkgs = DATA.nodes.filter(n => n.pkg);
const VIEWS = {
  areas: () => new Set(pkgs.map(n => n.id)),
  l2: () => new Set(pkgs.filter(n => n.depth >= 2).map(n => n.id)),
  all: () => new Set(),
};
let view = 'areas';
document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => { view = b.dataset.view; state.collapsed = VIEWS[view](); render(); });
document.getElementById('fit').onclick = () => cy.fit(undefined, 30);
const chips = document.getElementById('chips');
ORDER.forEach((s, i) => {
  const b = document.createElement('button'); b.textContent = s; b.dataset.slice = i;
  b.title = DATA.slices[i].text;
  b.onclick = () => { state.slice = i; render(); }; chips.appendChild(b);
});
document.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => { state.mode = b.dataset.mode; render(); });
document.getElementById('later').onclick = () => { state.later = !state.later; render(); };
function markButtons() {
  document.querySelectorAll('[data-slice]').forEach(b => b.classList.toggle('on', +b.dataset.slice === state.slice));
  document.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === state.mode));
  document.querySelectorAll('[data-view]').forEach(b => b.classList.toggle('on', b.dataset.view === view));
  document.getElementById('later').classList.toggle('on', state.later);
  document.getElementById('play').textContent = state.timer ? 'Pause' : 'Play';
}

// ---------- follow mode ----------
const pathSel = document.getElementById('path');
DATA.paths.forEach(p => { const o = document.createElement('option'); o.value = p.id; o.textContent = p.title; pathSel.appendChild(o); });
function visibleSteps() {
  const p = DATA.paths.find(p => p.id === state.path); if (!p) return [];
  // a step is shown when its node passes the slice filter (context-only nodes do not count)
  return p.steps.filter(id => within(sIdx(N[id].slice)));
}
function goStep(i) {
  const steps = visibleSteps(); if (!steps.length) { state.step = -1; applyFollow(); return; }
  state.step = Math.max(0, Math.min(i, steps.length - 1));
  const need = [...ancestors(steps[state.step])].filter(a => state.collapsed.has(a));
  if (state.step > 0) ancestors(steps[state.step - 1]).forEach(a => state.collapsed.has(a) && need.push(a));
  if (need.length) { need.forEach(a => state.collapsed.delete(a)); render({ center:steps[state.step] }); }
  else { applyFollow(); const n = cy.getElementById(steps[state.step]); if (n.nonempty()) cy.animate({ center:{ eles:n } }, { duration:250 }); }
}
function findEdge(a, b) {
  const e = DATA.edges.find(e => e.from === a && e.to === b) || DATA.edges.find(e => e.from === b && e.to === a);
  return e ? cy.getElementById(e.id) : cy.collection();
}
function applyFollow() {
  cy.elements().removeClass('step visited stepedge');
  const label = document.getElementById('step');
  const steps = visibleSteps();
  if (!state.path || state.step < 0 || !steps.length) { label.textContent = state.path ? `${steps.length} steps; press Next` : ''; return; }
  steps.slice(0, state.step).forEach(id => cy.getElementById(id).addClass('visited'));
  const id = steps[state.step];
  cy.getElementById(id).addClass('step');
  if (state.step > 0) findEdge(steps[state.step - 1], id).addClass('stepedge');
  label.innerHTML = `<b>Step ${state.step + 1} / ${steps.length}:</b> ${esc(N[id].title)}`;
}
pathSel.onchange = () => { state.path = pathSel.value; state.step = -1; stopPlay(); applyFollow(); if (state.path) goStep(0); };
document.getElementById('next').onclick = () => { if (!state.path) { pathSel.value = DATA.paths[0].id; state.path = pathSel.value; state.step = -1; } goStep(state.step + 1); };
document.getElementById('prev').onclick = () => state.path && goStep(state.step - 1);
function stopPlay() { if (state.timer) clearInterval(state.timer); state.timer = null; markButtons(); }
document.getElementById('play').onclick = () => {
  if (state.timer) return stopPlay();
  if (!state.path) { pathSel.value = DATA.paths[0].id; state.path = pathSel.value; state.step = -1; }
  if (state.step >= visibleSteps().length - 1) state.step = -1;
  state.timer = setInterval(() => { if (busy) return; if (state.step >= visibleSteps().length - 1) return stopPlay(); goStep(state.step + 1); }, 1400);
  markButtons(); goStep(state.step + 1);
};

// ---------- side panel ----------
let selected = null;
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]));
const link = id => `<a data-jump="${esc(id)}">${esc((N[id] || R[id]).title)}</a>`;
function codeOf(id) { if (N[id].code) return [N[id].code, false]; for (const a of ancestors(id)) if (N[a].code) return [N[a].code, true]; return [null, false]; }
function shown(id) { return present.has(id) || (R[id] && present.has(R[id].governs)); }
function showPanel(id) {
  selected = id; applySelection();
  const side = document.getElementById('sidebody');
  if (R[id]) {
    const r = R[id];
    side.innerHTML = `<h2>◇ ${esc(r.title)}</h2><span class="tag">rule</span><span class="tag">${r.slice}</span>
      <h3>Governs</h3><ul><li>${link(r.governs)}</li></ul>`;
  } else {
    const n = N[id], [code, inh] = codeOf(id);
    const fam = new Set([id, ...ancestors(id)]);
    const desc = DATA.nodes.filter(x => ancestors(x.id).includes(id)).map(x => x.id);
    const rules = DATA.rules.filter(r => r.governs === id);
    const out = DATA.edges.filter(e => e.from === id), inc = DATA.edges.filter(e => e.to === id);
    const jr = DATA.journey.filter(j => j.uses.some(u => fam.has(u) || desc.includes(u)));
    const eli = (e, other) => `<li><span class="tag">${e.type}</span>${link(other)}${e.label ? ' <span class="muted">· ' + esc(e.label) + '</span>' : ''} <span class="muted">(${e.slice})</span></li>`;
    const crumbs = ancestors(id).reverse().map(link).join(' › ');
    side.innerHTML = `${crumbs ? '<div class="muted" style="font-size:11px">' + crumbs + '</div>' : ''}
      <h2>${esc(n.title)}</h2><span class="tag">${n.slice}</span><span class="tag">${n.area}</span>${n.pkg ? '<span class="tag">package</span>' : ''}
      ${code ? `<h3>Code</h3><code>${esc(code)}</code>${inh ? ' <span class="muted">(from parent)</span>' : ''}` : ''}
      ${n.details ? `<h3>Details</h3><p style="margin:0">${esc(n.details)}</p>` : ''}
      ${desc.length ? `<h3>Inside</h3><ul>${DATA.nodes.filter(x => x.parent === id).map(x => '<li>' + link(x.id) + ' <span class="muted">(' + x.slice + ')</span></li>').join('')}</ul>` : ''}
      <h3>Rules</h3>${rules.length ? '<ul>' + rules.map(r => `<li>${link(r.id)} <span class="muted">(${r.slice})</span></li>`).join('') + '</ul>' : '<span class="muted">none</span>'}
      <h3>Outgoing</h3>${out.length ? '<ul>' + out.map(e => eli(e, e.to)).join('') + '</ul>' : '<span class="muted">none</span>'}
      <h3>Incoming</h3>${inc.length ? '<ul>' + inc.map(e => eli(e, e.from)).join('') + '</ul>' : '<span class="muted">none</span>'}
      <h3>Used by journey steps</h3>${jr.length ? '<ul>' + jr.map(j => `<li>${j.actor ? esc((ACT[j.actor] || {title:j.actor}).title) + ' · ' : ''}${esc(j.title)}${j.slice ? ' <span class="muted">(' + j.slice + ')</span>' : ''}</li>`).join('') + '</ul>' : '<span class="muted">none</span>'}`;
  }
  side.querySelectorAll('[data-jump]').forEach(a => a.onclick = () => jump(a.dataset.jump));
}
function applySelection() { cy.nodes().removeClass('sel'); if (selected) cy.getElementById(selected).addClass('sel'); }
function jump(id) {
  const target = R[id] ? R[id].governs : id;
  if (!shown(id)) { document.getElementById('sidebody').insertAdjacentHTML('afterbegin', '<p class="muted">That item is outside the current slice filter.</p>'); }
  const need = ancestors(target).filter(a => state.collapsed.has(a));
  showPanel(id);
  if (need.length) { need.forEach(a => state.collapsed.delete(a)); render({ center:id }); }
  else { const n = cy.getElementById(id); if (n.nonempty()) cy.animate({ center:{ eles:n } }, { duration:250 }); }
}
cy.on('tap', 'node', ev => { setSide(sideState === 'closed' ? 'normal' : sideState); showPanel(ev.target.id()); });
// ---------- side panel: normal / wide / closed ----------
let sideState = 'normal';
try { sideState = localStorage.getItem('sm-side') || 'normal'; } catch (e) {}
function setSide(st) {
  sideState = st;
  const m = document.getElementById('main');
  m.classList.toggle('side-wide', st === 'wide'); m.classList.toggle('side-closed', st === 'closed');
  document.getElementById('side-wide').textContent = st === 'wide' ? '⇔ Narrower' : '⇔ Wider';
  try { localStorage.setItem('sm-side', st); } catch (e) {}
  requestAnimationFrame(() => cy.resize());
}
document.getElementById('side-wide').onclick = () => setSide(sideState === 'wide' ? 'normal' : 'wide');
document.getElementById('side-close').onclick = () => setSide('closed');
document.getElementById('side-open').onclick = () => setSide('normal');
addEventListener('keydown', e => { if (e.key === 'Escape' && sideState !== 'closed') setSide('closed'); });
setSide(sideState);

// ---------- legend ----------
const line = (dash, color, arrow, w = 2, curve = false) => `<svg width="34" height="12"><path d="${curve ? 'M2 10 Q17 -4 26 8' : 'M2 6 L26 6'}" stroke="${color}" stroke-width="${w}" fill="none" ${dash ? `stroke-dasharray="${dash}"` : ''}/>${arrow ? `<path d="M26 2 L33 6 L26 10 Z" fill="${color}"/>` : ''}</svg>`;
document.getElementById('legend').innerHTML = `<div class="cols">${Object.entries(AREA).map(([a, c]) =>
  `<div class="row"><span class="sw" style="background:${c.fill};border-color:${c.line};${a === 'obs' ? 'border-style:dashed' : ''}"></span>${a}</div>`).join('')}</div>
  <div class="row">${line('', TYPE_COLOR.flow, true)} flow</div>
  <div class="row">${line('', TYPE_COLOR.calls, true, 1)} calls</div>
  <div class="row">${line('5 3', TYPE_COLOR.reads, true)} reads / writes</div>
  <div class="row">${line('5 3', TYPE_COLOR.loop, true, 2, true)} loop</div>
  <div class="row">${line('1 3', '#b45309', false, 1.5)} governs (◇ rule)</div>
  <div class="row"><span class="sw" style="border-style:dashed;border-color:#6b7280"></span>Later (not scheduled)</div>`;

state.collapsed = VIEWS[view]();
render();
</script>
</body>
</html>
"""

OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text(HTML.replace("__DATA__", blob), encoding="utf-8")
print(f"wrote {OUT.relative_to(ROOT)}: {len(nodes)} nodes, {len(edges)} edges, {len(rules)} rules, {len(data['paths'])} paths")
