# GitHub Actions baseline (Dec 2026)

All 8 projects are green on `ubuntu-latest` at their current `main`. Full details: `reports/<project>.md`.

| project | LOC | pushes to green | what broke first | cold wall | warm wall |
|---|---|---|---|---|---|
| cf-ticketing | 9.5k | 1 | nothing | 49s | 38s |
| rust-logq | 11.4k | 3 | aarch64 cross build missing `libc6-dev-arm64-cross`; rust-cache key flapping across runner-image toolchain versions | 3m06s | 2m28s |
| turbo-shop | 14.0k | 1 | nothing | 1m21s | 1m03s* |
| go-taskq | 8.6k | 1 | nothing | 1m07s | 1m10s |
| py-feedhub | 7.9k | 2 | `astral-sh/setup-uv@v10` has no floating major tag | 1m23s | 59s |
| kt-ledger | 7.7k | 2 (0 red) | Spring `buildInfo` timestamp made test tasks uncacheable | 4m14s | 49s* |
| expo-habits | 10.9k | 2 (0 red) | nothing (action version bumps only) | 1m24s | 1m16s |
| compose-chat | 11.7k | 4 | real Linux bug: Go ns timestamps vs Postgres µs; setup-uv major tag | 2m31s | 1m14s |

\* Warm rerun on the same commit replays test results from the Turbo / Gradle build cache instead of running the tests.

# Cloudflare CI vs GitHub Actions (same SHA, standard-4 vs ubuntu-latest)

Pipelines: `cf-ci/<project>/src/pipeline.ts` (Dina's starter, checks prefixed `cf/`). Started manually
with `npm run ci -- --sha` (no push/PR triggers yet). Totals: instance queued → `finish cf/summary`.

| project | GHA cold / warm | CF cold / warm | CF deploys / runs to final | notes |
|---|---|---|---|---|
| cf-ticketing | 49s / 38s | 121s / 59s | 2 / 3 | custom image for Node 26 |
| rust-logq | 186s / 148s | 246s / 190s | 7 / 7 | cargo-chef deps steps; no prefix-restore cache |
| turbo-shop | 81s / 63s | 131s / 92s | — | Postgres baked into image; no turbo cache across runs |
| go-taskq | 67s / 70s | 112s / 72s | 3 / 5 | docker build skipped (no daemon tried) |
| py-feedhub | 83s / 59s | 91s / 91s | 5 / 9 | Postgres+Redis in image; docker build skipped |
| kt-ledger | 254s / 49s* | 254s / 166s* | — | dockerd started inside the step for Testcontainers + image build |
| expo-habits | 84s / 76s | 246s / 55s* | 3 / 3 | custom image for Node 26 |
| compose-chat | 151s / 74s | 193s / 102s* | 9 / 10 | dockerd in step; compose e2e works, no layer cache |

\* Warm numbers include whole checks reused from cache (no work done) on that system.

Common friction: custom images need an undocumented image-preparations API call (no wrangler command)
and the platform manifest digest rather than the one `docker push` prints; no service containers; no
cross-run tool caches (turbo, go-build, gradle, buildx) because the step cache is exact-key only; no
downloadable artifacts; `ci.install()` is Node-only. Details: `reports/<project>.md` → "Cloudflare CI".

Findings ticket: https://jira.cfdata.org/browse/CI-101

# Repeated runs (Dec 4, plain step.runner() pipelines, median of 5)

Summary and per-project numbers: `ANALYSIS.md` ("Current summary") and `bench/final-summary.txt`.
New commit: GHA 597 s vs CF 710 s (1.19×); rerun: 585 s vs 698 s (1.19×); without kt-ledger 1.02×.
The single-run tables above are superseded for everyday commits.
