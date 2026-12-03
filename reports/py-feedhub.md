# py-feedhub: final report

Project: `/Users/tomashobza/code/synthetics/projects/py-feedhub`. It is its own git repo on branch `main`, with 7 commits and nothing pushed.

## What it is

A backend for an RSS/Atom/JSON Feed aggregator and reader. It uses Python 3.13, managed with uv, plus FastAPI, async SQLAlchemy 2.1 with asyncpg, Alembic, Redis, and a typer CLI.

Modules under `src/feedhub/`:
- **api/**: the app factory, dependencies (JWT bearer auth, sessions, admin guard), and routers:
  - auth: register, token, me, password change
  - folders and tags CRUD
  - subscriptions: subscribe with feed discovery, rename, move, tag, refresh
  - entries: filters, keyset cursor pagination, read/star, bulk mark-read, counts
  - `/search`: ranked tsvector search with escaped `<mark>` headlines
  - OPML import/export, admin feed health and re-enable, `/health`
- **services/**:
  - `users`: argon2 hashing, login timing kept equal for unknown emails, rehash
  - `library`: subscriptions, folders, tags, unread counts
  - `entries`
  - `ingest`: sanitize, dedup by guid/link hash, `ON CONFLICT` upsert that only rewrites changed content
  - `opml_io`, `discovery` (`<link rel=alternate>`), `errors`
- **parsing/**:
  - RSS 2.0, RSS 1.0/RDF, Atom 1.0 (xhtml content, xml:base), JSON Feed 1.0/1.1
  - lenient RFC 822 / ISO 8601 date parsing
  - XML loaded through defusedxml; HTML named entities without a DTD are tolerated
- **sanitize.py**: nh3 allow-list. It makes URLs absolute, strips unsafe schemes and tracking pixels, and does text/excerpt extraction.
- **fetcher/**:
  - `http`: conditional GET with ETag/Last-Modified, hand-followed redirects that spot permanent moves, size cap, Retry-After and max-age, refuses redirects to private IPs
  - `backoff`: exponential, capped, jittered
  - `refresh`: handles 200, 304, 301/308 URL moves, 410 disable, and error counting
  - `queue`: custom reliable Redis queue using Lua dedup, `BLMOVE` claim/ack, per-feed locks, crash recovery
  - `scheduler`: `SKIP LOCKED` selection of due feeds with a lease, plus a Redis leader key
  - `worker`: a TaskGroup of the scheduler and N consumers, with graceful stop on signals
- **opml.py**, **urls.py** (normalization and SSRF guard), **models.py**, **config.py**, **cli.py** (create-user, refresh-feed, import-opml, export-opml, prune, worker, serve).
- **migrations/**: async Alembic env and the initial schema, with a real downgrade that also drops the enum.

**Tests:** 245 in total, coverage 96.45% against a 90% gate.
- Unit (163): parsers against fixture feeds, sanitizer, backoff, dates, URLs, JWT/argon2, OPML, HTTP via respx, discovery, ingest rows, cursors.
- API (48): the real app over ASGITransport against real Postgres, with a fake queue and respx for outbound HTTP.
- Integration (34): real Postgres and Redis. Covers refresh flows, the queue, scheduler and worker (including a full `run()` loop), the CLI, the app's own lifespan resources, a degraded health check, and a migration upgrade → downgrade → upgrade cycle plus a drift check.

**LOC:** `git ls-files | grep -v -E 'lock|\.lock$' | xargs wc -l | tail -1` gives **7859**. About 4.1k of that is source and about 3.2k is tests and fixtures; the rest is config and docs.

## Development commands (verified from `git clean -xfd` and `docker compose down -v`)

| Command | Result |
|---|---|
| `uv sync --locked` | pass |
| `docker compose up -d --wait postgres redis` (Postgres on 5435, Redis on 6380) | pass |
| `uv run alembic upgrade head` | pass |
| `uv run ruff check .` | pass |
| `uv run ruff format --check .` | pass |
| `uv run mypy` (strict over src, tests and migrations) | pass |
| `uv run pytest tests/unit` (no services; also passed with containers stopped) | 163 passed |
| `uv run pytest tests/api` (Postgres) | 48 passed; also passed after dropping `feedhub_test`, because the fixtures create it |
| `uv run pytest tests/integration` (Postgres + Redis) | 34 passed |
| `uv run pytest --cov --cov-report=term --cov-report=xml` | 245 passed, 96.45% |
| `uv run alembic check` | pass, no drift |
| `uv build` | pass (sdist and wheel) |
| `docker build -t py-feedhub .` | pass |

I also checked these by hand:
- `feedhub serve` answered `/health` and `/docs` correctly.
- `docker compose --profile app up` ran the migration container, then the API (registration worked over HTTP on port 9000) and the worker (logged that it started).

## Decisions

- I wrote my own Redis queue instead of using arq, which is in maintenance mode.
- I wrote the parsers myself rather than using feedparser; the spec asked for the parsing itself.
- Feed rows are shared between users, and read/star state is stored per user.
- Tags belong to subscriptions, not to entries.
- Entry listing uses a keyset cursor. `/search` uses offset paging because it is ordered by rank.
- Unsubscribing deletes read state but keeps starred entries, which stay visible.
- `mark-read` with an empty body is rejected; marking everything read needs an explicit `all: true`.
- Private and loopback hosts are blocked by default (`FEEDHUB_ALLOW_PRIVATE_NETWORKS`).
- The test DB is created by the fixtures, so CI does not need the compose init script.
- Coverage is configured with `concurrency = ["greenlet", "thread"]`; without it, coverage under-counts SQLAlchemy async code.
- `filterwarnings = error` is on.
- I rebuilt the git history into 7 logical commits before finishing. The tree is identical to the one I verified, and I re-ran the full suite on it.

## Unverified or shaky

- **SSRF check:** only literal IPs and `localhost` are checked. A DNS name that resolves to a private address still gets through; the code has a `shortcut:` comment saying so.
- **Permanent redirect onto an existing feed:** this is logged but the two feeds are not merged (also marked with a `shortcut:` comment).
- **JWTs are not revoked** when a user changes their password. There is no refresh-token flow.
- **Never run against live feeds.** All fetching in tests is mocked, so feeds with odd encodings or non-UTF-8 JSON are untested.
- **Built and run on macOS arm64 only.** Nothing was tested on Linux x86_64. The Dockerfile and compose setup are standard, so I expect them to work there.
- **Queue race:** `recover()` can, in a narrow window between a claim and the lock being taken, re-queue a feed that is in flight. The result is one extra fetch, which is harmless.

## What CI should run (not written)

- **lint** (no services): `uv sync --locked`, then `ruff check .`, `ruff format --check .`, `mypy`. Cache `~/.cache/uv` keyed on `uv.lock`, plus `.mypy_cache`.
- **unit** (no services): `uv run pytest tests/unit`. A matrix over Python 3.13 and 3.14 is optional (`uv python install`).
- **api**:
  - service: `postgres:17-alpine` with user/password/db `feedhub`, port mapped 5435:5432, or set `FEEDHUB_TEST_DATABASE_URL`
  - run `uv run pytest tests/api`
- **integration + coverage**:
  - services: Postgres as above plus `redis:7-alpine` (6380:6379, or set `FEEDHUB_TEST_REDIS_URL`)
  - run `uv run alembic upgrade head`, then `alembic check`, then `uv run pytest --cov --cov-report=xml`
  - upload `coverage.xml`
  - this one job could replace the separate api/integration jobs if fewer jobs are wanted
- **build**: `uv build` (keep `dist/` as an artifact), and `docker build` with buildx and a GHA layer cache (the Dockerfile uses cache mounts).
- Caches: the uv cache, the mypy cache, and Docker layers.

## CI

CI is green on `main` at commit `1308e4c`. There is one workflow, `.github/workflows/ci.yml`:
- **Triggers:** `push` to `main`, `pull_request` and `workflow_dispatch`.
- **Concurrency:** superseded PR runs are cancelled; pushes to `main` are never cancelled.
- **Permissions:** `contents: read`.
- **uv:** `UV_LOCKED=1`, so every `uv sync` and `uv run` checks that `uv.lock` is up to date.

### Jobs (they run in parallel)

- **lint** ("Lint, format, typecheck"): runs `ruff check` (GitHub annotation output), `ruff format --check` and `mypy --strict`. No services. Uses the setup-uv cache (keyed on `uv.lock`).
- **test** ("Tests (unit, API, integration)"):
  - Services: `postgres:17-alpine` on 5435 and `redis:7-alpine` on 6380, each with a health check. These are the same host ports as compose, so no extra env vars are needed. The test database is created by the fixtures.
  - Runs `alembic upgrade head`, then `alembic check` for model drift, then the full pytest suite with the 90% coverage gate.
  - Uploads `coverage.xml` and `junit.xml` as the `test-reports` artifact.
  - Uses the setup-uv cache.
  - I folded unit tests into this one job instead of a separate services-free job, because the coverage gate needs the whole suite.
- **build** ("Build package and image"):
  - Runs `uv build` and uploads the `dist` artifact.
  - Builds the Docker image with buildx and `docker/build-push-action` (`push: false`, `cache-from`/`cache-to: type=gha,mode=max`).
  - Uses the setup-uv cache and the GHA buildx layer cache.

### Onboarding friction log

It took 2 pushes to get green, 1 of which failed.

1. **Push 1 (`e9df3fb`), run 47117292837: failed.** All 3 jobs failed at "Set up job" with ``Unable to resolve action `astral-sh/setup-uv@v10`, unable to find version `v10` ``.
   - Cause: astral-sh/setup-uv does not publish floating major tags. Only full release tags like `v10.4.2` exist.
   - My other actions (`checkout@v7`, `upload-artifact@v7`, `setup-buildx-action@v4`, `build-push-action@v7`) do have major tags.
   - Fix: pin setup-uv to the commit SHA of `v10.4.2`, with a comment naming the version.
2. **Push 2 (`1308e4c`), run 47117425298: green on the first try.**

No project code or config needed changing for Linux x86_64 (the runner is ubuntu-26.04):
- the macOS-built `uv.lock` resolved fine;
- Python 3.13.18 was downloaded by uv;
- all 245 tests passed with 96.45% coverage;
- the Docker build worked.

### Timings

Run URL for both measurements: https://github.com/tomashobza/synth-py-feedhub/actions/runs/47117425298 (attempt 1 is the cold run, attempt 2 is the warm rerun on the same commit).

| Job | Cold (attempt 1) | Warm (attempt 2) |
|---|---|---|
| Lint, format, typecheck | 17 s | 20 s |
| Tests (unit, API, integration) | 47 s (pytest 26.6 s) | 53 s (pytest 26.4 s) |
| Build package and image | 78 s | 28 s |
| **Run wall time** (start → last job done) | **83 s** (13:36:11 → 13:37:34Z) | **59 s** (13:38:02 → 13:39:01Z) |

- On the warm run the uv cache hit in every job and every Docker layer was `CACHED`.
- The warm cache only pays off in the build job (78 s → 28 s). Lint and test are dominated by fixed costs, which are the same cold or warm:
  - starting the service containers;
  - downloading Python (about 1 s; uv fetches it in each job because it isn't cached);
  - pytest itself, about 26 s on both runs.
  - Their small increase on the warm run is runner noise.

### Flaky or unverified

- **Not exercised on a real PR:** the `pull_request` trigger and PR-run cancellation. They are standard syntax.
- **Worker test:** `test_run_until_stopped` waits on a real worker loop with a 15 s timeout. It passed in every run, locally and in CI, but it is the test most likely to be timing-sensitive on a slow runner.
- **Node deprecation warnings:** none showed up in the logs.
