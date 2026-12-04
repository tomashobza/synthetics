#!/usr/bin/env python3
"""Renders traces.html: per-project timelines of the measured GitHub Actions and Cloudflare CI runs.
Data comes from data/ (fetch-cf.sh, and gh api .../attempts/N/jobs). Run: python3 render.py"""
import json, re, html
from datetime import datetime

RUNS = {  # project: (gha cold (run, attempt), gha warm, cf cold, cf warm)
    "cf-ticketing": ((47117281381, 1), (47117281381, 2), "cf_c10b16a6", "cf_917df649"),
    "rust-logq": ((47120149810, 1), (47120149810, 2), "cf_a8ba9908", "cf_eff9e4bb"),
    "turbo-shop": ((47117396811, 1), (47117396811, 2), "cf_bf9e2ca1", "cf_920ec895"),
    "go-taskq": ((47117383061, 1), (47117383061, 2), "cf_64d3e483", "cf_bbb48255"),
    "py-feedhub": ((47117425298, 1), (47117425298, 2), "cf_1eec46f3", "cf_062ff48e"),
    "kt-ledger": ((47117337051, 1), (47118620232, 2), "cf_fcebc016", "cf_e6101566"),
    "expo-habits": ((47117645998, 1), (47117645998, 2), "cf_d285776b", "cf_13afa9ec"),
    "compose-chat": ((47118752350, 2), (47118752350, 3), "cf_3716afdb", "cf_b748e6d5"),
}
NOTES = {
    "go-taskq": "CF skips the Docker image build (GHA builds it).",
    "py-feedhub": "CF skips the Docker image build (GHA builds it).",
    "kt-ledger": "GHA cold and warm are different commits; warm GHA replays Gradle-cached tests. CF starts dockerd inside steps.",
    "turbo-shop": "Warm GHA replays Turbo-cached tasks.",
    "compose-chat": "CF starts dockerd inside the e2e step; no layer cache.",
}
CATS = {
    "queue": ("wait to start", "#d0d7de"),
    "setup": ("machine, toolchain, services", "#6e7781"),
    "fetch": ("fetch code", "#54aeff"),
    "deps": ("install deps / toolchain / dep builds", "#2da44e"),
    "work": ("lint / test / build (the actual checks)", "#f38020"),
    "cached": ("check reused from cache (no work)", "#fbd3a8"),
    "post": ("cache save, uploads, cleanup", "#bf8700"),
    "book": ("CF orchestration + GitHub check writes", "#8250df"),
}

t = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
from glob import glob


def load_cf(prefix):
    (f,) = glob(f"data/cf-{prefix}*.json")
    return json.load(open(f))


def gha_cat(name):
    if re.search(r"checkout", name): return "fetch"
    if re.match(r"(Post |Complete job|Stop |Upload|Dump compose)", name): return "post"
    if re.search(r"^Run (npm ci|pnpm install|uv sync)", name): return "deps"
    if re.search(r"Set up job|Initialize containers|setup-|action-setup|rust-cache|actions/cache|rustup|apt-get|Playwright|Apply migrations|Start stack", name): return "setup"
    return "work"


CF_BOOK = re.compile(r"^(start|finish|confirm|time|clock|skip|cancel|read|resolve) ")
CF_DEPS = re.compile(r"^(install|deps|deps-.*|.*-deps|.*-install|gradle-.*|toolchain|recipe|manifests)$")
CF_FETCH = re.compile(r"^(download code|collect manifests)")


