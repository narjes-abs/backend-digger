"""Build static draw.io views (and PNG exports) from docs/diagrams/model/system.yaml.

Run: uv run -q --with pyyaml python scripts/build_drawio_views.py
Writes docs/diagrams/views/png/<name>.drawio and <name>.png:
  1-system-areas       L1 areas only, merged edges "<type> xN (example)"
  2-system-level2      areas as containers with their L2 parts, rules as notes
  3-<area>-detail      one per area that is deeper than L2 or has many parts
  4-slices             slices as columns, areas as rows, leaf features in the cells
PNG export needs the draw.io desktop app. Set DRAWIO_BIN to its CLI when it is not on PATH
or in the default macOS location; without it only the .drawio files are written.
Style follows docs/diagrams/model/STYLE.md. Layout is computed (grid columns, lanes in the gaps
between columns, horizontal channels above each band), so boxes never overlap.
"""
import html, math, os, shutil, subprocess, sys
from collections import defaultdict
from pathlib import Path
from xml.sax.saxutils import quoteattr
import yaml

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "docs/diagrams/views/png"

# ---------------------------------------------------------------- model
m = yaml.safe_load((ROOT / "docs/diagrams/model/system.yaml").read_text(encoding="utf-8"))
SLICES = list(m["meta"]["slices"])
NODES, PARENT = {}, {}


def _walk(items, par, inherited, depth):
    for n in items:
        n["slice"] = n.get("slice", inherited)
        n["_depth"] = depth
        NODES[n["id"]], PARENT[n["id"]] = n, par
        _walk(n.get("children", []), n["id"], n["slice"], depth + 1)


_walk(m["system"], None, SLICES[0], 1)
AREAS = [n["id"] for n in m["system"]]
EDGES = [dict(e, slice=e.get("slice", SLICES[0])) for e in m["edges"]]
RULES = [dict(r, slice=r.get("slice", SLICES[0])) for r in m["rules"]]


def area_of(i):
    while PARENT[i]:
        i = PARENT[i]
    return i


def ancestor_at(i, depth):
    while NODES[i]["_depth"] > depth:
        i = PARENT[i]
    return i


def leaves(n):
    kids = n.get("children", [])
    return [n] if not kids else [x for k in kids for x in leaves(k)]


def later(s):
    return s == "Later"


# Reading order of the areas. Areas missing here are appended to the main lane.
FLOW = [a for a in ["ui", "api", "guards", "agent", "retrieval", "storage", "models"] if a in NODES]
FLOW += [a for a in AREAS if a not in FLOW and a not in ("ingest", "obs")]
RANK = {a: i for i, a in enumerate(FLOW)}
if "ingest" in NODES:
    RANK["ingest"] = RANK.get("retrieval", len(FLOW)) + 0.5
if "obs" in NODES:
    RANK["obs"] = len(FLOW) + 1
ROW_ORDER = sorted(AREAS, key=lambda a: RANK.get(a, 99))

# ---------------------------------------------------------------- palette (STYLE.md)
PAL = {
    "blue": ("#dae8fc", "#6c8ebf"), "purple": ("#e1d5e7", "#9673a6"), "green": ("#d5e8d4", "#82b366"),
    "orange": ("#ffe6cc", "#d79b00"), "yellow": ("#fff2cc", "#d6b656"), "red": ("#f8cecc", "#b85450"),
    "grey": ("#f5f5f5", "#666666"),
}
AREA_COLOR = {"ui": "blue", "api": "purple", "guards": "red", "agent": "purple", "retrieval": "green",
              "ingest": "green", "storage": "grey", "models": "orange", "obs": "grey"}
LEGEND = [("blue", "UI / input"), ("purple", "API / agent"), ("green", "Retrieval / ingest"),
          ("orange", "External models"), ("red", "Guards / safety"), ("grey", "Storage / infra"),
          ("yellow", "Rule")]


def colors(area):
    return PAL[AREA_COLOR.get(area, "grey")]


def tint(hexc, k=0.55):
    r, g, b = (int(hexc[i:i + 2], 16) for i in (1, 3, 5))
    return "#%02x%02x%02x" % tuple(round(v + (255 - v) * k) for v in (r, g, b))


def esc(s):
    return html.escape(str(s), quote=False)


def tag(s):
    return f'<font color="{"#999999" if later(s) else "#555555"}" style="font-size:9px">{esc(s)}</font>'


def n_lines(text, width, fs, bold=False):
    cpl = max(4, int(width / (fs * (0.62 if bold else 0.54))))
    lines, cur = 1, 0
    for w in str(text).split():
        if cur and cur + 1 + len(w) > cpl:
            lines, cur = lines + 1, len(w)
        else:
            cur = cur + (1 if cur else 0) + len(w)
    return lines


