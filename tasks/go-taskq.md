Build project `go-taskq` at /Users/tomashobza/code/synthetics/projects/go-taskq (its own git repo).

Spec: a Postgres-backed distributed job queue service in Go (toolchain pinned in go.mod).
- HTTP API (stdlib routing or chi): enqueue (queue, payload, priority, run_at, unique key dedup, max attempts), get/cancel/list jobs, queue stats, pause/resume queues.
- Postgres via pgx: `FOR UPDATE SKIP LOCKED` dequeue, leases with heartbeats and expired-lease reclaim, retries with exponential backoff + jitter, dead-letter state, embedded SQL migrations.
- Worker runtime library (`pkg/worker`): register handlers, per-queue concurrency, graceful shutdown, context cancellation, panic recovery.
- Cron scheduler for periodic jobs with leader election via Postgres advisory lock.
- Prometheus metrics endpoint, slog structured logging, config via env/flags.
- `cmd/taskq-server`, `cmd/taskq-worker` (example handlers, e.g. webhook delivery to a fake HTTP target, some CPU-bound work), `cmd/taskqctl` CLI.
- Multi-stage Dockerfile producing a small image; docker compose for dev (Postgres on host 5434).
- Tests: unit tests, integration tests against real Postgres (gated by env var like TASKQ_TEST_DATABASE_URL, skipped otherwise), concurrency tests proving no double delivery, `go test -race ./...`. golangci-lint with a .golangci.yml (install locally via brew or go install) passing; gofmt/go vet. `docker build` must succeed.