def gha_rows(project, run, attempt):
    d = json.load(open(f"data/gha-{run}-{attempt}.json"))
    t0 = t(d["run"]["run_started_at"])
    rows, end = [], 0
    for j in d["jobs"]["jobs"]:
        segs = [(0, t(j["started_at"]) - t0, "queue", "waiting for a runner")]
        cursor = t(j["started_at"]) - t0
        for s in j["steps"]:
            if not s.get("started_at") or not s.get("completed_at"): continue
            a, b = t(s["started_at"]) - t0, t(s["completed_at"]) - t0
            if a > cursor + 0.5: segs.append((cursor, a, "setup", "between steps"))
            segs.append((a, max(b, a + 0.3), gha_cat(s["name"]), s["name"]))
            cursor = max(cursor, b)
        jb = t(j["completed_at"]) - t0
        if jb > cursor + 0.5: segs.append((cursor, jb, "post", "job teardown"))
        end = max(end, jb)
        rows.append((j["name"], segs, []))
    url = f"https://github.com/tomashobza/synth-{project}/actions/runs/{run}/attempts/{attempt}"
    return rows, end, url


def cf_rows(project, prefix):
    d = load_cf(prefix)
    t0 = t(d["queued"])
    rows, by_check = {}, {}
    order = []

    def row(key):
        if key not in rows:
            rows[key] = ([], [])
            order.append(key)
        return rows[key]

    row("(run)")[0].append((0, t(d["start"]) - t0, "queue", "instance queued → started"))
    end = 0
    for s in d["steps"]:
        if not s.get("start") or not s.get("end"): continue
        name = re.sub(r"-\d+$", "", s["name"])
        a, b = t(s["start"]) - t0, t(s["end"]) - t0
        if name.startswith("finish cf/summary"): end = b
        if CF_BOOK.match(name):
            m = re.search(r"cf/(\S+)", name)
            key = m.group(1) if m and m.group(1) != "summary" else "(run)"
            row(key)[1].append((a, max(b, a + 0.3), "book", name))
            continue
        # note: step output is truncated to ~1 KB, so "cached" isn't visible; a container can't start in under 2s
        cached = b - a < 2 and not CF_FETCH.match(name)
        cat = "cached" if cached else "fetch" if CF_FETCH.match(name) else "deps" if CF_DEPS.match(name) else "work"
        key = name if not CF_FETCH.match(name) else "(run)"
        row(key)[0].append((a, max(b, a + 0.3), cat, name + (" (cached)" if cached else "")))
    url = f"https://dash.cloudflare.com/8c27781009621cb0d142d841bd33a911/workers/workflows/synth-{project}-ci/instance/{d['id']}"
    return [(k, *rows[k]) for k in order], end, url


W, LABEL, ROW, PAD = 1100, 230, 18, 6


def lane(title, rows, end, url, scale):
    h = len(rows) * (ROW + 4) + 34
    out = [f'<svg width="{W}" height="{h}" xmlns="http://www.w3.org/2000/svg" font-family="system-ui" font-size="11">',
           f'<a href="{html.escape(url)}" target="_blank"><text x="0" y="14" font-weight="600" font-size="13">{html.escape(title)} — {end:.0f}s</text></a>']
    x = lambda s: LABEL + s * scale
    for tick in range(0, int((W - LABEL) / scale) + 1, 30):
        out.append(f'<line x1="{x(tick)}" x2="{x(tick)}" y1="20" y2="{h}" stroke="#eee"/><text x="{x(tick)+2}" y="{h-2}" fill="#999">{tick}s</text>')
    out.append(f'<line x1="{x(end)}" x2="{x(end)}" y1="20" y2="{h-10}" stroke="#cf222e" stroke-dasharray="3,2"/>')
    for i, (name, segs, thin) in enumerate(rows):
        y = 24 + i * (ROW + 4)
        out.append(f'<text x="{LABEL-6}" y="{y+ROW-5}" text-anchor="end">{html.escape(name[:34])}</text>')
        for a, b, cat, label in segs:
            out.append(f'<rect x="{x(a):.1f}" y="{y}" width="{max(6 if cat == "cached" else 1,(b-a)*scale):.1f}" height="{ROW}" fill="{CATS[cat][1]}" stroke="#fff" stroke-width="0.5"><title>{html.escape(label)}: {b-a:.1f}s ({a:.1f}→{b:.1f})</title></rect>')
        for a, b, cat, label in thin:
            out.append(f'<rect x="{x(a):.1f}" y="{y+ROW-4}" width="{max(1,(b-a)*scale):.1f}" height="4" fill="{CATS[cat][1]}"><title>{html.escape(label)}: {b-a:.1f}s</title></rect>')
    out.append("</svg>")
    return "\n".join(out)


