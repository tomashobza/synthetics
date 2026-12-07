#!/usr/bin/env python3
"""Signal numbers for the deck from the plain step.runner() bench (results.csv, iterations 1-5)."""
import csv, json, re, statistics as st
from collections import defaultdict
from datetime import datetime
t = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
rows = [r for r in csv.DictReader(open("results.csv")) if r["iter"] != "0"]
BOOK = re.compile(r"^(finish|start|clock|time|confirm|skip|read|resolve) ")
SETUP = re.compile(r"^(checkout|install|deps.*|.*-deps|.*-install|gradle-deps|toolchain|recipe)$")
out = {"prefix": {}, "checkout": {}, "gha_first_work": {}}
for p in sorted({r["project"] for r in rows}):
    share, pre, co, gw = [], [], [], []
    for r in rows:
        if r["project"] != p or r["ok"] != "true" or r["scenario"] != "change": continue
        if r["system"] == "cf":
            d = json.load(open(f"data/cf-{r['id']}.json")); q = t(d["queued"])
            steps = [(re.sub(r"-\d+$", "", s["name"]), t(s["start"]) - q, t(s["end"]) - q) for s in d["steps"] if s.get("start") and s.get("end")]
            checks = [a for n, a, b in steps if not BOOK.match(n) and not SETUP.match(n)]
            co += [b - a for n, a, b in steps if n == "checkout"]
            if checks: pre.append(min(checks)); share.append(min(checks) / float(r["wall_s"]))
        else:
            d = json.load(open(f"data/gha-{r['id']}-1.json")); t0 = t(d["run"]["run_started_at"])
            firsts = []
            for j in d["jobs"]["jobs"]:
                for s in j["steps"]:
                    if s.get("started_at") and re.match(r"Run (pnpm|npm|uv|cargo|go|make|\./gradlew)|^(Unit|Integration|Tests|Test|E2E|Build|Format|Vet|gofmt|detekt|Lint)", s["name"]) and not re.search(r"install|sync|action-setup|setup-", s["name"], re.I):
                        firsts.append(t(s["started_at"]) - t0); break
            if firsts: gw.append(st.median(firsts))
    out["prefix"][p] = {"first_check_s": round(st.median(pre), 1), "share": round(100 * st.median(share)), "n": len(pre)}
    out["checkout"][p] = round(st.median(co), 1)
    out["gha_first_work"][p] = round(st.median(gw), 1) if gw else None
json.dump(out, open("signals.json", "w"), indent=1)
for k, v in out.items(): print(k, v)
print("ids", ",".join("'" + r["id"] + "'" for r in rows if r["system"] == "cf")[:200], "...")
