# kt-ledger: final report

**Location:** `/Users/tomashobza/code/synthetics/projects/kt-ledger`. It is its own git repo on
branch `main` with 7 commits and a clean tree. Nothing has been pushed.

## What was built

A double-entry accounting ledger service. Stack: Kotlin 2.5.0, Spring Boot 3.5.16, JDK 21
toolchain, and the Gradle 9.9.3 wrapper. The build is multi-module, uses a version catalog, and has
Gradle dependency lockfiles.

- **`build-logic`** (included build): convention plugins.
  - `ledger.kotlin-conventions` sets up Kotlin/JVM 21, ktlint 1.8 (Gradle plugin 14.2), detekt
    1.23.8, JaCoCo 0.8.16, JUnit 5 with kotest assertions and mockk, and dependency locking.
  - `ledger.integration-test` adds an `integrationTest` JVM test suite with Testcontainers, and
    `check` depends on it.
- **`ledger-domain`** (pure Kotlin, 92 unit tests, about 97 % line coverage; `check` enforces at
  least 90 %):
  - `Money`: BigDecimal at the currency's minor-unit scale, HALF_EVEN rounding, largest-remainder
    allocation.
  - Accounts: 5 types with their normal side, code validation, hierarchy and cycle rules,
    close/reopen.
  - `FxRateBook`: lookup by effective date, inverse pairs, triangulation through the functional
    currency, optional staleness limit.
  - `JournalEntryFactory`: balancing in each currency or in the functional currency, with a capped
    rounding residual absorbed into one line.
  - Reversals, balances as of a date, trial balance, account statements.
  - `PeriodRules`: months close in order, only after they end, and only the latest closed month can
    be reopened.
  - `ClosingEntryGenerator`: moves income and expense into retained earnings at historic
    functional values, including the case where the FX residue has the opposite sign.
- **`ledger-persistence`** (Spring JDBC `JdbcClient` + Flyway V1/V2 on Postgres 17, 35
  Testcontainers integration tests):
  - Repositories and transactional services.
  - Optimistic locking through a `version` column.
  - Idempotency keys, serialised with an advisory lock and checked against a SHA-256 hash of the
    request.
  - Row and advisory locks so a posting cannot race an account close or a period close.
  - Each entry can be reversed only once (enforced by a UNIQUE constraint).
  - All-or-nothing chart-of-accounts import.
- **`ledger-api`** (Spring Web, 45 WebMvc/unit tests and 9 end-to-end HTTP tests against the full
  app with Testcontainers):
  - REST endpoints for accounts (including CSV import), journal entries (with `Idempotency-Key`),
    reversals, FX rates and quotes, periods, balances, statements and trial balance.
  - CSV exports for the trial balance, the journal and statements, guarded against CSV formula
    injection.
  - Validation, RFC 9457 problem+json errors, ETag/If-Match, springdoc OpenAPI, Actuator
    health/readiness, and a boot jar (`kt-ledger.jar`).
- Also included: `compose.yaml` (project `kt-ledger`, Postgres on host port 5436, app on 9100
  under profile `app`), a `Dockerfile` that uses the boot jar with layered extract, README, MIT
  LICENSE, `.gitignore`, and `.editorconfig`.

**LOC:** `git ls-files | grep -v -E 'lock|\.lock$' | xargs wc -l` gives **7665**. Of that, 6370
lines are Kotlin.

## Development commands

All verified after `git clean -xfd`. Every command was run in sequence and passed (rc=0). A final
`./gradlew build --rerun-tasks --no-build-cache` also passed, and `integrationTest --rerun` passed
4 times in a row with no flakes.

| command | result |
|---|---|
| `./gradlew help` (setup) | pass |
| `./gradlew detekt` (lint) | pass |
| `./gradlew ktlintCheck` (format check) | pass |
| `./gradlew classes testClasses integrationTestClasses` (typecheck) | pass |
| `./gradlew test` (unit, 137 tests) | pass |
| `./gradlew integrationTest` (44 tests, needs Docker) | pass |
| `./gradlew :ledger-api:integrationTest` (e2e HTTP) | pass |
| `./gradlew jacocoTestReport` | pass |
| `./gradlew check` | pass |
| `./gradlew build` (boot jar) | pass |
| `./gradlew :ledger-api:bootJar && docker build -t kt-ledger:local .` | pass |