# ---------------------------------------------------------------- layout items
TITLE, PAD, VGAP, BANDGAP = 26, 10, 10, 36
LANE, LANE_M, MINGAP = 14, 12, 40
CH_LANE, CH_M = 16, 14


class Item:
    def __init__(self, kind, key, html_, style, h=0, items=None, cols=None, endpoint=True):
        self.kind, self.key, self.html, self.style, self.h = kind, key, html_, style, h
        self.items, self.cols, self.endpoint = items or [], cols or [], endpoint
        self.col = self.band = None
        self.rect = None  # x, y, w, h


class Page:
    """Bands of columns; each column holds a stack of items. An 'area' item spans several columns."""

    def __init__(self, name, title, subtitle, W, fs):
        self.name, self.title, self.subtitle, self.W, self.fs = name, title, subtitle, W, fs
        self.bands = []  # list of dict col -> list[Item]
        self.edges = []  # dicts: src, dst, label, color, dashed
        self.reg = {}
        self.extra = []  # free cells (legend etc.)

    # ---- item builders
    def card(self, node_id, key=None, extra=None, neighbour=False):
        n, W, fs = NODES[node_id], self.W, self.fs
        a = area_of(node_id)
        fill, stroke = colors(a)
        title = n["title"]
        lines = [f"<b>{esc(title)}</b>"]
        h = 10 + n_lines(title, W - 12, fs, True) * fs * 1.3
        small = fs - 2
        if neighbour:
            sub = NODES[a]["title"]
            lines.append(f'<font color="#666666" style="font-size:{small}px">{esc(sub)}</font>')
            h += n_lines(sub, W - 12, small) * small * 1.3
            fill, stroke = "#f5f5f5", "#999999"
        if extra:
            lines.append(f'<font color="#555555" style="font-size:{small}px">{esc(extra)}</font>')
            h += n_lines(extra, W - 12, small) * small * 1.3
        lines.append(tag(n["slice"]))
        h += 9 * 1.3 + 4
        style = (f"rounded=1;whiteSpace=wrap;html=1;arcSize=14;fontSize={fs};fillColor={fill};"
                 f"strokeColor={stroke};spacing=4;")
        if later(n["slice"]):
            style += "dashed=1;fontColor=#888888;"
        it = Item("card", key or node_id, "<br/>".join(lines), style, h=max(h, 34))
        return it

    def note(self, rule):
        text = f"◇ {rule['title']}"
        fs = 9
        h = 8 + n_lines(text + " S1", self.W - 10, fs) * fs * 1.35
        style = ("shape=note;size=8;whiteSpace=wrap;html=1;fillColor=#fff2cc;strokeColor=#d6b656;"
                 f"fontSize={fs};align=left;spacingLeft=4;spacingRight=8;")
        if later(rule["slice"]):
            style += "dashed=1;fontColor=#888888;"
        return Item("note", "rule:" + rule["id"], f"{esc(text)} {tag(rule['slice'])}", style, h=max(h, 22),
                    endpoint=False)

    def text(self, txt):
        fs = 9
        h = 6 + n_lines(txt, self.W - 4, fs) * fs * 1.35
        style = (f"text;html=1;whiteSpace=wrap;fontSize={fs};fontStyle=2;fontColor=#555555;align=left;"
                 "verticalAlign=top;spacing=2;")
        self._n_text = getattr(self, "_n_text", 0) + 1
        return Item("note", f"text{self._n_text}", esc(txt), style, h=h, endpoint=False)

    def box(self, node_id, items, kind="box"):
        n = NODES[node_id]
        fill, stroke = colors(area_of(node_id))
        fs = 13 if kind == "area" else 11
        style = (f"swimlane;startSize={TITLE};rounded=1;arcSize=6;html=1;fontStyle=1;fontSize={fs};"
                 f"fillColor={fill};strokeColor={stroke};swimlaneFillColor={tint(fill)};whiteSpace=wrap;")
        if later(n["slice"]):
            style += "dashed=1;fontColor=#888888;"
        val = f"{esc(n['title'])} {tag(n['slice'])}"
        if kind == "area":
            return Item("area", node_id, val, style, cols=items)
        return Item("box", node_id, val, style, items=items)

    # ---- passes
    def _assign(self, it, band, col):
        it.band, it.col = band, col
        if it.endpoint:
            self.reg[it.key] = it
        for c in it.items:
            self._assign(c, band, col)
        for i, stack in enumerate(it.cols):
            for c in stack:
                self._assign(c, band, col + i)

    def _height(self, it):
        if it.kind in ("card", "note"):
            return it.h
        if it.kind == "box":
            return TITLE + PAD + self._stack_h(it.items) + PAD
        return TITLE + PAD + max((self._stack_h(s) for s in it.cols), default=0) + PAD

    def _stack_h(self, items):
        return sum(self._height(c) for c in items) + VGAP * max(0, len(items) - 1)

    def _place(self, it, y, colX):
        W = self.W
        if it.kind in ("card", "note"):
            it.rect = [colX[it.col], y, W, it.h]
            return
        kids = []
        if it.kind == "box":
            cy = y + TITLE + PAD
            for c in it.items:
                self._place(c, cy, colX)
                cy += self._height(c) + VGAP
                kids.append(c)
        else:
            for stack in it.cols:
                cy = y + TITLE + PAD
                for c in stack:
                    self._place(c, cy, colX)
                    cy += self._height(c) + VGAP
                    kids.append(c)
        h = self._height(it)
        if kids:
            x0 = min(k.rect[0] for k in kids) - PAD
            x1 = max(k.rect[0] + k.rect[2] for k in kids) + PAD
        else:
            x0, x1 = colX[it.col] - PAD, colX[it.col] + W + PAD
        it.rect = [x0, y, x1 - x0, h]
        it.col_hi = it.col + max(0, len(it.cols) - 1) if it.kind == "area" else it.col

    def _all(self):
        out = []

        def rec(it):
            out.append(it)
            for c in it.items:
                rec(c)
            for s in it.cols:
                for c in s:
                    rec(c)
        for band in self.bands:
            for stack in band.values():
                for it in stack:
                    rec(it)
        return out

    def layout(self):
        ncols = 1 + max(c + max(0, len(it.cols) - 1) for b in self.bands for c, st in b.items() for it in st)
        self.ncols = ncols
        for bi, band in enumerate(self.bands):
            for c, stack in band.items():
                for it in stack:
                    self._assign(it, bi, c)
        # ---- plan routes
        ports = defaultdict(list)
        chan = defaultdict(list)
        for e in self.edges:
            s, d = self.reg[e["src"]], self.reg[e["dst"]]
            cs, cd = s.col, d.col
            if cs == cd:
                e.update(kind="same", ss="L", ds="L", g=cs - 1)
            elif abs(cs - cd) == 1:
                e.update(kind="adj", ss="R" if cs < cd else "L", ds="L" if cs < cd else "R", g=min(cs, cd))
            else:
                if cs < cd:
                    e.update(kind="long", ss="R", ds="L", ga=cs, gb=cd - 1)
                else:
                    e.update(kind="long", ss="L", ds="R", ga=cs - 1, gb=cd)
                e["ch"] = max(s.band, d.band)
                chan[e["ch"]].append(e)
            ports[(e["src"], e["ss"])].append((e, "s"))
            ports[(e["dst"], e["ds"])].append((e, "d"))
        for (k, side), lst in ports.items():
            it = self.reg[k]
            if it.kind == "card":
                it.h = max(it.h, 15 * (len(lst) + 1))
        # channel lanes (intervals in gap index space)
        self.ch_h = {}
        for ch, lst in chan.items():
            ends = []
            for e in sorted(lst, key=lambda e: min(e["ga"], e["gb"])):
                lo, hi = sorted((e["ga"], e["gb"]))
                for i, end in enumerate(ends):
                    if end < lo:
                        ends[i] = hi
                        e["chl"] = i
                        break
                else:
                    ends.append(hi)
                    e["chl"] = len(ends) - 1
            self.ch_h[ch] = 2 * CH_M + (len(ends) - 1) * CH_LANE
        # ---- vertical layout
        y = 84
        self.band_top = []
        prov = [i * 1000 + 500 for i in range(ncols)]
        for bi, band in enumerate(self.bands):
            y += self.ch_h.get(bi, 0)
            self.band_top.append(y)
            bottom = y
            for c, stack in band.items():
                cy = y
                for it in stack:
                    self._place(it, cy, prov)
                    cy += self._height(it) + BANDGAP
                bottom = max(bottom, cy - BANDGAP)
            y = bottom + BANDGAP
        for e in self.edges:
            if e["kind"] == "long":
                e["chy"] = self.band_top[e["ch"]] - self.ch_h[e["ch"]] + CH_M + e["chl"] * CH_LANE
        # extents of containers beyond the card columns
        ext_l, ext_r = defaultdict(float), defaultdict(float)
        for it in self._all():
            lo = it.col
            hi = getattr(it, "col_hi", it.col)
            ext_l[lo] = max(ext_l[lo], prov[lo] - it.rect[0])
            ext_r[hi] = max(ext_r[hi], it.rect[0] + it.rect[2] - prov[hi] - self.W)
        # ports y
        for (k, side), lst in ports.items():
            r = self.reg[k].rect
            top = r[1] + (TITLE if self.reg[k].kind == "box" else 0)
            hh = r[3] - (TITLE if self.reg[k].kind == "box" else 0)

            def other_y(pair):
                e, role = pair
                if e["kind"] == "long":
                    return e["chy"]
                o = self.reg[e["dst"] if role == "s" else e["src"]].rect
                return o[1] + o[3] / 2
            for i, (e, role) in enumerate(sorted(lst, key=other_y)):
                py = top + hh * (i + 1) / (len(lst) + 1)
                e["sy" if role == "s" else "dy"] = py
        # gap lanes (interval colouring in y)
        segs = defaultdict(list)
        for e in self.edges:
            if e["kind"] == "long":
                segs[e["ga"]].append((e, "la", e["sy"], e["chy"]))
                segs[e["gb"]].append((e, "lb", e["chy"], e["dy"]))
            else:
                segs[e["g"]].append((e, "lane", e["sy"], e["dy"]))
        nl = {}
        for g, lst in segs.items():
            ends = []
            for e, key, a, b in sorted(lst, key=lambda t: min(t[2], t[3])):
                lo, hi = sorted((a, b))
                for i, end in enumerate(ends):
                    if end + 10 < lo:
                        ends[i] = hi
                        e[key] = i
                        break
                else:
                    ends.append(hi)
                    e[key] = len(ends) - 1
            nl[g] = len(ends)
        lab_w, lab_n = defaultdict(float), defaultdict(int)
        for e in self.edges:
            if e["kind"] != "long" and e.get("label"):
                lab_w[e["g"]] = max(lab_w[e["g"]], label_size(e["label"])[0] + 16)
                lab_n[e["g"]] += 1
        for g in lab_n:
            lab_w[g] += 24 * (lab_n[g] - 1)
        gapw, sp = {}, {}
        for g in range(-1, ncols):
            lanes = nl.get(g, 0)
            sp[g] = LANE
            need = ext_r[g] + ext_l[g + 1] + 2 * LANE_M + max(0, lanes - 1) * sp[g]
            gapw[g] = max(need, (ext_r[g] + ext_l[g + 1] + max(MINGAP, lab_w[g])) if 0 <= g < ncols - 1 else need,
                          20)
        colX = [20 + gapw[-1]]
        for c in range(1, ncols):
            colX.append(colX[-1] + self.W + gapw[c - 1])
        for bi, band in enumerate(self.bands):
            for c, stack in band.items():
                for it in stack:
                    self._place(it, it.rect[1], colX)

        def lane_x(g, i):
            free_l = (colX[g] + self.W + ext_r[g]) if g >= 0 else colX[0] - ext_l[0] - gapw[-1]
            free_r = colX[g + 1] - ext_l[g + 1] if g + 1 < ncols else colX[-1] + self.W + ext_r[ncols - 1] + gapw[g]
            n = nl.get(g, 1)
            start = (free_l + free_r) / 2 - (n - 1) * sp[g] / 2
            return start + i * sp[g]
        for e in self.edges:
            s, d = self.reg[e["src"]].rect, self.reg[e["dst"]].rect
            sx = s[0] + (s[2] if e["ss"] == "R" else 0)
            dx = d[0] + (d[2] if e["ds"] == "R" else 0)
            if e["kind"] == "long":
                xa, xb = lane_x(e["ga"], e["la"]), lane_x(e["gb"], e["lb"])
                pts = [(xa, e["sy"]), (xa, e["chy"]), (xb, e["chy"]), (xb, e["dy"])]
            else:
                xl = lane_x(e["g"], e["lane"])
                pts = [(xl, e["sy"]), (xl, e["dy"])]
            e["pts"] = pts
            e["path"] = [(sx, e["sy"])] + pts + [(dx, e["dy"])]
        self.width = colX[-1] + self.W + gapw[ncols - 1] + 20
        self.height = max(it.rect[1] + it.rect[3] for it in self._all()) + 20

    # ---- labels
    def place_labels(self):
        obstacles = []
        for it in self._all():
            x, y, w, h = it.rect
            if it.kind in ("card", "note"):
                obstacles.append((x - 2, y - 2, x + w + 2, y + h + 2))
            else:
                obstacles.append((x, y, x + w, y + TITLE))

        def free(r):
            return all(r[2] <= o[0] or r[0] >= o[2] or r[3] <= o[1] or r[1] >= o[3] for o in obstacles)
        for e in self.edges:
            if not e.get("label"):
                continue
            lw, lh = label_size(e["label"])
            path = e["path"]
            segs = sorted(zip(path, path[1:]), key=lambda s: -(abs(s[0][0] - s[1][0]) + abs(s[0][1] - s[1][1])))
            chosen = None
            for (a, b) in segs:
                for f in (0.5, 0.35, 0.65, 0.2, 0.8, 0.1, 0.9):
                    px, py = a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f
                    r = (px - lw / 2, py - lh / 2, px + lw / 2, py + lh / 2)
                    if free(r):
                        chosen = (px, py, r)
                        break
                if chosen:
                    break
            for (a, b) in ([] if chosen else segs):  # try just beside each segment
                if chosen:
                    break
                for f in (0.5, 0.3, 0.7):
                    for dxy in ((0, -14), (0, 14), (0, -28), (0, 28), (0, -42), (0, 42),
                                (lw / 2 + 4, 0), (-lw / 2 - 4, 0)):
                        px = a[0] + (b[0] - a[0]) * f + dxy[0]
                        py = a[1] + (b[1] - a[1]) * f + dxy[1]
                        r = (px - lw / 2, py - lh / 2, px + lw / 2, py + lh / 2)
                        if free(r):
                            chosen = (px, py, r)
                            break
                    if chosen:
                        break
            if not chosen:
                (a, b) = segs[0]
                px, py = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
                chosen = (px, py, (px - lw / 2, py - lh / 2, px + lw / 2, py + lh / 2))
                e["label_clash"] = True
            obstacles.append(chosen[2])
            mx, my = halfway(path)
            e["offset"] = (chosen[0] - mx, chosen[1] - my)

    # ---- legend
    def add_legend(self, x=None, y=None):
        lw, row = 118, 18
        n = len(LEGEND)
        W = n * lw + 20
        slice_txt = " · ".join(f"<b>{esc(k)}</b> {esc(v)}" for k, v in m["meta"]["slices"].items() if k != "Later")
        slice_txt += " · <b>Later</b> (dashed) not scheduled yet"
        th = n_lines(html.unescape(slice_txt.replace("<b>", "").replace("</b>", "")), W - 20, 9) * 13
        H = TITLE + 8 + row + 8 + th + 10
        x = self.width - 20 - W if x is None else x
        y = self.height + 10 if y is None else y
        x = max(20, x)
        cells = [("legend", None, "Legend", "swimlane;startSize=26;rounded=1;arcSize=6;html=1;fontStyle=1;"
                  "fontSize=11;fillColor=#ffffff;strokeColor=#999999;", (x, y, W, H))]
        for i, (c, txt) in enumerate(LEGEND):
            f, s = PAL[c]
            cells.append((f"lg{i}", "legend", "", f"rounded=1;html=1;fillColor={f};strokeColor={s};",
                          (10 + i * lw, TITLE + 8, 16, 14)))
            cells.append((f"lgt{i}", "legend", esc(txt), "text;html=1;fontSize=10;align=left;verticalAlign=middle;",
                          (30 + i * lw, TITLE + 6, lw - 22, 18)))
        cells.append(("lgs", "legend", slice_txt, "text;html=1;fontSize=9;align=left;verticalAlign=top;"
                      "whiteSpace=wrap;fontColor=#444444;", (10, TITLE + 8 + row + 4, W - 20, th + 4)))
        self.extra += cells
        self.width = max(self.width, x + W + 20)
        self.height = max(self.height, y + H + 20)

    # ---- xml
    def xml(self):
        out = []
        out.append(cell("title", "1", esc(self.title), "text;html=1;fontSize=22;fontStyle=1;align=left;"
                        "verticalAlign=top;", (20, 14, 1000, 32)))
        out.append(cell("subtitle", "1", esc(self.subtitle), "text;html=1;fontSize=12;fontColor=#666666;"
                        "align=left;verticalAlign=top;", (20, 46, 1200, 22)))

        def rec(it, parent, pr):
            x, y, w, h = it.rect
            out.append(cell(it.key, parent, it.html, it.style, (x - pr[0], y - pr[1], w, h)))
            for c in it.items:
                rec(c, it.key, it.rect)
            for s in it.cols:
                for c in s:
                    rec(c, it.key, it.rect)
        for band in self.bands:
            for stack in band.values():
                for it in stack:
                    rec(it, "1", (0, 0))
        for cid, par, val, style, geo in self.extra:
            out.append(cell(cid, par or "1", val, style, geo))
        for i, e in enumerate(self.edges):
            out.append(edge_xml(f"e{i}", e, self.reg))
        return wrap(out, self.width, self.height)


