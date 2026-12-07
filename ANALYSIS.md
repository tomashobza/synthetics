# Where Cloudflare CI is slower than GitHub Actions, and why

Data: 8 real projects (`projects/`), same commit on both systems. GitHub Actions `ubuntu-latest`
(4 vCPU) vs Cloudflare CI `standard-4` (4 vCPU). Walls measured from run start (GHA `run_started_at`, CF instance queued); an earlier
summary used GHA run creation and is ~1 s/run higher. Per project: GHA cold + warm rerun, CF cold + warm
rerun (Dec 3), and one more CF run on Dec 4 ("hot": every cache warm) that has per-phase runner
telemetry (Ready Analytics `step_runner_attempt`: start / restore / command / save). Timelines:
`traces/traces.html`. Numbers: `traces/analysis.json`. Confidence: **Confirmed** (measured directly),
**Likely** (fits all the data, not isolated), **Possible** (one or two data points).

## Current summary (read this first)

Everything below this section is the Dec 3 analysis on single runs; the updates at the end supersede it.
Latest data: `bench/` (plain `step.runner()` pipelines; everyday and rerun Dec 4, first runs with empty caches Dec 7; ~5 runs per system).

| | GHA | CF | CF / GHA |
|---|---|---|---|
| first run, empty caches (Dec 7, median of 4–6, plain pipelines) | 892 s | 1143 s | 1.28× |
| new commit, warm caches (median of 5) | 597 s | 710 s | 1.19× |
| rerun, same commit (median of 5) | 585 s | 698 s | 1.19× |
| new commit without kt-ledger | 534 s | 546 s | 1.02× |

1. **kt-ledger is almost the whole everyday gap** (2.6×): GitHub's Gradle build cache replays tasks whose
   inputs (bytecode) didn't change; our step cache keys on source files. (Confirmed)
2. **First runs**: 30 % (9–57 %) of CF time is before the first check (checkout → real install, in series). 23 of 283 container starts took ≥5 s (up to 74 s), 21 of them custom images: image pulls. Same check first vs later commit: median 1.1×, up to 1.9×. (Confirmed / Likely)
3. **On everyday commits we start work sooner**: first check at 7–19 s vs GitHub's first real command at
   8–28 s into a job. The 10–15 s "toll" of signal 2 is gone with one checkout container. (Confirmed)
4. **~23 % of runner time is start + restore + save** (9–31 % per project; restoring `node_modules` 6–10 s and
   Rust `target/` 6–18 s per check). (Confirmed, 10 % RA sample)
5. **Compiled work runs at GitHub's speed** (Go tests 35–42 s vs 36–52 s, Rust builds 36–47 s vs 31–51 s);
   **JS/Python tests are slower** (pytest 1.4–2×, jest up to 1.6×, Expo export 1.7×). (Likely)
6. **Both systems are noisy**; run-to-run variation median 12 % for us, 9 % for GitHub; we're noisier on 6 of 8.
7. Not the problem: queueing (0.5 s median, GitHub 3 s), final GitHub check writes (~3 s). Removing the starter
   wrapper didn't change speed.
8. rust-logq's `graceful_shutdown_persists_data_and_frees_port` is flaky on both systems (GHA 3/12, CF 2/12).

## Headline

| | GHA | CF | CF / GHA |
|---|---|---|---|
| first run, sum of 8 projects | 949 s | 1394 s | **1.47×** |
| rerun, same commit | 571 s | 827 s | **1.45×** |
| CF "hot" (everything cached) vs GHA rerun | 571 s | 662 s | 1.16× (1.00× without kt-ledger) |

Cloudflare loses on every first run (7 of 8 slower, 1 tie) and on most reruns. It only ties GitHub
once every cache is warm on the same commit, which is the least important case in practice: a
new commit is the common case, and that is where we're slowest.

## Signals

### 1. We do setup in series; GitHub does it in parallel (Confirmed)
CF runs `download code → manifests → install/deps` before any check starts, then fans out.
GHA starts every job at once and each job does its own setup.
- Time before the first check starts on CF's first run: 24–119 s (cf-ticketing 49, rust-logq 50,
  turbo-shop 32, go-taskq 25, py-feedhub 24, kt-ledger 119, expo-habits 73, compose-chat 24).
- Add the dependency steps a check must wait for (rust-logq +100 s, compose-chat +130 s) and the
  serial part is **22–80 % of CF's first-run wall time (median ~35 %)**.
- GHA: real work starts 5–35 s into each job, all jobs at once.
- Why: the starter's shape (install once, reuse everywhere) trades parallel setup for a cache. It
  pays off on reruns, costs on the first run and on every new lockfile.

### 2. Every run pays a 10–15 s fixed toll before anything happens (Confirmed)
Even the fully cached run spends `download code` 5–7 s (on `standard-1`: ~2 s fetch, ~3 s saving it
as an output) + `manifests` 3–9 s, serially. GHA's checkout is 1–2 s inside each job.
On small repos this is the whole difference (cf-ticketing hot 44 s vs GHA 37 s).

