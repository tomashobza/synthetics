# go-taskq: final report

**Status:** done. Every README Development command passes from a clean checkout (`git clean -xfd` plus a fresh Postgres volume).

Location: `/Users/tomashobza/code/synthetics/projects/go-taskq`. It is its own git repo on branch `main`, with 6 commits and nothing pushed.

## What was built

go-taskq is a job queue service in Go 1.27.4 (pinned with `toolchain go1.27.4`). It stores jobs in Postgres through pgx v5.

- **`pkg/taskq`**: shared domain types: jobs, states, enqueue and cron requests, validation and sentinel errors.
- **`internal/store`**: all SQL.
  - Enqueue dedups on a unique key through a partial unique index, which only covers pending and running jobs.
  - Dequeue uses `FOR UPDATE SKIP LOCKED`, ordered by priority, then `run_at`, then id.
  - Heartbeats extend leases. Complete and fail only apply while the lease (job id, worker id, attempt) is still current.
  - Retry with backoff, dead-letter state, per-job error history capped at 20 entries.
  - Expired-lease reclaim, retention pruning, retry of dead jobs, queue stats, pause and resume, and cron rows.
- **`internal/db`**: pool setup and embedded SQL migrations (up and down). The migrator holds a per-schema advisory lock.
- **`pkg/worker`**: the worker runtime library.
  - Handlers are registered by job kind, with concurrency set per queue.
  - Graceful shutdown with a grace period, then a hard cancel.
  - A job's context is cancelled when it is cancelled through the API, loses its lease, or keeps failing to heartbeat.
  - Per-attempt timeout, panic recovery, `Permanent` and `RetryAfter` error wrappers, and Prometheus metrics.
- **`pkg/backoff`**: exponential backoff with jitter. **`pkg/client`**: Go client for the HTTP API.
- **`internal/api`**: the HTTP API on stdlib `net/http` routing.
  - Jobs: enqueue, get, list (filters and cursor pagination), cancel and retry.
  - Queues: stats, pause and resume. Cron schedules: full CRUD.
  - Health and readiness endpoints, optional bearer token, panic recovery, metrics labelled by route.
- **`internal/cron`**: the cron scheduler. One leader at a time through `pg_try_advisory_lock` on a dedicated connection.
  - Missed runs fire only once.
  - A run is skipped while the previous one is still active.
  - A schedule whose spec stops parsing gets disabled.
- **`internal/maintenance`**: background loop that reclaims expired leases and prunes old finished jobs, in batches.
- **`internal/metrics`**, **`internal/config`**, **`internal/logging`**:
  - Prometheus metrics, including a queue-depth collector that reads the DB at scrape time.
  - Flags that fall back to environment variables.
  - slog logging in JSON or text.
- **`internal/examples`**: example job handlers.
  - `webhook.deliver`: HMAC-signed, uses the job id as the delivery id, retries 5xx, 408 and 429 (honouring Retry-After), treats other 4xx as permanent.
  - `cpu.primes` (a prime sieve) and `cpu.hashchain` (repeated SHA-256). Both check for cancellation while running.
- **`internal/fakehook`**: a fake webhook receiver that verifies signatures, can fail on purpose and records deliveries.
- **`internal/cli`**: the `taskqctl` implementation.
- **Binaries**: `cmd/taskq-server` (serve, plus `migrate up|down [n]|status`), `cmd/taskq-worker`, `cmd/taskqctl`, `cmd/fakehook`.
- **Docker**: a multi-stage `Dockerfile` (golang:1.27.4-alpine, then distroless static nonroot; 63.6 MB unpacked with all four binaries).
  - `compose.yaml` runs Postgres on host port 5434, the server on 8900, fakehook on 8901 and worker metrics on 8902.
  - Containers are named `go-taskq-*`.
- **Tooling**: `Makefile`, `.golangci.yml` (golangci-lint v2 config), README, MIT LICENSE and `.gitignore`. There is no CI config.