def label_size(text):
    parts = text.split("\n")
    return max(len(t) for t in parts) * 5.3 + 8, 12 * len(parts) + 2


def halfway(path):
    segs = list(zip(path, path[1:]))
    total = sum(abs(a[0] - b[0]) + abs(a[1] - b[1]) for a, b in segs)
    left = total / 2
    for a, b in segs:
        L = abs(a[0] - b[0]) + abs(a[1] - b[1])
        if L >= left and L > 0:
            f = left / L
            return a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f
        left -= L
    return path[-1]


def cell(cid, parent, value, style, geo):
    x, y, w, h = geo
    return (f'<mxCell id={quoteattr(cid)} value={quoteattr(value)} style={quoteattr(style)} vertex="1" '
            f'parent={quoteattr(parent)}><mxGeometry x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" '
            f'as="geometry"/></mxCell>')


def edge_xml(eid, e, reg):
    s, d = reg[e["src"]].rect, reg[e["dst"]].rect
    style = (f"edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;endArrow=block;endFill=1;strokeWidth=1.5;"
             f"strokeColor={e['color']};fontSize=9;fontColor=#333333;labelBackgroundColor=#ffffff;"
             f"exitX={1 if e['ss'] == 'R' else 0};exitY={(e['sy'] - s[1]) / s[3]:.4f};exitPerimeter=0;"
             f"entryX={1 if e['ds'] == 'R' else 0};entryY={(e['dy'] - d[1]) / d[3]:.4f};entryPerimeter=0;")
    if e.get("dashed"):
        style += "dashed=1;"
    pts = "".join(f'<mxPoint x="{x:.1f}" y="{y:.1f}"/>' for x, y in e["pts"])
    off = e.get("offset", (0, 0))
    return (f'<mxCell id="{eid}" value={quoteattr(esc(e.get("label", "")).replace(chr(10), "<br/>"))} style={quoteattr(style)} edge="1" '
            f'parent="1" source={quoteattr(e["src"])} target={quoteattr(e["dst"])}>'
            f'<mxGeometry relative="1" as="geometry"><mxPoint x="{off[0]:.1f}" y="{off[1]:.1f}" as="offset"/>'
            f'<Array as="points">{pts}</Array></mxGeometry></mxCell>')