I also checked by hand that `./gradlew :ledger-api:bootRun` against compose Postgres and the
Docker image (`compose --profile app`) both start and answer `/actuator/health`, `/v3/api-docs`,
and account and trial-balance calls. Compose has been torn down (`down -v`).

## Decisions and shaky or unverified points

- **Spring Boot 3.5.16, not 4.x.** The spec says "Spring Boot 3 (latest stable)", and 4.2 is the
  newest overall. springdoc is 2.8.17 and springmockk 4.0.2, which are the Boot 3 lines.
- **detekt 1.23.8** is the latest stable release; 2.0 is still alpha. Its embedded Kotlin compiler
  is pinned away from the project's Kotlin version in the convention plugin. It runs without type
  resolution.
- **Machine-specific environment, kept out of the repo.**
  - Cloudflare WARP intercepts TLS, so Gradle needed `JAVA_TOOL_OPTIONS` pointing at a truststore
    I built at `~/.local/share/cloudflare-warp-certs/kt-ledger-java-truststore.p12`.
  - OrbStack does not create `/var/run/docker.sock`, so the tests ran with
    `DOCKER_HOST=unix://$HOME/.orbstack/run/docker.sock` and
    `TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=/var/run/docker.sock`.
  - Neither is in the build. On a Linux runner with `/var/run/docker.sock`, nothing extra should be
    needed, but I have **not run it on Linux x86_64**.
- The local Gradle build cache is enabled (`org.gradle.caching=true`). `git clean` does not clear
  it, which is why I also ran `--rerun-tasks --no-build-cache` to confirm.
- **CHECK constraints are used in SQL.** There are no down migrations, because Flyway undo is a
  paid feature.
- A rounding residual in multi-currency entries goes to the largest line rather than to a
  dedicated FX-rounding account.
- **Known limits (shortcuts):**
  - Statements are capped at 10k entries.
  - The journal CSV export pages through entries, and each page is its own read transaction, so a
    very long export is not one consistent snapshot.
  - `ClosingEntryGenerator` returns no entry in a pathological single-line case (a native-only
    residue with zero functional value).
- Version conflicts return 409 (not 412). Domain rule violations return 422.

## Realistic CI (not written)

- **Runner and environment:** `ubuntu-latest`, `actions/setup-java` with Temurin 21, and
  `gradle/actions/setup-gradle`. That action caches `~/.gradle/caches` and `~/.gradle/wrapper` and
  validates the wrapper; the configuration cache can be used too.
- **Jobs:**
  1. `lint`: `./gradlew detekt ktlintCheck`. Fast, no services.
  2. `typecheck`: `./gradlew classes testClasses integrationTestClasses`.
  3. `unit`: `./gradlew test jacocoTestReport`. Upload the JUnit XML and JaCoCo reports.
  4. `integration`: `./gradlew integrationTest`. Needs Docker, which ubuntu runners have.
     Testcontainers pulls `postgres:17-alpine` and `testcontainers/ryuk`, so cache or pre-pull
     those images. It could be split per module (`:ledger-persistence:integrationTest`,
     `:ledger-api:integrationTest`) as a matrix.
  5. `build`: `./gradlew build -x check` or `bootJar`, upload `kt-ledger.jar`, then
     `docker build`. Optionally smoke-test the image against a Postgres service container on
     `/actuator/health`.
- **Matrix:** one JDK (21) is enough. Optionally add a JDK 25 job and arm64 runners. Ordering:
  lint/typecheck, then unit and integration in parallel, then build.
- **Caches:** Gradle user home (dependencies plus the build cache keyed on `*.gradle.kts`,
  `libs.versions.toml` and `gradle.lockfile`), Docker layers for the image, and Testcontainers
  images.

## CI

The workflow is `.github/workflows/ci.yml`, named "CI".

- **Triggers:** `push` to `main`, `pull_request`, and `workflow_dispatch`.
- **Concurrency:** grouped by workflow and ref; superseded runs are cancelled only for PRs.
- **Permissions:** `permissions: contents: read`.
- **Every job:** runs on `ubuntu-latest` and uses checkout@v7, setup-java@v6 (Temurin 21) and
  `gradle/actions/setup-gradle@v6`. setup-gradle caches the Gradle user home, the wrapper, the
  dependencies and the Gradle build cache. Caches are written on `main` and only read on PRs.