**Tests:** 28 test files in total.
- **Unit tests:** use fakes and stubs, no database needed.
- **Integration tests:** run against real Postgres and are skipped unless `TASKQ_TEST_DATABASE_URL` is set. Each test gets its own schema.
- **Concurrency tests proving no double delivery:**
  - 12 consumers race over 1,500 jobs.
  - 4 real workers process 600 jobs, some of which fail once and retry.
  - Concurrent enqueues on the same unique key, concurrent reclaim, and concurrent migrations.
- **Other integration coverage:** cron leader election and failover, a worker that "crashes" and has its jobs reclaimed, and cancelling a job while it runs.
- **e2e:** `test/e2e` builds the real binaries and runs server, worker, fakehook and taskqctl as separate processes. It covers signed webhooks, dead-lettering, CPU jobs, cron through the CLI, worker metrics and SIGTERM shutdown.

## LOC

`git ls-files | grep -v -E 'lock|\.lock$' | xargs wc -l | tail -1` gives **8646** (8593 without `go.sum`). About 4,000 lines are source and 3,900 are tests.

## Development commands (verified from a clean state)

| Command | Result |
|---|---|
| `make setup` (go mod download, golangci-lint v2.15.0 into `./bin`) | pass |
| `make db-up` (`docker compose up -d --wait postgres`) | pass |
| `make lint` | pass, 0 issues |
| `make fmt-check` | pass |
| `make vet` | pass |
| `make test-unit` (race, DB URL unset) | pass; the DB tests skip |
| `make test-integration` (race, Postgres) | pass |
| `make test-e2e` | pass (about 7 s) |
| `make build` | pass |
| `make docker-build` | pass (see the proxy note below) |
| `make db-down` | pass |

I also ran these:
- The full compose stack, with a webhook, a primes job and a cron job sent through `taskqctl`. Everything was delivered and processed, and stopping the containers shut down cleanly.
- `-count=3` race runs of the timing-sensitive packages, all passing. Flakiness has not been tested beyond that.

## Decisions

- **Retries stay in `pending`.** A retrying job goes back to `pending` with a future `run_at`; there is no separate "retrying" state.
- **Unknown job kind:** retried, not killed, because during a rolling deploy another worker may have the handler.
- **Leases:** a lease that expires counts as a used attempt.
- **Graceful shutdown:** a job interrupted by shutdown is retried immediately.
- **Cron:** schedules are stored in the DB and managed through the API or CLI, and times are always UTC.
- **Image tag:** compose runs the prebuilt `go-taskq:dev` image and has no `build:` section, so you need `make docker-build` first.
- **Proxy workaround:** the Dockerfile accepts an optional `ca` build secret for networks that intercept TLS. Builds without the secret are unaffected.
- **Lint tool:** golangci-lint is installed with `go install` at a pinned version rather than added to `go.mod` as a tool dependency.

## Unverified or shaky

- **Docker build on this machine:** WARP intercepts TLS here, so an uncached `docker build` only works with `--secret id=ca,src=$SSL_CERT_FILE`. The plain `make docker-build` passed only because the module-download layer was already cached. On a normal network the plain command should work, but I couldn't test that here.
- **Linux/amd64:** never run; everything was tested on macOS arm64. Nothing in the code is macOS-specific.
- **Timing-based tests:** the worker tests depend on timing (50 ms heartbeats, 300 ms leases). They were stable locally but could be slower on busy CI runners.

## A realistic CI (not written)

- **Jobs:**
  - `lint`: golangci-lint, `gofmt -l`, `go vet`, and `go mod tidy -diff`.
  - `unit`: `make test-unit`, with race detection and no services.
  - `integration`: a `postgres:17-alpine` service container with a health check, `TASKQ_TEST_DATABASE_URL` set, then `make test-integration`.
  - `e2e`: the same Postgres service, then `make test-e2e`.
  - `build`: `make build`, with the binaries uploaded as artifacts.
  - `docker`: buildx build with the GHA cache backend, plus a smoke test that runs `taskq-server -h` in the image.
