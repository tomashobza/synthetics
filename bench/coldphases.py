#!/usr/bin/env python3
"""Runner phases of the cold (empty cache) CF runs, from Ready Analytics rows in /tmp/ra-cold.jsonl."""
import json, statistics as st, re, csv
from collections import defaultdict
from datetime import datetime
t = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
proj = {r["id"]: r["project"] for r in csv.DictReader(open("results.csv")) if r["system"] == "cf"}
by = defaultdict(list); acc = defaultdict(lambda: defaultdict(float)); rows = []
for line in open("/tmp/ra-cold.jsonl"):
    if not line.strip(): continue
    a = json.loads(line); p = proj[a["instanceId"]]
    d = json.load(open(f"data/cf-{a['instanceId']}.json"))
    name = min((abs((t(s["end"]) - t(s["start"])) * 1000 - a["durationMs"]), re.sub(r"-\d+$", "", s["name"])) for s in d["steps"] if s.get("start") and s.get("end"))[1]
    custom = a["image"] not in ("workflows/node", "workflows/python", "cloudflare/debian-trixie")
    by["custom" if custom else "managed"].append(a["startMs"] / 1000)
    for k in ("startMs", "restoreMs", "commandMs", "saveMs"): acc[p][k] += a[k] / 1000
    rows.append((p, name, a["image"], round(a["startMs"]/1000,1), round(a["restoreMs"]/1000,1), round(a["commandMs"]/1000,1), round(a["saveMs"]/1000,1)))
out = {"start_by_image": {k: {"n": len(v), "median": round(st.median(v), 1), "p90": round(sorted(v)[int(.9 * len(v))], 1), "max": round(max(v), 1)} for k, v in by.items()}, "projects": {}}
for p, v in sorted(acc.items()):
    tot = sum(v.values())
    out["projects"][p] = {k[:-2]: round(x, 1) for k, x in v.items()} | {"overhead": round(100 * (tot - v["commandMs"]) / tot)}
json.dump(out | {"rows": rows}, open("coldphases.json", "w"), indent=1)
print(json.dumps(out, indent=1))
