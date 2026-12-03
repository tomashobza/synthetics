# Synthetics: brief for project builders

We are building a corpus of **real, working, medium-to-large software projects**. Later we will add CI
(GitHub Actions first, then our own CI) and benchmark CI speed and onboarding friction. So the
projects must look and behave like something a real team would ship, not a toy or demo.

## Hard rules

- **Real and working.** Every feature you write must work and be tested. No stubs, no TODO-only
  modules, no fake tests (`expect(true)`), no placeholder pages.
- **Size.** Medium-large: roughly 5k–12k lines of handwritten source + tests (not counting
  lockfiles, generated code, or vendored files). Several modules/packages, a real domain model,
  real edge cases. Breadth of realistic structure matters more than raw line count.
- **Realistic tooling.** Lint, format check, typecheck (where the language has it), unit tests,
  integration tests, build. Use the mainstream tools for that ecosystem in 2026. Pin the toolchain
  (`.nvmrc`/`packageManager`, `rust-toolchain.toml`, `go.mod` toolchain, `.python-version`,
  Gradle wrapper, …). Commit lockfiles.
- **No CI yet.** Do NOT create `.github/` or any CI config. That is a later phase.
- **README.md** with: what it is, architecture overview, and a "Development" section listing the
  exact commands for setup, lint, format check, typecheck, test (unit / integration / e2e), and
  build, plus which external services each needs (Postgres, Redis, …). These commands are what CI
  will later run, so they must be correct.
- **Verify.** Before you finish, run every command from the README "Development" section from a
  clean state (`git clean -xfd` then setup) and make sure all pass. Report the actual results.
- **Git.** The project dir is its own git repo (`git init`, branch `main`). Make a handful of
  meaningful commits as you go (not one giant commit). Do NOT push, do NOT create GitHub repos.
  Add a sensible `.gitignore`. MIT LICENSE.
- **Local services.** Docker works (OrbStack). Use `docker compose` for dev services. Use ONLY the
  host ports assigned to your project (below) so parallel builders don't collide. Prefix
  container/compose project names with your project name. Never run `docker system prune` or touch
  other containers.
- **No secrets, no cloud accounts.** Everything must run fully locally. Mock external third-party
  APIs (payments, email) behind an interface with a fake implementation used in tests.
- Comments: only explain *why*, never restate code.

## Host port assignments

| project        | ports           |
|----------------|-----------------|
| cf-ticketing   | 8700–8799       |
| rust-logq      | 8800–8899       |
| turbo-shop     | 3100–3199, Postgres 5433 |
| go-taskq       | 8900–8999, Postgres 5434 |
| py-feedhub     | 9000–9099, Postgres 5435, Redis 6380 |
| kt-ledger      | 9100–9199, Postgres 5436 (Testcontainers may use random ports, fine) |
| expo-habits    | 8081–8089 (Metro / web) |
| compose-chat   | 9200–9299, Postgres 5437, Redis 6381 |

## Machine notes

- macOS arm64. node 26, pnpm 12, bun, cargo/rustc 1.99, go 1.27, uv 0.13 (use uv-managed Python
  3.12+; system python3 is 3.9, don't use it), Docker via OrbStack, wrangler 4.
- JDK 21: `export JAVA_HOME=/opt/homebrew/opt/openjdk@21 PATH=/opt/homebrew/opt/openjdk@21/bin:$PATH`.
  Gradle 9 is installed only to generate the wrapper; the project must use `./gradlew`.
- Projects will eventually run CI on Linux x86_64 (ubuntu GitHub runners), so avoid macOS-only
  assumptions.

## Final report (reply to the orchestrator)

Short: what you built (modules), LOC (`git ls-files | grep -v -E 'lock|\.lock$' | xargs wc -l | tail -1`),
the Development commands and their verified pass/fail, commit count, and anything unverified or
shaky. Also list what a realistic CI for this project would run (jobs, services, caches, matrix),
but do not write it.