- **Caches:** the Go module cache (`~/go/pkg/mod`) and build cache (`~/.cache/go-build`), keyed on `go.sum` (setup-go's `cache: true` handles this). Also cache the golangci-lint binary and `~/.cache/golangci-lint`, and Docker layers.
- **Matrix:** optionally Postgres 15, 16 and 17 for integration; Go is pinned to 1.27.4 by the toolchain line. An optional `ubuntu-24.04-arm` runner for the race tests.
- **Ordering:** lint, unit and build run in parallel. Integration and e2e can run in parallel too, since each test uses its own schema.

## CI

**Status:** green on the first push (1 push, 0 failed attempts).

Workflow file: `.github/workflows/ci.yml`.
- **Triggers:** `push` to `main`, `pull_request` and `workflow_dispatch`.
- **Concurrency:** a new push cancels the older PR run; `main` runs are never cancelled.
- **Permissions:** `contents: read`.
- **Pinned versions:** the Go version comes from `go.mod` through `setup-go`, which picked up the toolchain line and installed go1.27.4 on linux/amd64.

| Job | What it runs | Services | Caches |
|---|---|---|---|
| `lint` | `go mod tidy -diff`, `make fmt-check`, `make vet`, then the golangci-lint action (v9) with lint v2.15.0 | none | setup-go (module and build cache); golangci-lint's own analysis cache |
| `unit + integration tests` | `make test-integration` (`go test -race -count=1` on every package except e2e, with the Postgres URL set, so the DB tests run) | `postgres:17-alpine` with a health check | setup-go |
| `e2e` | `make test-e2e` (builds the binaries and runs server, worker, fakehook and taskqctl as processes) | `postgres:17-alpine` | setup-go |
| `build` | `make build` | none | setup-go |
| `docker` | buildx + build-push-action (`load: true`), then a smoke test that runs `taskqctl help` in the image | none | buildx GHA cache (`type=gha,mode=max`) |

There is no separate unit-only job. The integration job already runs every unit test with race detection, so a second job would only repeat them. There is no matrix: this is one service binary with a pinned Go version and no supported-version range. Nothing is uploaded as an artifact, because there are no consumers yet; on failure the e2e test prints each process's output into the job log.

### Onboarding friction log

- **Pushes to green:** 1. There were no failed attempts, and the project code needed no Linux fixes.
- **Proxy workaround:** the WARP/TLS problem from phase 1 does not happen on GitHub runners. The optional `ca` build secret is simply absent there and the build works without it.
- **Things I checked so the green result is real:**
  - The Postgres-gated tests actually ran rather than skipping (`internal/store` took 8.9 s against the service DB).
  - The e2e test passed: `TestEndToEnd` took 8.0 s.
  - The image smoke test printed the CLI usage.

### Timings

Both runs are attempts of the same run on the same commit: https://github.com/tomashobza/synth-go-taskq/actions/runs/47117383061. Attempt 1 had a cold cache; attempt 2 was triggered with `gh run rerun` and had a warm one.

| Job | Cold (attempt 1) | Warm (attempt 2) |
|---|---|---|
| lint | 43 s | 38 s |
| unit + integration tests | 62 s | 64 s |
| e2e | 46 s | 40 s |
| build | 28 s | 10 s |
| docker | 59 s | 21 s |
| **Run wall time** | **67 s** | **70 s** |

Wall times come from the run-attempt `run_started_at`/`updated_at` fields. Per-job times come from the attempt jobs API (`gh run view --json jobs` only shows the latest attempt).

Total wall time didn't improve on the warm run, because it is set by the test job, and the test job gets no benefit from the cache:
- All five jobs share one setup-go cache key (OS, Go version, `go.sum` hash). The first job to finish saves it, which in this run was `build`, a non-race `go build`.
- So the warm test job restores the module cache but must still compile everything with race instrumentation.
- The remaining time is the race tests themselves.
- A team could fix this with a separate `actions/cache` key for the race build cache. I didn't add it because a 60-second wall time doesn't justify the extra configuration.

Where the warm cache did help: `build` went from 28 s to 10 s and `docker` from 59 s to 21 s.

### Flaky or unverified

- **Flakiness:** only two runs so far, so flakiness is unmeasured. The timing-sensitive worker tests (50 ms heartbeats, 300 ms leases) passed on both.
- **Concurrency setting:** cancelling an older PR run has not been exercised, because no PR was opened.
- **Cache key:** the shared cache key described above is a known inefficiency, not a failure.