def wrap(cells, w, h):
    body = "\n".join(cells)
    return (f'<mxfile host="build_drawio_views.py"><diagram name="Page-1" id="p1">'
            f'<mxGraphModel dx="{int(w)}" dy="{int(h)}" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" '
            f'arrows="1" fold="1" page="1" pageScale="1" pageWidth="{int(w)}" pageHeight="{int(h)}" math="0" '
            f'shadow="0"><root><mxCell id="0"/><mxCell id="1" parent="0"/>\n{body}\n</root></mxGraphModel>'
            f'</diagram></mxfile>\n')


def edge_dict(src, dst, label, typ, sl, color_area):
    return {"src": src, "dst": dst, "label": label, "color": colors(color_area)[1],
            "dashed": typ == "loop" or later(sl)}


def merge_edges(pairs):
    """pairs: (src, dst, type, label, slice) -> one edge per (src, dst, type) with joined labels."""
    out = {}
    for s, d, t, lab, sl in pairs:
        k = (s, d, t)
        if k not in out:
            out[k] = {"labels": [], "slices": [], "n": 0}
        out[k]["n"] += 1
        out[k]["slices"].append(sl)
        if lab and lab not in out[k]["labels"]:
            out[k]["labels"].append(lab)
    return out


def join_labels(labels):
    if len(labels) <= 2:
        return " / ".join(labels)
    return " / ".join(labels[:2]) + f" +{len(labels) - 2}"