### 3. First-run checks take 2–3× longer than the same check on a later run (Confirmed symptom, Likely cause)
Same command, same commit: cf-ticketing `test` 68 s → 25 s, expo-habits `build` 169 s → 52 s,
turbo-shop `e2e` 94 s → 46 s.
- Likely cause: pulling the image onto a fresh machine. 6 of 8 projects needed a custom image, and
  even on the hot run container start is up to 10 s for custom images (compose-chat 7–10 s,
  turbo-shop 5.6 s) vs 0.1–0.5 s for managed ones. Cold runs had no phase telemetry yet (it started
  Dec 4), so this is not isolated.

### 4. ~22 % of runner time is moving files and starting containers (Confirmed, hot run)
Share of runner time spent in start + restore + save, not the command:
expo-habits 37 %, cf-ticketing 32 %, compose-chat 27 %, turbo-shop 26 %, rust-logq 22 %,
py-feedhub 17 %, go-taskq 9 %, kt-ledger 9 %.
- Biggest: restoring `node_modules` (expo-habits 14.7 s per check, ×3) and Rust `target/`
  (8–9 s per check, ×8 = 58 s).
- Why: each check is its own machine and restores its inputs from scratch. GHA restores once per
  job and then runs many steps on that machine.

### 5. Caches don't carry over to a new commit (Confirmed, by design)
The step cache is exact-key: change any input and the step is cold. GHA restores the closest older
cache (`restore-keys`: rust-cache, setup-go, Gradle, Turbo, buildx). So on CF every new commit
rebuilds go-build, cargo `target/`, Gradle and Docker layers from zero. This is the main reason
CF stays slower on warm runs of compiled projects.

### 6. The commands themselves run at about the same speed, with two exceptions (Possible)
Hot CF command time vs the same GHA step: Rust release builds 37–47 s vs 40–50 s, Go race tests
50 s vs 45–53 s, workerd tests 16.6 s vs 16 s, Expo export 35 s vs 33–38 s.
Exceptions: pytest 39.4 s vs 26.6 s (1.5×) and jest 41 s vs 28–34 s (1.3×), both mostly
single-threaded. Possible: lower per-core speed or slower disk on `standard-4`.

### 7. CF run times are noisy (Confirmed, small sample)
Same check, same commit, three runs: rust-logq `docs-benches` 94 / 177 / 101 s, turbo-shop `e2e`
94 / 76 / 46 s, kt-ledger `integration-tests` 133 / 150 / 123 s. GHA's spread on the same work is
smaller (rust docs 155 / 124 s). One sample per cell is not enough to quote.

### Not the problem
- Orchestration and GitHub check writes: 1–2 s after the last runner. (Confirmed)
- Queueing: usually 1–3 s (once 18 s). GHA: 3–6 s. (Confirmed)

### Where we already win
- Whole-check caching: unchanged checks take 0.2 s (lint, typecheck, format, deps). On the hot run
  rust-logq finished in 115 s vs GHA's 148 s.
- Restoring a cached install beats reinstalling: expo-habits restore 14.7 s vs `npm ci` 17–29 s.

## btw, you might wanna

1. **Overlap the prefix** (signals 1, 2): start check containers and image pulls while install runs,
   fold `download code` into the install step, and don't save the repo as an output for small repos.
2. **Pre-pull images and ship more managed ones** (3): warm custom images on runner hosts; add managed
   images for current Node, Go, Rust, JDK and a "services" image with Postgres/Redis (CI-56).
3. **Mount instead of copy** (4): lazily mounted snapshots for big many-file inputs like
   `node_modules` and `target/` (CI-88 is about faster restores).
4. **Add `restore-keys` to the step cache** (5): fall back to the newest entry with a matching
   prefix for tool caches.
5. **Microbenchmark `standard-4`** (6): one single-thread CPU and one disk benchmark vs `ubuntu-latest`.
6. **Re-run with N=5** (7) before quoting any number, and redo go-taskq/py-feedhub with their Docker
   builds (they skipped them on CF, so CF numbers there are flattering).

## Update: repeated runs (Dec 4, `bench/`)
New commit touching one source file, warm caches, median of 3–5 runs per project (iteration 0 is a
warm-up): GHA 522 s vs CF 621 s, **1.19×**. Parity (±5 %) on cf-ticketing, rust-logq, turbo-shop,
py-feedhub, expo-habits; gap on kt-ledger (2.3×, GHA's Gradle build cache) and compose-chat
(1.3×). go-taskq excluded: the bench's touch broke gofmt on both systems. rust-logq's
`graceful_shutdown_persists_data_and_frees_port` test failed on CF 2 of 6 times, never on GHA.
So the 1.47× first-run gap is mostly cold setup (signals 1–3), not steady state.

## Update: plain step.runner() pipelines (Dec 4 evening, `bench/results.csv`)
Same bench (N=5, all 8 projects) after dropping the starter wrapper. New commit: GHA 597 s vs CF 710 s,
**1.19×**; rerun: 585 s vs 698 s, **1.19×**. Same ratio as with the wrapper (1.19× / 1.23×): the
wrapper's extra container was within noise, the gap is in the platform (signals 1–5). Biggest gaps:
kt-ledger 2.6× (Gradle build cache), compose-chat 1.2–1.4×. CF ahead on go-taskq (0.86×) and
turbo-shop's new-commit runs (0.58×, GHA had slow outliers). rust-logq's
`graceful_shutdown_persists_data_and_frees_port` is flaky on both systems (GHA 3/12, CF 2/12), not CF-only.
Wrapper-era data: `bench/results-wrapper.csv`.
