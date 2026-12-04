#!/usr/bin/env python3
"""Medians and spread per project / scenario / system from results.csv (iteration 0 is a warm-up). Writes summary.json."""
import csv, json, statistics as st
from collections import defaultdict

rows = [r for r in csv.DictReader(open("results.csv")) if r["iter"] != "0"]
g = defaultdict(list)
fails = defaultdict(int)
for r in rows:
    k = (r["project"], r["scenario"], r["system"])
    if r["ok"] == "true":
        g[k].append(float(r["wall_s"]))
    else:
        fails[k] += 1

def q(xs, p):
    xs = sorted(xs)
    i = (len(xs) - 1) * p
    lo, hi = int(i), min(int(i) + 1, len(xs) - 1)
    return xs[lo] + (xs[hi] - xs[lo]) * (i - lo)

out = {}
for (p, s, sys_), xs in g.items():
    out.setdefault(p, {}).setdefault(s, {})[sys_] = {
        "n": len(xs), "fails": fails[(p, s, sys_)], "median": round(st.median(xs), 1),
        "min": min(xs), "max": max(xs), "p25": round(q(xs, .25), 1), "p75": round(q(xs, .75), 1),
        "cv": round(st.pstdev(xs) / st.mean(xs), 3) if len(xs) > 1 else None, "samples": xs,
    }
json.dump(out, open("summary.json", "w"), indent=1)

for s in ("change", "rerun"):
    print(f"\n## {s}  (median s [min–max], n; CF/GHA)")
    tg = tc = 0
    for p in sorted(out):
        d = out[p].get(s, {})
        if "gha" not in d or "cf" not in d: continue
        a, b = d["gha"], d["cf"]
        tg += a["median"]; tc += b["median"]
        print(f"{p:13} gha {a['median']:6.1f} [{a['min']:.0f}–{a['max']:.0f}] n={a['n']}{' fail='+str(a['fails']) if a['fails'] else ''}   "
              f"cf {b['median']:6.1f} [{b['min']:.0f}–{b['max']:.0f}] n={b['n']}{' fail='+str(b['fails']) if b['fails'] else ''}   {b['median']/a['median']:.2f}x")
    if tg: print(f"{'sum':13} gha {tg:6.1f}   cf {tc:6.1f}   {tc/tg:.2f}x")
