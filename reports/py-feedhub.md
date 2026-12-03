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

## Cloudflare CI

Cloudflare CI is green on the same commit as the green GitHub Actions run, `1308e4cb6c7c5547990e92fa1b05bdbdc3355bb3`.

Files:
- The pipeline is `cf-ci/py-feedhub/src/pipeline.ts`.
- The runner image is in `cf-ci/py-feedhub/image/`: a `Dockerfile`, a `start-services` script, and `push.sh`, which builds, pushes and prepares the image.
- Worker and Workflow are both named `synth-py-feedhub-ci`.

I did not change `src/index.ts`. I did import the starter's `cloneCommand` from `./github` and call `ci.step.runner` directly for the download step. The reason: `ci.install()` and its deps-only cache only work for Node projects, and `ci.source()` gives no way to copy the Python install files aside.

### Pipeline shape

All checks run on `standard-4`.

| Step | Command | Image | Cache |
|---|---|---|---|
| download code (plain runner, not a check) | shallow git fetch of the SHA into `repo/`; copies `pyproject.toml`, `uv.lock`, `.python-version` into `deps/` | `workflows/node` | none |
| `cf/install` | `uv sync --no-install-project` in `deps/`, saving the venv at `/workspace/venv` as an output | custom `py-feedhub-ci` | `cache: true`, so it is reused until the 3 install files change (the image is part of the key); 2 retries |
| `cf/lint` | `uv sync && uv run ruff check . && uv run ruff format --check . && uv run mypy` | custom | `cache: true`, since the result is fully determined by the code plus the venv |
| `cf/test` | `start-services` (Postgres 17 on 5435, Redis on 6380, inside the step's own container), then `uv sync`, `alembic upgrade head`, `alembic check`, and `pytest --cov --cov-report=xml --junitxml=junit.xml`. Outputs: `coverage.xml`, `junit.xml` | custom | none (tests use services and timing) |
| `cf/build` | `uv build`, with `dist/` as an output | custom | none (the build backend `hatchling` is not pinned) |
| `cf/image` | `ci.skip()`: there is no Docker daemon | – | – |

- The lint, test and build checks run in parallel after install, which mirrors the 3 parallel GitHub Actions jobs.
- All steps share the env `UV_PROJECT_ENVIRONMENT=/workspace/venv`, `UV_PYTHON_DOWNLOADS=never`, `UV_LINK_MODE=copy` and `UV_LOCKED=1`.
  - The venv lives at a fixed absolute path because its entry-point shebangs point into it.
  - Python downloads are disabled so the venv always uses the image's Python, which is present in every container.

### Onboarding friction log

The total effort was 5 deploys, 9 runs (3 failed), and 2 image pushes. The Access `/health` check returned `"github":200` on the first try.

1. **Deploy 1, run 1 (`cf_bb7f69d5…`): a probe, which passed.** I used it to check what `workflows/python` actually contains:
   - Debian 13, Python 3.13.5 at `/usr/bin`, uv 0.13.7, 4 vCPUs and 12.6 GB RAM, running as root;
   - no `docker`, `dockerd` or `podman`, and no `/var/run/docker.sock`;
   - empty apt package lists.
2. **Deploy 2: the first real pipeline, on `workflows/python`, with Postgres and Redis installed by apt-get in the test command.** This was green on its first run.
   - Run 2 (`cf_b62cae1d…`) was the cold run, run 3 (`cf_64ea6b19…`) the warm run, and run 4 (`cf_7f6b5378…`) an extra run to check variance.
   - The overhead in the test step outside pytest was 32–54 s per run: apt update and install, cluster creation, `uv sync`, and the migrations. A team would bake that into an image, so I did.
3. **Custom image.**
   - `FROM python:3.13-slim-trixie`, plus uv 0.13.12 (matching local), `postgresql-17` and `redis-server`.
   - I built it with `docker build --platform linux/amd64`. No WARP CA was needed, because apt uses plain-HTTP Debian mirrors.
   - I pushed it with `wrangler containers push cf-workflows/py-feedhub-ci:1`.
4. **Deploy 3, run 5 (`cf_4c1b50be…`): failed.** `cf/install` gave `ContainerStoppedError: Image not found. Please, make sure you have pushed the image, you have set a digest on it, and have created an application with it`. I had used the digest that `docker push` printed, which is the buildx index digest (it includes an attestation manifest).
5. **Run 6 (`cf_83a855da…`): failed the same way**, after I waited 60 s in case the image was still propagating.
6. **Deploy 4, run 7 (`cf_ba4fa13c…`): failed the same way**, with the digest switched to the `linux/amd64` manifest `sha256:a6deac39…`. turbo-shop's pipeline comment had suggested that switch.
7. **The fix: prepare the image.** This was already known from the cf-ticketing report. I called `POST /accounts/<acct>/containers/image-preparations` with the wrangler OAuth token; it was `pending` and then `ready` within about 20 s. Wrangler has no command for this.
8. **Run 8 (`cf_1eec46f3…`): green.** This is the cold measurement for the final pipeline: a new image means new cache keys for install and lint. Run 9 (`cf_062ff48e…`) is the warm run.
9. **Afterwards: deploy 5 and push 2.**
   - Deploy 5 changed comments only.
   - I then wrote `image/push.sh` to make steps 3–7 one command, and verified it by pushing `:2`.
   - With `--provenance=false` the manifest digest is the same `a6deac39…`.
   - The script's first version hung: my digest parse broke on the multi-line JSON output, and the readiness loop had no limit. I fixed it to use `--format '{{.Manifest.Digest}}'` and capped the loop at 30 tries.

No project code changed. The macOS-built `uv.lock`, the migrations and all 245 tests worked inside the runner on the first try.

### Platform gaps

- **No service containers.** Postgres and Redis run inside the test step's container instead. They are baked into the custom image and started by `start-services` on the same ports and credentials as GitHub Actions and compose. Postgres runs with `fsync=off`.
- **No Docker daemon,** so the image build (`docker build`) cannot run. `cf/image` is reported as skipped (neutral) with the reason. GitHub Actions builds the image with buildx and a GHA layer cache.
- **Custom images need an undocumented preparation API call** before runners can use them, and wrangler has no command for it. The error message suggests creating a container application, which is misleading.
- **Artifacts.** GitHub Actions uploads `test-reports` and `dist` as downloadable artifacts. Here they are step `outputs` in the run's file store (7 days). I did not find a way to download them from the dashboard or GitHub, and did not verify one.
- **Python is not first-class.** `ci.node()` and `ci.install()` are Node-only, so I wrote my own download-plus-deps step to get a cached Python install.
- **Annotations.** I dropped ruff's `--output-format=github` because there are no inline annotations.
- **No push or PR triggers.** Runs are started with `npm run ci`.

### Timings

- GitHub Actions: run 47117425298, attempt 1 cold and attempt 2 warm, https://github.com/tomashobza/synth-py-feedhub/actions/runs/47117425298
- Cloudflare CI total = instance `queued` → end of the `finish cf/summary` step. Per check = its runner step, from `wrangler workflows instances describe --json`.

| Check | GHA cold | GHA warm | CF cold (`cf_1eec46f3…`) | CF warm (`cf_062ff48e…`) |
|---|---|---|---|---|
| download code | (in each job) | (in each job) | 6.4 s | 6.8 s |
| install | (in each job) | (in each job) | 15.9 s | 0.3 s (reused from cache) |
| lint | 17 s | 20 s | 26.8 s | 0.3 s (reused from cache, no work done) |
| test | 47 s (pytest 26.6 s) | 53 s (pytest 26.4 s) | 65.6 s (pytest 44.9 s) | 79.9 s (pytest 51.3 s) |
| build | 78 s (incl. docker build) | 28 s (incl. docker build) | 5.9 s (`uv build` only; image skipped) | 6.7 s |
| **total** | **83 s** | **59 s** | **91.4 s** | **90.9 s** |

Dashboard links:
- cold: https://dash.cloudflare.com/8c27781009621cb0d142d841bd33a911/workers/workflows/synth-py-feedhub-ci/instance/cf_1eec46f3440cc14de1c48946a07bf1e14193cce52ac3687aac538163650ba5bd
- warm: https://dash.cloudflare.com/8c27781009621cb0d142d841bd33a911/workers/workflows/synth-py-feedhub-ci/instance/cf_062ff48ea58c383f72829ed359a4ec8797adb2ca717bcb92e8aea39d31a1f992

Caveats:
- **The CF warm run did less work.** Install and lint were reused from cache (no container ran), like the Turbo/Gradle caveat. The GHA warm run re-ran everything. Even so, the CF warm total equals the cold one, because the test step dominates and its pytest time is noisy.
- **pytest on CF `standard-4` is slower and much less stable than on GHA `ubuntu-latest`.** It was 29.0–51.4 s over 5 runs on CF, against 26.4–26.6 s on GHA, for the same 245 tests. The suite is mostly single-threaded and CPU-bound (argon2 hashing, parsing), so single-core speed or noisy neighbours are the likely cause. I did not verify which.
- **Earlier pipeline for reference** (`workflows/python` with apt-get in the test step):

  | Run | total | test (pytest) | install | lint | build |
  |---|---|---|---|---|---|
  | cold `cf_b62cae1d…` | 125.9 s | 102.8 s (48.7 s) | 9.8 s | 19.9 s | 8.4 s |
  | warm `cf_64ea6b19…` | 72.2 s | 60.9 s (29.0 s) | cached | cached | 5.7 s |

  A third run gave test 96 s (pytest 51.4 s). The custom image cut the time outside pytest in the test step from 32–54 s to 21–29 s.

### Flaky or unverified

- I saw no failures on the green pipeline, over 2 runs with the final image and 3 with the apt variant. The only noise is pytest duration.
- I couldn't download the outputs (coverage, junit, dist) from the dashboard (see Platform gaps).
- The custom image's `Dockerfile` installs whatever `postgresql-17` and `redis-server` versions trixie has on the build date. The image digest is pinned, but rebuilding it is not reproducible.
