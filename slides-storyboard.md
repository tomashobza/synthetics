# Storyboard: "Where Cloudflare CI is slower than GitHub Actions, and why"

Deck: `~/code/slides/decks/ci-bench` (new slide-kit deck, next free local port 5189, Kickstart
Playground account like `step-cache`; copy that deck's setup). Audience: the CI team and PM.
Source of truth for every number: `/Users/tomashobza/code/synthetics/ANALYSIS.md` and
`/Users/tomashobza/code/synthetics/traces/analysis.json` (per run: wall, critical-path split).
Timelines for reference: `/Users/tomashobza/code/synthetics/traces/traces.html`.

Style: business-analyst readout. One message per slide, stated as the slide title (a sentence,
not a label). Charts are simple SVG/HTML bars, drawn from data in a `data.ts` file, not images.
Colours: GitHub = neutral grey/black, Cloudflare = orange (#f38020). Each signal slide ends with a
small grey "Confidence: Confirmed / Likely / Possible" tag. Little text; numbers big.

1. **Title.** "Where Cloudflare CI is slower than GitHub Actions, and why." Sub: 8 real projects,
   same commits, Dec 2026.
2. **The test.** 8 projects as small cards (name, stack, LOC): cf-ticketing (Workers/DO/Workflows,
   9.5k), rust-logq (Rust, 11.4k), turbo-shop (Turborepo + Next.js + Postgres, 14.0k), go-taskq
   (Go + Postgres, 8.6k), py-feedhub (FastAPI + Postgres + Redis, 7.9k), kt-ledger (Kotlin/Gradle +
   Testcontainers, 7.7k), expo-habits (Expo, 10.9k), compose-chat (polyglot docker compose, 11.7k).
   Line: "Idiomatic CI on each: GitHub Actions ubuntu-latest vs Cloudflare CI standard-4, both 4 vCPU."
3. **Headline: "We're ~1.45× slower, first run and rerun."** Grouped horizontal bars per project,
   first run (GHA vs CF) and rerun (GHA vs CF), with the sums 955 s vs 1394 s and 577 s vs 827 s.
   Per-project numbers (GHA cold/warm, CF cold/warm): cf-ticketing 48/37, 121/59; rust-logq 186/148,
   246/190; turbo-shop 80/63, 131/92; go-taskq 66/69, 112/72; py-feedhub 82/58, 91/91; kt-ledger
   253/48, 254/166; expo-habits 84/75, 246/55; compose-chat 150/73, 193/102.
4. **"We only tie when everything is already cached."** CF hot run vs GHA rerun: cf-ticketing 44 vs
   37, rust-logq 115 vs 148, turbo-shop 60 vs 63, go-taskq 65 vs 70, py-feedhub 66 vs 58, kt-ledger
   137 vs 48 (GHA replays Gradle-cached tests), expo-habits 73 vs 75, compose-chat 104 vs 73.
   Takeaway line: a new commit is the common case, and that's where we lose.
5. **Signal 1: "We set up in series; GitHub sets up in parallel."** A simplified two-lane timeline of
   cf-ticketing's first run: GHA = 4 jobs starting together (setup ~20 s, then work); CF = download
   → manifests → install (49 s) → 4 checks fan out. Big stat: "median 35 % of our first-run time
   happens before any check starts (range 22–80 %)". Confidence: Confirmed.
6. **Signal 2: "Every run pays a 10–15 s toll before anything happens."** Small breakdown: download
   code 5–7 s (on standard-1, half of it saving the repo) + manifests 3–9 s, serial. GHA checkout:
   1–2 s inside each job. Note: on small repos this is the whole gap (cf-ticketing 44 s vs 37 s).
   Confirmed.
7. **Signal 3: "Our first-run checks take 2–3× longer than the same check later."** Three paired bars:
   cf-ticketing test 68 → 25 s, expo-habits build 169 → 52 s, turbo-shop e2e 94 → 46 s. Why
   (Likely): image pulls on fresh machines; 6 of 8 projects needed a custom image; even warm, custom
   images take up to 10 s to start vs 0.1–0.5 s for managed ones. Confidence: Likely.
8. **Signal 4: "~22 % of runner time is moving files, not running commands."** Stacked 100 % bars per
   project (start / restore / command / save): expo-habits 37 %, cf-ticketing 32 %, compose-chat 27 %,
   turbo-shop 26 %, rust-logq 22 %, py-feedhub 17 %, go-taskq 9 %, kt-ledger 9 % overhead. Raw
   seconds (start, restore, command, save): cf-ticketing 3.3, 12.0, 40.1, 4.5; compose-chat 25.9,
   8.7, 107.8, 7.5; expo-habits 6.3, 40.8, 85.7, 4.9; go-taskq 1.1, 4.7, 85.1, 2.4; kt-ledger 0.9,
   12.0, 202.0, 7.5; py-feedhub 0.9, 3.0, 55.2, 7.4; rust-logq 6.4, 58.4, 246.9, 7.0; turbo-shop 6.7,
   13.1, 65.0, 4.2. Callout: node_modules restore 14.7 s per check (×3) in expo-habits; Rust target/
   8–9 s per check (×8). Why: each check is its own machine. Confirmed.
9. **Signal 5: "Our caches don't survive a new commit."** Two-column comparison: GHA restore-keys
   (rust-cache, setup-go, Gradle, Turbo, buildx restore the closest older cache) vs CF exact-key step
   cache (any input change = cold). Consequence: compiled projects rebuild from zero on every commit.
   Confirmed (by design).
10. **Signal 6: "The commands themselves run at about the same speed, mostly."** Paired bars, same
    command: Rust release build 37–47 vs 40–50 s, Go race tests 50 vs 45–53 s, workerd tests 16.6 vs
    16 s, Expo export 35 vs 33–38 s; exceptions highlighted: pytest 39.4 vs 26.6 s (1.5×), jest 41 vs
    28–34 s (1.3×). Possible: lower per-core speed or disk. Confidence: Possible.
11. **Signal 7: "Our run times are noisy."** Dot plot, same check same commit, 3 runs: rust-logq
    docs-benches 94 / 177 / 101 s, turbo-shop e2e 94 / 76 / 46 s, kt-ledger integration-tests 133 /
    150 / 123 s. Line: one sample per cell is not enough to quote. Confirmed (small sample).
12. **"Not the problem / where we win."** Two short lists. Not the problem: orchestration + GitHub
    writes 1–2 s; queueing 1–3 s. Wins: unchanged checks take 0.2 s (rust-logq hot 115 s vs GHA
    148 s); restoring a cached install beats reinstalling (14.7 s vs npm ci 17–29 s).
13. **"btw, you might wanna…"** Six one-liners, each tagged with the signal it addresses:
    overlap the prefix (1, 2); pre-pull images + more managed images incl. a Postgres/Redis
    "services" image (3); mount instead of copy for node_modules/target (4); restore-keys for the
    step cache (5); microbenchmark standard-4 vs ubuntu-latest (6); rerun with N=5 and include the
    two skipped Docker builds (7).
14. **Caveats.** Single samples (3 for CF hot checks); go-taskq and py-feedhub skip their Docker
    build on CF (flatters CF); phase telemetry only exists for the hot run; links: synthetics repo
    (github.com/tomashobza/synthetics), CI-101.