def earliest(slices):
    return min(slices, key=SLICES.index)


# ---------------------------------------------------------------- page 1
def page_areas():
    p = Page("1-system-areas", f"{m['meta']['title']}: system areas",
             "Level 1 only. Arrows merge every edge between two areas: type ×count (one example).", 160, 12)
    main = {i: [p.card(a, extra=NODES[a].get("code"))] for i, a in enumerate(FLOW)}
    p.bands.append(main)
    if "ingest" in NODES:
        col = FLOW.index("retrieval") if "retrieval" in FLOW else 0
        p.bands.append({col: [p.card("ingest", extra=NODES["ingest"].get("code"))]})
    if "obs" in NODES:
        col = FLOW.index("agent") if "agent" in FLOW else 0
        p.bands.append({col: [p.card("obs", extra=NODES["obs"].get("code"))]})
    pairs = [(area_of(e["from"]), area_of(e["to"]), e["type"], e.get("label"), e["slice"]) for e in EDGES
             if area_of(e["from"]) != area_of(e["to"])]
    for (s, d, t), v in merge_edges(pairs).items():
        ex = f"\n{v['labels'][0]}" if v["labels"] else ""
        p.edges.append(edge_dict(s, d, f"{t} ×{v['n']}{ex}", t, earliest(v["slices"]), s))
    return p


