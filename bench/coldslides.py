#!/usr/bin/env python3
"""First-run (empty cache) slide data from the bench's "cold" rows: walls, the cf-ticketing timeline,
the share of CF time before the first check, and cold vs everyday durations of the same check."""
import csv, json, re, statistics as st
from collections import defaultdict
from datetime import datetime

t = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
rows = list(csv.DictReader(open("results.csv")))
BOOK = re.compile(r"^(finish|start|clock|time|confirm|skip|read|resolve) ")
SETUP = re.compile(r"^(checkout|install|deps.*|.*-deps|.*-install|gradle-deps|toolchain|recipe)$")


def cf_steps(i):
    d = json.load(open(f"data/cf-{i}.json"))
    q = t(d["queued"])
    return [(re.sub(r"-\d+$", "", s["name"]), t(s["start"]) - q, t(s["end"]) - q) for s in d["steps"] if s.get("start") and s.get("end") and not BOOK.match(re.sub(r"-\d+$", "", s["name"]))]


# note: only iterations where both systems passed, so the two medians cover the same iterations
okpair = defaultdict(set)
for r in rows:
    if r["scenario"] == "cold" and r["ok"] == "true": okpair[(r["project"], r["iter"])].add(r["system"])
walls = defaultdict(lambda: defaultdict(list))
share = []
for r in rows:
    if r["scenario"] != "cold" or okpair[(r["project"], r["iter"])] != {"gha", "cf"}: continue
    walls[r["project"]][r["system"]].append(float(r["wall_s"]))
    if r["system"] == "cf":
        steps = cf_steps(r["id"])
        first = min(a for n, a, b in steps if not SETUP.match(n))
        share.append(100 * first / float(r["wall_s"]))
out = {"walls": {p: {k: round(st.median(v), 1) for k, v in d.items()} | {"n": min(len(v) for v in d.values())} for p, d in walls.items()}}
out["sum"] = {k: round(sum(out["walls"][p][k] for p in out["walls"])) for k in ("gha", "cf")}
out["firstCheckShare"] = {"median": round(st.median(share)), "min": round(min(share)), "max": round(max(share))}

# cf-ticketing timeline: the CF cold run with the median wall, and the GHA cold run with the median wall.
def median_row(p, system):
    rs = sorted((r for r in rows if r["scenario"] == "cold" and r["project"] == p and r["system"] == system and okpair[(p, r["iter"])] == {"gha", "cf"}), key=lambda r: float(r["wall_s"]))
    return rs[len(rs) // 2]

cf = median_row("cf-ticketing", "cf")
steps = cf_steps(cf["id"])
out["timeline_cf"] = {"wall": round(float(cf["wall_s"]), 1),
                      "prefix": [{"name": n, "span": [round(a, 1), round(b, 1)]} for n, a, b in steps if SETUP.match(n)],
                      "checks": [{"name": n, "span": [round(a, 1), round(b, 1)]} for n, a, b in steps if not SETUP.match(n)]}
g = median_row("cf-ticketing", "gha")
d = json.load(open(f"data/gha-{g['id']}-1.json"))
t0 = t(d["run"]["run_started_at"])
jobs = []
for j in d["jobs"]["jobs"]:
    work = [s for s in j["steps"] if s.get("started_at") and re.match(r"Run pnpm (?!install|/)|^(Integration|Generated)", s["name"])]
    jobs.append({"name": j["name"], "work": [round(t(work[0]["started_at"]) - t0, 1), round(t(work[-1]["completed_at"]) - t0, 1)], "end": round(t(j["completed_at"]) - t0, 1), "start": round(t(j["started_at"]) - t0, 1)})
out["timeline_gha"] = {"wall": round(float(g["wall_s"]), 1), "jobs": jobs}

# Same check: cold vs everyday-commit runner duration (medians).
dur = defaultdict(lambda: defaultdict(list))
for r in rows:
    if r["system"] != "cf" or r["ok"] != "true" or r["iter"] == "0" or r["scenario"] not in ("cold", "change"): continue
    for n, a, b in cf_steps(r["id"]):
        dur[(r["project"], n)][r["scenario"]].append(b - a)
pairs = []
for (p, n), v in dur.items():
    if v["cold"] and v["change"] and not SETUP.match(n) and st.median(v["change"]) > 2:
        pairs.append({"project": p, "check": n, "first": round(st.median(v["cold"])), "later": round(st.median(v["change"])), "ratio": round(st.median(v["cold"]) / st.median(v["change"]), 2)})
out["firstVsLater"] = sorted(pairs, key=lambda x: -x["ratio"])
json.dump(out, open("coldslides.json", "w"), indent=1)
print(json.dumps({k: v for k, v in out.items() if k != "firstVsLater"}, indent=1))
for x in out["firstVsLater"][:12]: print(x)
