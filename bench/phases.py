#!/usr/bin/env python3
"""Runner phase split for the plain-pipeline bench, from Ready Analytics step_runner_attempt_production_10
(a 10% sample, rows in /tmp/ra-phases.jsonl). Each row is matched to its step by duration in data/cf-<id>.json."""
import csv, json, re
from collections import defaultdict
from datetime import datetime
t = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
proj = {r["id"]: r["project"] for r in csv.DictReader(open("results.csv")) if r["system"] == "cf"}
acc = defaultdict(lambda: defaultdict(float)); steps = defaultdict(list)
for line in open("/tmp/ra-phases.jsonl"):
    a = json.loads(line)
    d = json.load(open(f"data/cf-{a['instanceId']}.json"))
    cands = [(abs((t(s["end"]) - t(s["start"])) * 1000 - a["durationMs"]), re.sub(r"-\d+$", "", s["name"])) for s in d["steps"] if s.get("start") and s.get("end")]
    name = min(cands)[1]
    p = proj[a["instanceId"]]
    for k in ("startMs", "restoreMs", "commandMs", "saveMs"): acc[p][k] += a[k] / 1000
    steps[p].append((name, round(a["startMs"]/1000,1), round(a["restoreMs"]/1000,1), round(a["commandMs"]/1000,1), round(a["saveMs"]/1000,1)))
out = {}
for p, v in sorted(acc.items()):
    tot = sum(v.values()); ov = 100 * (tot - v["commandMs"]) / tot
    out[p] = {"start": round(v["startMs"],1), "restore": round(v["restoreMs"],1), "command": round(v["commandMs"],1), "save": round(v["saveMs"],1), "overhead": round(ov), "n": len(steps[p]), "steps": steps[p]}
    print(f"{p:13} n={len(steps[p]):2} overhead={ov:4.0f}%  " + " ".join(f"{k[:-2]}={v[k]:.0f}" for k in v))
json.dump(out, open("phases.json", "w"), indent=1)