# ---------------------------------------------------------------- page 2
def rules_for(node_id):
    return [r for r in RULES if r["governs"] == node_id]


def page_level2():
    p = Page("2-system-level2", f"{m['meta']['title']}: areas and their parts",
             "Level 2. Edges from deeper nodes are drawn from their level-2 part. Yellow notes are rules.", 170, 11)

    def area_box(a):
        items = []
        for c in NODES[a].get("children", []):
            items.append(p.card(c["id"]))
            items += [p.note(r) for r in RULES if ancestor_at(r["governs"], 2) == c["id"]
                      and NODES[r["governs"]]["_depth"] >= 2]
        items += [p.note(r) for r in rules_for(a)]
        return p.box(a, items)
    # columns: pair small areas into one column
    cols, i, flow = [], 0, list(FLOW)
    while i < len(flow):
        a = flow[i]
        nparts = len(NODES[a].get("children", []))
        if i + 1 < len(flow) and nparts <= 3 and len(NODES[flow[i + 1]].get("children", [])) <= 3:
            cols.append([flow[i], flow[i + 1]])
            i += 2
        else:
            cols.append([a])
            i += 1
    band = {ci: [area_box(a) for a in col] for ci, col in enumerate(cols)}
    p.bands.append(band)
    colof = {a: ci for ci, col in enumerate(cols) for a in col}
    b2 = {}
    if "ingest" in NODES:
        b2.setdefault(colof.get("retrieval", 0), []).append(area_box("ingest"))
    if "obs" in NODES:
        b2.setdefault(colof.get("storage", len(cols) - 1), []).append(area_box("obs"))
    if b2:
        p.bands.append(b2)
    pairs = []
    for e in EDGES:
        s, d = ancestor_at(e["from"], 2), ancestor_at(e["to"], 2)
        if s != d:
            pairs.append((s, d, e["type"], e.get("label"), e["slice"]))
    for (s, d, t), v in merge_edges(pairs).items():
        p.edges.append(edge_dict(s, d, join_labels(v["labels"]), t, earliest(v["slices"]), area_of(s)))
    return p


