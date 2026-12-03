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
