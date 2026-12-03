# compose-chat: report

**Status: done.** Every README Development command passes, run from a clean tree (`git clean -xfd`, then `make setup`).

## What was built
This is a team chat backend with 4 services in 3 languages, run together with docker compose. Project name `compose-chat`; ports 9200–9203, Postgres on 5437, Redis on 6381.

- **services/gateway** (TypeScript, Node 26, Fastify 5 + @fastify/websocket/ws)
  - REST and WebSocket API with JWT auth (jose, HS256) and scrypt password hashing.
  - Channels: public and private, join, leave, invite, kick, topic. Private channels return 404 to non-members.
  - Messages: send, edit, delete (owners can delete others' messages), reactions, search. History calls go to the history service, and the gateway adds author details to the results.
  - Fan-out across gateway instances via Redis pub/sub. New messages are written to a Redis stream for history.
  - Presence via Redis sorted sets with TTL. Typing events are throttled.
  - Rate limits: messages per user and login/register per IP (Redis fixed window).
  - Connection protection: a limit on sockets per user, frame-flood close, dropping clients that stop reading, frames from one connection handled in order.
  - `sync` returns a backfill of missed messages after a reconnect.
  - Moderation verdicts are enforced (allow / mask / flag / block). If moderation is unreachable the gateway rejects messages by default; this is configurable.
- **services/history** (Go 1.27, pgx v5, go-redis v9, stdlib ServeMux)
  - Reads the Redis stream with a consumer group. Inserts are idempotent and acknowledged only after they are saved.
  - Takes over entries left unacknowledged by a crashed consumer. Entries that keep failing go to a dead-letter stream.
  - Keyset cursor pagination (before / after / afterId).
  - Edits keep an edit history. Deletes are soft (a tombstone stays, content is wiped).
  - Reaction totals per message, Postgres full-text search with highlighted snippets.
  - Internal bearer-token auth, `/readyz`, and a `healthcheck` subcommand because the distroless image has no curl or wget.
- **services/moderation** (Python 3.13, FastAPI, uv)
  - Rules come from a TOML file validated with pydantic.
  - Profanity detection handles leetspeak, stretched letters, separators, fullwidth characters and an allowlist.
  - Spam checks: length, repeated characters, caps ratio, mentions, one word repeated.
  - Link checks: blocked domains, URL shorteners, IP-address links, punycode, an optional allowlist, and the `user@host` trick.
  - Custom regex rules (payment card numbers, private keys).
  - The most severe verdict wins, with masking. Rules can be reloaded at runtime; a bad rule file is rejected and the old rules stay. Also a batch endpoint and stats.
- **services/web** (Vite 8 + React 19, served by nginx 1.29)
  - Login/register, channel list, join/create, message list with "load older", composer, typing indicator, reactions.
  - The WebSocket client reconnects with backoff and requests a backfill.
  - nginx serves the bundle with a fallback to `index.html` for client routes, and proxies `/api` and `/ws` to the gateway.
- **db/migrations**: up and down SQL, applied by a one-shot `migrations` job (migrate/migrate:v4.19.0) that the services wait for before starting.
- **e2e/** (TypeScript, vitest): 17 tests against the running stack, all through nginx.
  - Register/login, channels and private visibility.
  - Two WebSocket clients exchanging messages, typing, presence, live channel subscribe, rate limiting.
  - Moderation blocking a message so the other client never gets it, masking and flagging.
  - History pagination over 25 messages, edit/reaction/delete/search.
  - Reconnect with backfill, and stack health checks.
- **Compose files**: `docker-compose.yml` has healthchecks on every service and `depends_on` ordering. `docker-compose.dev.yml` adds hot reload: tsx watch, go run, uvicorn --reload, and a Vite dev server on 9204.
- **Root Makefile** with aggregate and per-service targets: `setup`, `lint`, `fmt-check`, `typecheck`, `test`, `deps-up`, `test-integration`, `build`, `docker-build`, `up`, `e2e`, `down`, `migrate-down`, `check`. Per-service examples: `test-gateway`, `lint-history`.

**LOC:** 11,683 (`git ls-files | grep -v -E 'lock|\.lock$' | xargs wc -l | tail -1`). That count includes about 60 lines of go.sum. Handwritten .ts/.tsx/.go/.py is about 10.4k lines.

**Commits:** 7 on `main`. Not pushed, no `.github/`.

## Development commands, verified from a clean tree
| command | result |
|---|---|
| `make setup` | pass |
| `make lint` | pass (eslint ×3, go vet with and without the integration tag, ruff) |
| `make fmt-check` | pass (prettier ×3, gofmt, ruff format) |
| `make typecheck` | pass (tsc ×3, go build plus compiling the integration tests, mypy --strict) |
| `make test` | pass: gateway 78, history 5 packages, moderation 78, web 23 |
| `make deps-up` | pass |
| `make test-integration` | pass: gateway 15 (Postgres repositories, Redis bus/rate limit/presence/stream); history store and stream packages against real Postgres and Redis |
| `make build` | pass (tsc dist, Go binary, Python wheel, Vite bundle) |
| `make docker-build` | pass, with `EXTRA_CA_PEM` set (see below) |
| `make up` | pass, all services healthy |
| `make e2e` | pass, 17/17; I also ran it 3 more times and once against the dev override stack, all passed |
| `make migrate-down` / `make down` | pass |

## Decisions and things to know
- **TLS inspection on this machine:** Cloudflare Zero Trust intercepts `proxy.golang.org` inside `docker build`, so the Go `go mod download` step fails with an x509 error. I added an optional BuildKit secret, `extra_ca`, filled from the `EXTRA_CA_PEM` environment variable. Local builds need `EXTRA_CA_PEM="$(security find-certificate -c 'Cloudflare Corporate Zero Trust' -p /Library/Keychains/System.keychain)"`. GitHub runners need nothing. I did not check a plain `docker compose build` without it on a clean cache; it is expected to fail here because of the network.
- **Separate projects:** each TS project has its own lockfile, not a pnpm workspace, so each Docker build context is just its service directory. As a result the gateway's protocol types are repeated, slimmed down, in web and e2e.
- **TypeScript 6.0:** pinned because typescript-eslint does not support TS 7 yet.
- **Dev-only settings:** compose sets `RATE_LIMIT_LOGIN=500` so the e2e suite can register many users from one IP. Secrets in compose are dev defaults that can be overridden from the environment.
- **Known gaps** (marked with `shortcut:` comments or documented):
  - When a gateway crashes, its users drop offline without a presence event.
  - The connection limit is counted per gateway instance, not cluster-wide.
  - There is no dedupe of `clientMsgId` when a client retries a send.
- **Test speed:** Go tests run with `-race`, so CI needs CGO (fine on ubuntu).

## What a realistic CI would run (not written)
- **Static jobs, run in parallel, no services:**
  - `lint-and-typecheck` per language: `make setup-<svc>`, then `lint-<svc>`, `fmt-check-<svc>`, `typecheck-<svc>`.
  - Matrix over gateway, history, moderation, web, e2e.
- **Unit jobs** per service, the same matrix: `make test-<svc>` and `make build-<svc>`.
- **Integration jobs** for gateway and history:
  - Either `make deps-up`, or GitHub service containers `postgres:18-alpine` (5437→5432) and `redis:8-alpine` (6381→6379) plus a migrate step.
  - Then `make test-<svc>-integration`.
- **Docker job:** `docker compose build` with buildx and the GitHub Actions cache (`type=gha`), so each image is cached separately.
- **E2E job:** depends on the docker job. Runs `make up`, then `make e2e`; on failure dumps `docker compose logs`; finally `make down`.
- **Caches:**
  - the pnpm store, keyed on each of the 3 `pnpm-lock.yaml` files;
  - the Go module and build caches, keyed on `go.sum`;
  - the uv cache, keyed on `uv.lock`;
  - Docker layer cache.
- **Toolchain:** `actions/setup-node` reading `.nvmrc` (node 26) with pnpm from `packageManager`, `actions/setup-go` with `go-version-file`, `astral-sh/setup-uv`.
- **Path filters** so each service's jobs only run when its directory (or `db/`) changes. E2E runs on any change.

## CI

**Status:** green on `main`. Measured on the same commit (`47118752350`): attempt 2 with the caches deleted (cold), attempt 3 straight after (warm).

### Workflow
One workflow file, `.github/workflows/ci.yml`.
- **Triggers:** `push` to `main`, `pull_request`, `workflow_dispatch`.
- **Concurrency:** grouped per workflow and ref; superseded runs are cancelled on PRs only.
- **Permissions:** `contents: read`. No secrets.

Five parallel jobs:
- **gateway (TypeScript):** `services:` Postgres 18 (5437) and Redis 8 (6381).
  - pnpm via `pnpm/action-setup@v6`, using the `packageManager` field; `setup-node@v7` with pnpm cache keyed on the gateway lockfile.
  - Runs install, lint, format:check, typecheck, unit tests, `tsc` build, migrations via `docker run migrate/migrate --network host`, then integration tests.
- **history (Go):** same `services:`. `setup-go@v7` reads the version from `go.mod`, with the module and build cache keyed on `go.sum`.
  - Runs a gofmt check, `go vet` (with and without the integration tag), `go build`, `go test -race`, migrations, then `go test -race -tags integration`.
- **moderation (Python):** `setup-uv@v10.4.2` with its cache keyed on `uv.lock`. Runs `uv sync --frozen`, ruff check, ruff format --check, mypy --strict, pytest.
- **web (React):** pnpm and `setup-node` with pnpm cache. Runs install, lint, format:check, typecheck, vitest, vite build.
- **images + e2e:**
  - Builds the 4 images from `docker-compose.yml` with `setup-buildx@v4` and `docker/bake-action@v7`: per-service GHA cache scopes (`mode=max`), tags set to the names compose expects, `load: true`.
  - Then `docker compose up --no-build --wait`, e2e lint/format/typecheck, and the e2e suite (vitest, through nginx).
  - On failure it uploads compose logs as an artifact. It always runs `compose down -v`.
  - This job is also where "docker compose build must succeed" is verified.

No matrix: one runtime per service is pinned, and nothing here is a library.

### Onboarding friction log
4 pushes, 3 full runs before the first green, then 2 measurement reruns.

1. **Push 1 (add CI):** run 47117377440 failed, 4 of 5 jobs green. The **history** integration test `TestDeleteIsSoftAndWipesContent` failed: a second delete returned a `deletedAt` that differed from the first response.
   - Cause: a real Linux-only bug. Go's `time.Now()` has nanosecond resolution on Linux, but Postgres `timestamptz` keeps microseconds. The first response carried the in-memory ns value; the second response read the µs value back from the database. macOS clocks are microsecond-grained, so it never showed up locally.
   - Fix, in a separate project commit: `store.dbNow()` truncates edit/delete timestamps to microseconds.
2. **Push 2 (the fix):** run 47117899046 was green. It logged a deprecation warning: `pnpm/action-setup@v4` targets Node 20, which runners force onto Node 24. Other actions were also behind their current majors.
3. **Push 3 (bump every action to its latest major):** run 47118473174 failed in the **moderation** job at "Set up job" with `Unable to resolve action astral-sh/setup-uv@v10`. setup-uv no longer publishes floating major tags.
   - Fix: pin the exact release, `astral-sh/setup-uv@v10.4.2`.
4. **Push 4:** run 47118752350 was green with no warnings. This is the measured commit.

Things that worked first time on Linux, even though I was unsure about them:
- pnpm 12 from `packageManager`.
- The `extra_ca` build secret with no `EXTRA_CA_PEM` set. Bake passes an empty secret and the Dockerfile mount is `required=false`.
- Service ports 5437 and 6381 matching the test defaults, so the workflow needs no extra environment variables.
- The migrate image over the host network.
- `-race` with CGO on ubuntu.

### Timings
All runs are on run 47118752350: https://github.com/tomashobza/synth-compose-chat/actions/runs/47118752350

| job | first green, attempt 1 (caches from earlier commits) | cold, attempt 2 (`gh cache delete --all` first) | warm, attempt 3 |
|---|---|---|---|
| gateway | 49s | 54s | 60s |
| history | 30s | 2m24s | 42s |
| moderation | 11s | 15s | 16s |
| web | 15s | 26s | 27s |
| images + e2e | 1m13s | 2m06s | 1m08s |
| **total wall time** | **1m17s** | **2m31s** | **1m14s** |

- **Where the cold time goes:**
  - history's `go test -race` takes 60s cold (compiling the race-instrumented stdlib and modules) against 3s warm.
  - The bake image build takes 67s cold against 11s warm.
- **Fixed costs every run:** `compose up --wait` is about 21s (health checks). The e2e tests themselves take about 3s.
- **The first-ever run** (47117377440, fully cold, failed in history) took 2m13s wall. The first green run (47117899046), partly warm, also took 2m13s.
- The gateway job doesn't get faster warm (49–60s). It is dominated by service container start-up, pnpm install and the test runs, not by cache misses.

### Flaky or unverified
- No flakes seen: 6 runs, and the e2e suite passed every time it ran.
- Warm numbers vary by about ±10s between attempts; that is runner noise.
- I did not test a PR-triggered run, so cancel-in-progress on PRs is unverified.
- The GHA Docker cache stays under the repo's 10 GB limit, at about 30 cache entries.

## Cloudflare CI

**Status:** green on `9fa88366bc10d11919a486a8021f086096506f47`, the same SHA as the green GHA run 47118752350.
- Pipeline: `cf-ci/compose-chat/src/pipeline.ts`. Runner image recipe: `cf-ci/compose-chat/image/` (Dockerfile and `start-services`).
- Only `src/pipeline.ts` was edited; `src/index.ts` is unchanged.
- No project changes were needed, and `.github/` is untouched.
- Every check uses `instanceSize: "standard-4"`.

### Pipeline shape
`IMG` below means the custom image `synth-compose-chat-ci@sha256:3060de8c…`: Debian trixie with Node 26.11.1, pnpm 12.21.0, Go 1.27.4, PostgreSQL 18.7 (PGDG), Redis 8.0.2, golang-migrate 4.19.0, docker-ce 29.10, compose v5.8 and buildx. It is 2.26 GB.

- **`cf/manifests`:** `workflows/node` image. Copies the 5 projects' dependency manifests (package.json, lockfiles, go.mod/go.sum, pyproject/uv.lock, …) into 5 outputs, so each install is cached by its own manifests rather than by the whole tree. Not cached; about 10s every run.
- **Installs**, all cached, keyed by their manifests plus a SALT:
  - `cf/gateway-install`, `cf/web-install`, `cf/e2e-install`: `pnpm install --frozen-lockfile`, IMG, output `node_modules`.
  - `cf/history-deps`: IMG. Runs `go mod download`, `go build std` and `go build -race std`, plus normal and `-race` builds of each direct dependency. It outputs **one tar** of GOMODCACHE and GOCACHE (70 MB + 762 MB). This is the equivalent of setup-go's cache.
  - `cf/moderation-deps`: `workflows/python`. `uv sync --frozen --no-install-project`, output `.venv`.
- **Static and build checks**, cached (`cache: {key: SALT}`) because they are deterministic in their inputs:
  - `cf/gateway-static` and `cf/web-static`: `lint && format:check && typecheck`.
  - `cf/gateway-build`, `cf/web-build`.
  - `cf/history-static`: gofmt check, `go vet` with and without the integration tag, `go build`.
  - `cf/moderation-static`: `uv sync`, ruff check, ruff format --check, mypy.
- **Tests, never cached:**
  - `cf/gateway-test`: vitest unit, then `start-services` (the baked-in Postgres on 5437 and Redis on 6381), `migrate up`, vitest integration.
  - `cf/history-test`: `go test -race`, then `start-services` and migrate, then `go test -race -tags integration`.
  - `cf/web-test`: vitest.
  - `cf/moderation-test`: pytest.
  - `cf/e2e`: IMG, 25-minute timeout. Runs e2e lint, format check and typecheck. Then it starts `dockerd` inside the runner, runs `docker compose build` and `docker compose up -d --wait`, and runs the e2e vitest suite (17 tests). On failure it prints the compose logs.

Everything runs in parallel after `manifests`, so the shape matches the GHA workflow: the same commands, split one level finer.

### Onboarding friction log
9 deploys and 10 runs in total, of which 3 were probe runs and 2 were tuning runs. Two failures came from the platform or the template, plus one performance regression of my own making.

1. **Probes** (deploys 1–3, 3 runs).
   - My probe used `time ( … )`, which `/bin/sh` (dash) rejects. That was my mistake.
   - Runner facts:
     - root, a microVM with its own kernel (6.18), 4 vCPU, 12.6 GB RAM, 19 GB disk;
     - Debian 13; `workflows/node` has Node 24 and no python3;
     - full capabilities including CAP_SYS_ADMIN; `apt-get update` takes about 2s.
   - **Docker is not in the image, but `apt-get install docker.io` and running `dockerd` in the background works.** overlay2 is available, and `docker run alpine` pulled from Docker Hub and ran. An earlier note from go-taskq ("no Docker daemon") only checked the stock image.
2. **Custom image.** I needed Node 26 (the project pins it and the stock image has 24), Go, Postgres, Redis and Docker.
   - The first local build failed: the CA copy ran before `ca-certificates` existed. WARP intercepts TLS here, so the CA is passed to the build as a secret.
   - I rebuilt for `linux/amd64` under emulation. The image is 2.26 GB; `wrangler containers push` took 1m45s.
3. **Deploy 4, run 4:** every runner using the image failed with `ContainerStoppedError: Image not found … prepared with the image-preparations API`.
   - Fix: `POST /accounts/<acct>/containers/image-preparations` with the `@sha256` reference, then poll. It went from pending to ready in about 60s, which is longer than the ~30s the message suggests, probably because of the size.
   - There is no wrangler command for this and the template doesn't mention it. I knew to look for it from earlier notes.
4. **Run 5, same deploy:** `PipelineError: Two steps are named "install"`. `ci.install()` always names its check `install`, so **a pipeline can use `ci.install()` for only one Node project**, and this repo has three (gateway, web, e2e).
   - Fix, in `pipeline.ts` only: I didn't use `ci.node()`/`ci.install()`. I wrote my own cached `<name>-install` checks, fed by the `manifests` step. The same pattern gives Go and Python their dependency caches, which the template has no helper for.
5. **Deploy 5, run 6:** **green in 162s**, with e2e through docker compose (`cf_960f6a8b…`).
6. **Tuning, deploys 6–8, 2 runs.**
   - I made `history-deps` also pre-compile the dependencies, the way setup-go's GOCACHE does on GHA (GHA warm `go test -race` takes 3s). The GOCACHE output was a directory with tens of thousands of files, and **restoring it took over 5 minutes**: `history-static` and `history-test` both took 322s.
   - Fix: output a single tar and untar it inside the command. That brought them to 23s and 37s.
   - Deploy 6 built every module (`go list -m all`); I narrowed it to direct dependencies in deploy 7.
7. **Deploy 9:** I added a `SALT` to every cache key so the measured cold run starts with an empty step cache. Then the cold run and the warm run.

### Platform gaps
- **No service containers.** I baked Postgres 18 and Redis 8 into the custom image and start them with `start-services` inside the check. Redis is Debian's 8.0.2, while GHA runs `redis:8-alpine`, the current 8.x.
- **No managed image with Go or Node 26.** I built a custom image, and needed the undocumented image-preparations call.
- **Docker works, but nothing is cached across runs.**
  - Every e2e run builds the 4 service images from scratch and pulls every base image from Docker Hub: node, golang, python, uv, nginx, postgres, redis, migrate and distroless.
  - GHA has `type=gha` layer caching; I found no equivalent. Step cache only reuses whole step results, so it can't hold a buildx cache that is keyed on something other than the step's inputs.
  - Unauthenticated Docker Hub pulls from shared runner IPs are a rate-limit risk. I didn't hit it.
- **`ci.install()` supports one Node project per pipeline**, because of the fixed check name. There are no helpers for Go or uv either.
- **Many-file outputs restore very slowly.** Tarring them is the workaround.
- **No push or PR triggers.** Runs were started with `npm run ci`.

### Timings
Total time runs from the instance being queued to the end of the `finish cf/summary` step. Per-check times are the runner step's start-to-end time from `wrangler workflows instances describe`. GHA per-job times are from run 47118752350: attempt 2 is cold (caches deleted), attempt 3 is warm.

| check | CF cold | CF warm | GHA cold | GHA warm |
|---|---|---|---|---|
| download code + manifests | 6s + 10s | 5s + 10s | (checkout in each job) | |
| gateway-install / web-install / e2e-install | 7s / 8s / 7s | cached | (setup-node + install inside jobs) | |
| history-deps | 137s | cached | (setup-go inside job) | |
| moderation-deps | 8s | cached | | |
| gateway-static / test / build | 14s / 13s / 7s | cached / 13s / cached | gateway job 54s | 60s |
| web-static / test / build | 9s / 6s / 8s | cached / 5s / cached | web job 26s | 27s |
| history-static / test | 23s / 37s | cached / 35s | history job 2m24s | 42s |
| moderation-static / test | 15s / 9s | cached / 7s | moderation job 15s | 16s |
| e2e (compose build + up + tests) | 81s | 84s | images + e2e job 2m06s | 1m08s |
| **total** | **3m13s** (193s) | **1m42s** (102s) | **2m31s** | **1m14s** |

- **Cold critical path:** manifests, then history-deps (137s), then history-test, ending at about 192s.
  - On a commit that changes code but not `go.sum`, history-deps is reused. A realistic cold-for-code run is then about 100s, limited by e2e.
  - The first green run, before the Go cache work, took 162s.
- **Warm critical path:** e2e (84s). It has no layer cache, so it is as slow warm as cold.
  - On GHA, warm e2e gets faster (126s to 68s) because the buildx GHA cache is restored.
- **Caveat on the warm CF run:** 12 of 17 checks were **reused from cache with no work done**. Same SHA and same inputs means the static, build and install results come back as-is, like Turbo/Gradle remote cache hits. Only the 5 test checks actually ran. GHA's warm run re-executes everything with warm dependency caches.
- **Constant overhead:** about 16s before any check starts (download, then the manifests copy as its own container).

**Run ids:**

| run | instance | dashboard |
|---|---|---|
| cold | `cf_3716afdba5050fb2686883f841fe7f103fce5601a8574f7c938c4d116b4d8fb8` | https://dash.cloudflare.com/8c27781009621cb0d142d841bd33a911/workers/workflows/synth-compose-chat-ci/instance/cf_3716afdba5050fb2686883f841fe7f103fce5601a8574f7c938c4d116b4d8fb8 |
| warm | `cf_b748e6d5316603491c0ba8d56cba59124f97b4a710220501f454d174c2617396` | https://dash.cloudflare.com/8c27781009621cb0d142d841bd33a911/workers/workflows/synth-compose-chat-ci/instance/cf_b748e6d5316603491c0ba8d56cba59124f97b4a710220501f454d174c2617396 |
| first green | `cf_960f6a8b428a2845ff8322e3edbfd3a88873a5af1dacf23dfa33906163f92344` | |

### Flaky or unverified
- I saw no flakes across the 6 full pipeline runs, and e2e passed in all 5 runs that reached it.
- The cost of pulling the 2.26 GB image when runners start is not visible separately; it is inside each check's time.
- `moderation-static` was reused from cache once before SALT existed, even though `moderation-deps` had re-run. The venv output's hash was identical, so the cache keys on content, not on the producing run.