# ---------------------------------------------------------------- page 3
def detail_areas():
    out = []
    for a in AREAS:
        kids = NODES[a].get("children", [])
        if any(k.get("children") for k in kids) or len(kids) >= 6:
            out.append(a)
    return out


def page_detail(a):
    n = NODES[a]
    p = Page(f"3-{a}-detail", f"{n['title']}: detail",
             "All levels of this area. Grey boxes are neighbours in other areas. Yellow notes are rules.", 160, 11)

    def item_for(node):
        if node.get("children"):
            items = [p.text(node["details"])] if node.get("details") else []
            for c in node["children"]:
                items.append(item_for(c))
                if not c.get("children"):
                    items += [p.note(r) for r in rules_for(c["id"])]
            items += [p.note(r) for r in rules_for(node["id"])]
            return p.box(node["id"], items)
        return p.card(node["id"], extra=node.get("details"))

    cols, run = [], []

    def flush():
        if run:
            groups = math.ceil(len(run) / 4)
            size = math.ceil(len(run) / groups)
            for i in range(0, len(run), size):
                col = []
                for c in run[i:i + size]:
                    col.append(item_for(c))
                    col += [p.note(r) for r in rules_for(c["id"])]
                cols.append(col)
            run.clear()
    for c in n.get("children", []):
        if c.get("children"):
            flush()
            cols.append([item_for(c)])
        else:
            run.append(c)
    flush()
    cols[0] += [p.note(r) for r in rules_for(a)]
    if n.get("details"):
        cols[0].insert(0, p.text(n["details"]))
    inside = {x["id"] for x in [n] + [y for k in n.get("children", []) for y in _desc(k)]}
    rel = [e for e in EDGES if (e["from"] in inside) != (e["to"] in inside) or
           (e["from"] in inside and e["to"] in inside)]
    neigh = []
    for e in rel:
        for k in ("from", "to"):
            if e[k] not in inside and e[k] not in neigh:
                neigh.append(e[k])
    my = RANK.get(a, 0)
    order = lambda i: (RANK.get(area_of(i), 99), list(NODES).index(i))
    left = sorted([x for x in neigh if RANK.get(area_of(x), 99) < my], key=order)
    right = sorted([x for x in neigh if RANK.get(area_of(x), 99) >= my], key=order)
    band, c0 = {}, 0
    if left:
        band[0] = [p.card(x, neighbour=True) for x in left]
        c0 = 1
    band[c0] = [p.box(a, cols, kind="area")]
    if right:
        band[c0 + len(cols)] = [p.card(x, neighbour=True) for x in right]
    p.bands.append(band)
    pairs = [(e["from"], e["to"], e["type"], e.get("label"), e["slice"]) for e in rel if e["from"] != e["to"]]
    for (s, d, t), v in merge_edges(pairs).items():
        p.edges.append(edge_dict(s, d, join_labels(v["labels"]), t, earliest(v["slices"]), area_of(s)))
    return p


