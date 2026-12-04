#!/usr/bin/env python3
"""Critical-path breakdown of every measured run, from the same rows render.py draws. Writes analysis.json."""
import json, sys
sys.argv = ["render"]  # reuse render.py's loaders without re-rendering
import importlib.util
spec = importlib.util.spec_from_file_location("render", "render.py")
src = open("render.py").read().split("\nparts, summary = [], []")[0]
ns = {}
exec(compile(src, "render.py", "exec"), ns)
RUNS, gha_rows, cf_rows, t, load_cf = ns["RUNS"], ns["gha_rows"], ns["cf_rows"], ns["t"], ns["load_cf"]


def gha_path(rows, end):
    # critical job = the one that finishes last; split its wall time by category
    name, segs, _ = max(rows, key=lambda r: max(b for a, b, *_ in r[1]))
    acc = {}
    for a, b, cat, _ in segs:
        acc[cat] = acc.get(cat, 0) + (b - a)
    acc["other"] = max(0, end - sum(acc.values()))
    return name, acc


def cf_path(rows, end):
    run = dict((k, (s, th)) for k, s, th in rows)
    queue = sum(b - a for a, b, c, _ in run["(run)"][0] if c == "queue")
    checks = [(k, s) for k, s, _ in rows if k != "(run)" and s]
    work = [(k, s) for k, s in checks if any(c in ("work", "cached") for *_, c, _ in [(0, 0, x[2], 0) for x in s])]
    first_check = min(min(a for a, *_ in s) for k, s in work)
    last_key, last = max(work, key=lambda kv: max(b for a, b, *_ in kv[1]))
    a0 = min(a for a, *_ in last)
    b0 = max(b for a, b, *_ in last)
    return last_key, {
        "queue": queue,
        "before first check (fetch, install, deps)": first_check - queue,
        "wait for upstream deps of the last check": max(0, a0 - first_check),
        "last check runner": b0 - a0,
        "after last runner (check writes, summary)": end - b0,
    }


out = {}
for p, (gc, gw, cc, cw) in RUNS.items():
    out[p] = {}
    for label, (rows, end, url) in [("gha_cold", gha_rows(p, *gc)), ("gha_warm", gha_rows(p, *gw))]:
        name, acc = gha_path(rows, end)
        out[p][label] = {"wall": end, "critical": name, "split": acc, "jobs": len(rows)}
    for label, (rows, end, url) in [("cf_cold", cf_rows(p, cc)), ("cf_warm", cf_rows(p, cw))]:
        name, acc = cf_path(rows, end)
        out[p][label] = {"wall": end, "critical": name, "split": acc, "checks": len(rows) - 1}
json.dump(out, open("analysis.json", "w"), indent=1)
for p, d in out.items():
    print(f"== {p}")
    for k, v in d.items():
        print(f"  {k:9} {v['wall']:6.1f}s crit={v['critical'][:30]:30} " + "  ".join(f"{c}={s:.0f}" for c, s in v["split"].items() if s >= 0.5))
