"""Check docs/diagrams/model/system.yaml and print it as a text tree.

Run: uv run --with pyyaml python scripts/model_tree.py [--slice S2] [--depth 2]
Checks: unique ids, slices valid, every edge / rule / journey link points at a real node.
"""
import argparse, sys
from collections import Counter
from pathlib import Path
import yaml

ap = argparse.ArgumentParser()
ap.add_argument("--slice", help="show only nodes up to this slice, e.g. S2")
ap.add_argument("--depth", type=int, default=9)
a = ap.parse_args()

m = yaml.safe_load((Path(__file__).resolve().parent.parent / "docs/diagrams/model/system.yaml").read_text(encoding="utf-8"))
order = list(m["meta"]["slices"])
nodes, parent, problems = {}, {}, []

def walk(items, par, inherited, depth):
    for n in items:
        n["slice"] = n.get("slice", inherited)
        if n["id"] in nodes: problems.append(f"duplicate id {n['id']}")
        if n["slice"] not in order: problems.append(f"{n['id']}: bad slice {n['slice']}")
        nodes[n["id"]], parent[n["id"]], n["_depth"] = n, par, depth
        walk(n.get("children", []), n["id"], n["slice"], depth + 1)
walk(m["system"], None, "S1", 1)

for e in m["edges"]:
    for k in ("from", "to"):
        if e[k] not in nodes: problems.append(f"edge {e['from']} -> {e['to']}: unknown {e[k]}")
for r in m["rules"]:
    if r["governs"] not in nodes: problems.append(f"rule {r['id']}: unknown {r['governs']}")
for j in m["journey"]:
    for u in j["uses"]:
        if u not in nodes: problems.append(f"journey {j['id']}: unknown {u}")
if problems:
    print("Problems:\n  " + "\n  ".join(problems)); sys.exit(1)

limit = order.index(a.slice) if a.slice else len(order)
show = lambda n: order.index(n["slice"]) <= limit
area = lambda i: i.split(".")[0]

def tree(items, indent=""):
    for n in items:
        if not show(n) or n["_depth"] > a.depth: continue
        rules = [r["title"] for r in m["rules"] if r["governs"] == n["id"] and show(r)]
        print(f"{indent}{n['title']}  [{n['slice']}]" + (f"   ◇ rule: {'; '.join(rules)}" if rules else ""))
        tree(n.get("children", []), indent + "    ")
print(f"# {m['meta']['title']}" + (f"  (up to {a.slice})" if a.slice else ""))
tree(m["system"])

cross = Counter((area(e["from"]), area(e["to"]), e["type"]) for e in m["edges"]
                if area(e["from"]) != area(e["to"]) and order.index(e.get("slice", "S1")) <= limit)
print("\n# Edges between areas (what you see when every area is collapsed)")
for (f, t, ty), c in sorted(cross.items()):
    print(f"  {nodes[f]['title']:<32} --{ty}-->  {nodes[t]['title']}" + (f"   ({c})" if c > 1 else ""))
print(f"\n{len(nodes)} nodes, {len(m['edges'])} edges, {len(m['rules'])} rules, {len(m['journey'])} journey steps")