def _desc(n):
    return [n] + [y for c in n.get("children", []) for y in _desc(c)]


# ---------------------------------------------------------------- page 4
def page_slices():
    name = "4-slices"
    LW, CW, fs = 150, 168, 10
    cells = []
    x0, y0 = 20, 84
    hh = 46
    cells.append(cell("h0", "1", "<b>Area</b> \\ <b>slice</b>", "rounded=0;html=1;fillColor=#eeeeee;"
                      "strokeColor=#bbbbbb;fontSize=11;", (x0, y0, LW, hh)))
    for j, s in enumerate(SLICES):
        st = "rounded=0;whiteSpace=wrap;html=1;fillColor=#eeeeee;strokeColor=#bbbbbb;fontSize=11;"
        if later(s):
            st += "dashed=1;fontColor=#888888;"
        cells.append(cell(f"h{j + 1}", "1", f"<b>{esc(s)}</b><br/><font style=\"font-size:9px\" color=\"#555555\">"
                          f"{esc(m['meta']['slices'][s])}</font>", st, (x0 + LW + j * CW, y0, CW, hh)))
    y = y0 + hh
    for a in ROW_ORDER:
        n = NODES[a]
        fill, stroke = colors(a)
        per = defaultdict(list)
        for lf in leaves(n):
            if lf is not n:
                per[lf["slice"]].append(lf["title"])
        lines = max([sum(n_lines("• " + t, CW - 14, fs) for t in per[s]) for s in SLICES] + [1])
        h = max(40, lines * fs * 1.25 + 14)
        st = (f"rounded=0;whiteSpace=wrap;html=1;fillColor={fill};strokeColor={stroke};fontSize=11;"
              "fontStyle=1;align=left;spacingLeft=8;")
        cells.append(cell(f"r_{a}", "1", f"{esc(n['title'])}", st, (x0, y, LW, h)))
        for j, s in enumerate(SLICES):
            items = per[s]
            st = (f"rounded=0;whiteSpace=wrap;html=1;align=left;verticalAlign=top;spacingLeft=6;spacingTop=4;"
                  f"spacingRight=4;fontSize={fs};strokeColor=#cccccc;"
                  f"fillColor={tint(fill, 0.45) if items else '#fbfbfb'};")
            if later(s):
                st += "dashed=1;fontColor=#777777;"
            val = "<br/>".join("• " + esc(t) for t in items)
            cells.append(cell(f"c_{a}_{s}", "1", val, st, (x0 + LW + j * CW, y, CW, h)))
        y += h
    W = x0 + LW + len(SLICES) * CW + 20
    head = [cell("title", "1", esc(f"{m['meta']['title']}: vertical slices"), "text;html=1;fontSize=22;"
                 "fontStyle=1;align=left;verticalAlign=top;", (20, 14, 1000, 32)),
            cell("subtitle", "1", "Each column is one slice; each cell lists the leaf features of that area "
                 "delivered in it. Read a column top to bottom to see how a slice cuts through the layers.",
                 "text;html=1;fontSize=12;fontColor=#666666;align=left;verticalAlign=top;whiteSpace=wrap;",
                 (20, 46, W - 40, 34))]
    return name, wrap(head + cells, W, y + 20)


# ---------------------------------------------------------------- main
def drawio_bin():
    for c in (os.environ.get("DRAWIO_BIN"), shutil.which("drawio"), shutil.which("draw.io"),
              "/Applications/draw.io.app/Contents/MacOS/draw.io"):
        if c and Path(c).exists():
            return c
    return None


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    pages = [page_areas(), page_level2()] + [page_detail(a) for a in detail_areas()]
    written = []
    for p in pages:
        p.layout()
        p.place_labels()
        p.add_legend()
        clashes = [e["label"] for e in p.edges if e.get("label_clash")]
        if clashes:
            print(f"{p.name}: labels without a free spot: {clashes}")
        (OUT / f"{p.name}.drawio").write_text(p.xml(), encoding="utf-8")
        written.append(p.name)
    name, xml = page_slices()
    (OUT / f"{name}.drawio").write_text(xml, encoding="utf-8")
    written.append(name)
    exe = drawio_bin()
    if not exe:
        print("draw.io CLI not found (set DRAWIO_BIN); wrote .drawio files only")
    for n in written:
        if exe:
            subprocess.run([exe, "-x", "-f", "png", "-s", "1.5", "-b", "20", "-o", str(OUT / f"{n}.png"),
                            str(OUT / f"{n}.drawio")], check=True, capture_output=True)
        print(f"wrote {OUT.relative_to(ROOT)}/{n}.drawio" + (" + .png" if exe else ""))


if __name__ == "__main__":
    sys.exit(main())
