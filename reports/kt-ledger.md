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

## Cloudflare CI

**Where:** the pipeline is `/Users/tomashobza/code/synthetics/cf-ci/kt-ledger/`. The Worker and
Workflow are both named `synth-kt-ledger-ci`, on account `8c27781009621cb0d142d841bd33a911`.
`/health` returned `"github":200`.

**What I changed:** only `src/pipeline.ts`. `src/index.ts`, `.github/` and the project repo are
untouched, so the project code is unchanged.

**Commit measured:** `005ee9bfeed76a6c5d7c2fa2bed2b52193665070`. This is the same SHA as the green
GitHub Actions run 47118620232.

### Pipeline shape

All the Gradle checks run on the `workflows/node` image (Debian trixie, x86_64) as root. They use
`standard-4` unless noted.

1. **`download code`** (template). It clones the commit into `repo/`.
2. **`cf/gradle-files`** (`standard-2`, not cached). It copies only the files that decide
   dependencies into `gradle-inputs/`:
   - `gradlew` and `gradle/` (wrapper and version catalog);
   - the settings and build scripts, `gradle.properties`, and `build-logic/`;
   - every `gradle.lockfile`.

   Its output hash depends only on those files, so the next step's cache survives ordinary code
   changes.
3. **`cf/gradle-deps`** (`cache: true`, `retries: 1`). This plays the role of the cached install,
   and of setup-gradle's cache.
   - It downloads Temurin 21.0.13.1 (a pinned URL, checked with sha256) into `jdk/`.
   - It runs `./gradlew --version` and the `dependencies` task for all three modules. That fetches
     the Gradle 9.9.3 distribution, the plugins, and every dependency into
     `GRADLE_USER_HOME=/workspace/.gradle-home`.
   - Its outputs are `jdk` and `gradle`.
4. Then four checks run in parallel. Each gets the inputs: repo, jdk and gradle home, and runs with
   `GRADLE_OPTS=-Dorg.gradle.daemon=false`.

| check | command | cache |
|---|---|---|
| `cf/static-checks` | `./gradlew detekt ktlintCheck classes testClasses integrationTestClasses` | `cache: true` (deterministic) |
| `cf/unit-tests` | `./gradlew test :ledger-domain:jacocoTestCoverageVerification` | `cache: true` (deterministic) |
| `cf/integration-tests` | install `docker.io` and `docker-cli` with apt, start `dockerd` inside the step, then `./gradlew integrationTest jacocoTestReport`. Testcontainers pulls `postgres:17-alpine` and ryuk from Docker Hub. | none, 20 min timeout. Not cached on purpose: it has concurrency tests and depends on a container daemon. |
| `cf/build` | `./gradlew :ledger-api:bootJar`, then apt `docker.io docker-cli docker-buildx`, start `dockerd`, then `docker build -t kt-ledger:ci .` (BuildKit) | none. Output: `jar` |

This is the same work as the 4 GitHub Actions jobs. I picked the JDK from a tarball over apt
`openjdk-21` because it matches GitHub Actions' Temurin and is fast: 199 MB in 1–2 s. It is also
cached together with the Gradle home.

I did not build a custom image with the JDK and Docker pre-installed. It would save roughly 15 s
of `apt-get` in two checks, at the cost of maintaining an image in the account registry. A team
might do that later.

### Onboarding friction log

The work took 9 `wrangler deploy`s and 9 runs before the measured pair. All debugging ran on the
older commit `eb28fd8`, so the `cf/probe` checks live there. That commit's Gradle files differ from
HEAD's, so the HEAD measurement started from a genuinely cold cache.

1. **Probe 1** (exploring the environment): a passing check shows only 15 log lines, which was too
   few. I switched the probe to `exit 3`, because a failing check shows 60 lines.
2. **Probe 2** found:
   - x86_64, Debian 13, 4 vCPU, 12.6 GB RAM, 19 GB disk, running as root;
   - no docker, java or psql in the image;
   - downloading the JDK took 2 s, and apt offers openjdk-21/25 and postgresql-17.
3. **Probe 3 ran the old code** even though the deploy had succeeded. The new version takes about
   2 minutes to reach runners, which is documented as "a few minutes". I waited 150 s after each
   later deploy.
4. **Probe 3, rerun:**
   - After `apt-get install docker.io`, **`dockerd` starts inside the runner**: overlay2, Seccomp 0,
     broad capabilities. It logs cgroup-controller errors that do no harm.
   - `buildah --isolation=chroot` also builds images.
5. **Probe 4:**
   - `docker run alpine` works.
   - `postgres:17-alpine` runs and answers `pg_isready` with a port mapping.
   - Pulls from Docker Hub work from inside the step.

   So Testcontainers needed no project change. That contradicts the brief's guess that there
   would be no Docker daemon.
6. **Pipeline v1 failed.** Both `cf/integration-tests` and `cf/build` failed with
   `docker: not found`. On trixie, `--no-install-recommends docker.io` does not pull in the CLI,
   which is a separate package. Fix: install `docker-cli` as well.

   The checks in that run were also unusually slow: static, unit and integration took about
   300 s, against about 95 s later. They had just restored a freshly written gradle-home output,
   about 0.6–0.8 GB. I could not reproduce it; later runs spent about 8–10 s restoring inputs.
   Treat it as observed variance.