The four jobs run in parallel:

| job | what it runs | services | uploads | other caches |
|---|---|---|---|---|
| **Lint, format & compile** | `./gradlew detekt ktlintCheck classes testClasses integrationTestClasses` | none | detekt reports, only on failure | none |
| **Unit tests** | `./gradlew test :ledger-domain:jacocoTestCoverageVerification` (137 tests plus the 90 % domain coverage gate) | none | test reports, only on failure | none |
| **Integration & e2e tests** | `./gradlew integrationTest jacocoTestReport`: the persistence integration tests and the HTTP end-to-end tests against the full app | none declared; Testcontainers starts `postgres:17-alpine` on the runner's Docker daemon | JaCoCo XML coverage always, test reports on failure | none |
| **Boot jar & Docker image** | `./gradlew :ledger-api:bootJar`, then buildx and `docker/build-push-action@v7` with `push: false` | none | `kt-ledger.jar` (kept 7 days) | Docker layers via `cache-from/to: type=gha, mode=max` |

I used Testcontainers instead of a `services:` Postgres because that is how the project's tests
already get their database. Both approaches work the same way on the runner.

### Onboarding friction log

- **Push 1** (`Add GitHub Actions CI`): green on the first attempt. Testcontainers found
  `/var/run/docker.sock` on the runner without any configuration. The macOS-only workarounds from
  phase 1 (the WARP truststore and `DOCKER_HOST` for OrbStack) were not needed on Linux. Nothing
  broke on Linux.
- **Push 2** (a fix found while measuring, not a CI failure):
  - **Problem:** in the warm rerun of push 1, `:ledger-api:test` and `:ledger-api:integrationTest`
    ran again instead of coming from the Gradle build cache. Spring Boot's
    `buildInfo()` writes a build timestamp into `build-info.properties`. That changes the runtime
    classpath on every build, so the test tasks never match a cache entry.
  - **Fix:** a separate project commit (`Drop build time from build-info so ledger-api tests are
    cacheable`) that sets `excludes.set(setOf("time"))` on `buildInfo`. After it, the warm rerun
    serves every test task FROM-CACHE.

That is 2 pushes in total, with 0 red runs.

### Timings

Times come from the per-attempt jobs API, `gh api …/runs/<id>/attempts/<n>/jobs`. "Total" means
from run start to the last job finishing; the jobs run in parallel.

**Run 47117337051** (commit "Add GitHub Actions CI"): https://github.com/tomashobza/synth-kt-ledger/actions/runs/47117337051

| job | cold (attempt 1, empty cache) | warm rerun (attempt 2) |
|---|---|---|
| Lint, format & compile | 250s | 42s |
| Unit tests | 143s | 66s |
| Integration & e2e | 180s | 81s (ledger-api tests re-ran: the build-info timestamp problem) |
| Boot jar & Docker image | 183s | 63s |
| **Total wall time** | **4m14s** | **1m28s** |

**Run 47118620232** (commit with the build-info fix; the cache was already warm from the previous
run): https://github.com/tomashobza/synth-kt-ledger/actions/runs/47118620232

| job | attempt 1 (new commit) | warm rerun (attempt 2) |
|---|---|---|
| Lint, format & compile | 43s | 20s |
| Unit tests | 50s | 32s |
| Integration & e2e | 79s | 34s (every test task FROM-CACHE) |
| Boot jar & Docker image | 92s | 42s |
| **Total wall time** | **1m36s** | **0m49s** |

The most representative numbers are:

- **Cold:** 4m14s, from run 47117337051 attempt 1.
- **Warm, same commit:** 0m49s, from run 47118620232 attempt 2.

### Caveats

- **Cached tests do not re-execute.** Warm reruns get their speed mostly from the Gradle build
  cache replaying test results (FROM-CACHE). That only happens when inputs are identical, which is
  normal Gradle behaviour, but it means a warm run on the same commit does not actually run the
  tests again.
- **Configuration cache is not persisted in CI.** setup-gradle needs an encryption-key secret for
  that, and the brief forbids secrets, so it stays local-only.
- **No flakes seen.** The concurrency integration tests (idempotency race, close vs. posting race)
  passed on all 4 CI attempts and on 4 local reruns.
- **Not verified:**
  - the PR-trigger path, because no PR was opened;
  - that concurrency actually cancels superseded PR runs.