def totals(rows):
    acc = {k: 0.0 for k in CATS}
    for _, segs, thin in rows:
        for a, b, cat, _ in segs:
            if cat != "queue": acc[cat] += b - a
    return acc


parts, summary = [], []
for p, (gc, gw, cc, cw) in RUNS.items():
    lanes = [("GitHub Actions, cold", *gha_rows(p, *gc)), ("Cloudflare CI, cold", *cf_rows(p, cc)),
             ("GitHub Actions, warm", *gha_rows(p, *gw)), ("Cloudflare CI, warm", *cf_rows(p, cw))]
    scale = (W - LABEL - 20) / max(l[2] for l in lanes)
    summary.append((p, [(l[0], l[2], totals(l[1])) for l in lanes]))
    note = f'<p class="note">{html.escape(NOTES[p])}</p>' if p in NOTES else ""
    parts.append(f'<h2 id="{p}">{p}</h2>{note}' + "".join(lane(*l, scale) for l in lanes))

# Overview: wall time per run, plus machine-seconds by category.
ov = ['<table><tr><th>project</th><th>run</th><th>wall</th><th>machine-seconds by category (sum over jobs / checks)</th></tr>']
maxm = max(sum(v for k, v in tot.items()) for _, ls in summary for _, _, tot in ls)
for p, ls in summary:
    for i, (name, end, tot) in enumerate(ls):
        bar = "".join(f'<span style="display:inline-block;height:12px;width:{v/maxm*520:.1f}px;background:{CATS[k][1]}" title="{CATS[k][0]}: {v:.0f}s"></span>' for k, v in tot.items() if v > 0)
        ov.append(f'<tr><td>{p if i == 0 else ""}</td><td>{name}</td><td style="text-align:right"><b>{end:.0f}s</b></td><td>{bar} <small>{sum(tot.values()):.0f}s</small></td></tr>')
ov.append("</table>")
legend = "".join(f'<span class="lg"><i style="background:{c}"></i>{html.escape(l)}</span>' for l, c in CATS.values())

open("traces.html", "w").write(f"""<!doctype html><meta charset="utf-8"><title>synthetics: CI traces</title>
<style>body{{font:13px system-ui;margin:24px;max-width:1150px}} h2{{margin-top:36px;border-top:1px solid #ddd;padding-top:12px}}
.lg{{margin-right:14px;white-space:nowrap}} .lg i{{display:inline-block;width:12px;height:12px;margin-right:4px;vertical-align:-2px}}
.note{{color:#9a6700}} table{{border-collapse:collapse}} td,th{{padding:2px 8px;text-align:left}} tr:nth-child(4n+2) td{{border-top:1px solid #eee}}</style>
<h1>Where CI time goes: GitHub Actions vs Cloudflare CI</h1>
<p>Same commit per project; GHA <code>ubuntu-latest</code> (4 vCPU) vs CF <code>standard-4</code>. One sample per cell.
GHA t=0 is the run start, CF t=0 is the instance queued; red dashed line = result known
(GHA: last job done, CF: <code>finish cf/summary</code>). Hover any bar for the step name and duration; lane titles link to the run.
On CF rows, the thin purple strip is the Workflow's GitHub-check writes around each runner.</p>
<p>{legend}</p>
<h2>Overview</h2>{ov and "".join(ov)}
<p><small>Machine-seconds add up every job's / runner's time, so parallel work counts more than once. CF orchestration
(purple) is Workflow step time, not machine time. CF runner bars include container start, input restore, command and output save; the per-phase split (Ready Analytics step_runner_attempt) only exists from Dec 4, after these runs.</small></p>
{"".join(parts)}
""")
print("wrote traces.html")
