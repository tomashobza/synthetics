# Synthetics phase 2: GitHub Actions CI

Your project is now pushed to `github.com/tomashobza/synth-<project>` (public, remote `origin`,
push over SSH works, `gh` CLI is authenticated). Now give it the CI a competent team would really
write for this project, and get it green on GitHub.

## Rules

- **Realistic, not a feature tour.** Only the jobs and steps this project genuinely needs: lint,
  format, typecheck, tests (unit / integration / e2e with the services they need), build, Docker
  image build where the project ships one. Don't add steps just to exercise a CI feature.
  Use a matrix only where a real team would (e.g. a Rust/CLI cross-target build, a version
  matrix for a library) — not by default.
- Idiomatic GitHub Actions in 2026: triggers `push` to `main` + `pull_request`;
  `concurrency` that cancels superseded PR runs; minimal `permissions`; official/setup actions
  with their built-in caching (`actions/setup-node` cache, `Swatinem/rust-cache`,
  `astral-sh/setup-uv`, `gradle/actions/setup-gradle`, `actions/setup-go`, buildx + GHA cache,
  Playwright browser cache, turbo cache, …); `services:` containers for Postgres/Redis where
  that's the natural fit; upload test reports/coverage/build artifacts only where useful.
  Split into parallel jobs the way a team would to keep wall time down, but don't over-split.
- No deploy steps, no secrets, no third-party paid services. (cf-ticketing: no `wrangler deploy`;
  the dry-run build is the ceiling.)
- Runners: `ubuntu-latest` (x86_64). If something genuinely breaks on Linux, fix the project
  code/config properly in a separate commit — that's real onboarding data, record it.
- Iterate until the default branch run is fully green. Use `gh run watch` / `gh run view --log-failed`.
- Then measure: once green, trigger one more run on the same commit
  (`gh run rerun <id>` or `workflow_dispatch` — add `workflow_dispatch` to triggers) so we have a
  warm-cache number too.

## Report

When done, append a `## CI` section to `/Users/tomashobza/code/synthetics/.agent-results/<project>.md` with:
- the workflow file(s) and jobs (one line each: what it runs, services, caches)
- **onboarding friction log**: every failed attempt before green, what broke, and the fix
  (this is benchmark data, be precise and honest), and how many pushes it took
- **timings** from `gh run view --json jobs`: per-job and total wall time for the first green
  run (cold cache) and the warm rerun, plus the run URLs
- anything flaky or unverified

Then, as the very LAST step, create the file `/Users/tomashobza/code/synthetics/.agent-results/<project>.ci-done`.