7. **Debug run, to time the input restore:** it was green. A debug `exit $rc` in my timing wrapper
   accidentally skipped the docker build.
8. **Green run** with a real `docker build`. It used the legacy builder, because the
   `docker-buildx` plugin was missing.
9. **Added `docker-buildx`** so the build uses BuildKit, matching build-push-action. Green.

Then came the cold and warm runs on HEAD. Both were green on the first try.

### Platform gaps

These are things GitHub Actions did that Cloudflare CI did not do natively, and what I did
instead.

- **No `services:` and no host Docker daemon.** I worked around it by starting `dockerd` inside the
  step. It costs about 15–20 s for apt plus daemon start in each of 2 checks. It relies on the
  runner being root with no seccomp, which is not documented, so it may not stay that way.
- **No Docker layer cache.** GitHub Actions had `cache-from/to: type=gha`. On Cloudflare every
  build pulls `eclipse-temurin:21-jre-alpine` from Docker Hub again. Pulls are anonymous, so
  Docker Hub rate limits could bite at scale.
- **No artifact upload or download UI.** GitHub Actions uploads the coverage XML and the jar. On
  Cloudflare the jar is a step `output`, only reachable by later steps or the API. I kept no
  coverage output.
- **No Gradle build cache per task.** The equivalent is caching a whole check, keyed on the exact
  repo, jdk and gradle-home hashes.
  - The upside: a warm rerun skips static-checks and unit-tests entirely (0.4 s).
  - The downside: unlike the Gradle build cache, any code change invalidates everything; there is
    no reuse of unchanged modules. The build-logic plugin is also recompiled in every check,
    about 20 s each.
- **No setup action for Java or Gradle.** I wrote the extract-files, then deps, then restore
  pattern by hand; the template's `ci.install` only understands Node.
- **Logs:** a passing check keeps 15 lines and a failing one 60. The runner keeps the last 16 KiB.
  Diagnosing Gradle output this way is painful.
- **Deploy propagation lag:** about 2 min.
- **No push or PR trigger.** Runs start with `npm run ci`.

### Timings

**Cloudflare:**
- Per check = the `step.runner` duration, from the instance's step start and end.
- Total = from the instance being queued to the end of the `finish cf/summary` step.

**GitHub Actions:** times from the per-attempt jobs API. Total = from run start to the last job
finishing.

| check / job | CF cold (`cf_fcebc016…`) | CF warm (`cf_e6101566…`) | GHA cold (47117337051 #1) | GHA warm, same SHA (47118620232 #2) |
|---|---|---|---|---|
| download code | 6.2 s | 6.8 s | (checkout in each job) | – |
| gradle-files | 3.6 s | 4.6 s | – | – |
| gradle-deps (JDK, Gradle, dependencies) | 107.8 s | 0.4 s (cached) | (setup-java/gradle in each job) | – |
| static-checks | 97.2 s | 0.4 s (cached, no work) | 250 s | 20 s |
| unit-tests | 90.8 s | 0.4 s (cached, no work) | 143 s | 32 s |
| integration-tests | 132.7 s | 150.3 s | 180 s | 34 s (Gradle FROM-CACHE) |
| build (jar + image) | 94.4 s | 101.7 s | 183 s | 42 s |
| **total** | **254.4 s (4m14s)** | **166.0 s (2m46s)** | **4m14s** | **0m49s** |

For reference, GitHub Actions on the measured commit 005ee9b, attempt 1 (Gradle cache warm from
the previous commit), took 1m36s.

Links:
- CF cold: https://dash.cloudflare.com/8c27781009621cb0d142d841bd33a911/workers/workflows/synth-kt-ledger-ci/instance/cf_fcebc016f8724114deb635a0069bc99ae1c40e774956306c5a62e99e7c996bb3
- CF warm: https://dash.cloudflare.com/8c27781009621cb0d142d841bd33a911/workers/workflows/synth-kt-ledger-ci/instance/cf_e6101566ea016fa0819421689702b4e4d29184332b6f223fd7db644af900749d
- GHA: https://github.com/tomashobza/synth-kt-ledger/actions/runs/47117337051 and https://github.com/tomashobza/synth-kt-ledger/actions/runs/47118620232

**Reading the numbers:**
- **Cold, the totals tie.** Cloudflare spends about 118 s on serial setup (download, files, deps)
  before the parallel checks, but each check is faster: 91–133 s against 143–250 s on GitHub
  Actions.
- **Warm, GitHub Actions wins clearly.**
  - Cloudflare reuses static-checks and unit-tests entirely (no container runs). It still runs the
    uncached integration-tests and build in full, and apt plus Docker Hub pulls repeat every time.
  - GitHub Actions' warm run replays even the integration tests from the Gradle build cache.
  - So neither warm number means the tests ran again. Only Cloudflare's integration-tests and
    build did real work warm.

### Flaky or unverified

- **Variance:** the 300 s checks in debug run 6 (see the friction log) did not happen again.
- **Unverified:**
  - the PR path, because there is no trigger;
  - Docker Hub rate limiting;
  - whether in-step `dockerd` keeps working if the platform tightens the sandbox.
- `cf-ci/kt-ledger` is not committed anywhere. The meta repo was left as is.
