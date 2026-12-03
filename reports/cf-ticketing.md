# cf-ticketing: final report

Location: `/Users/tomashobza/code/synthetics/projects/cf-ticketing` (its own git repo on `main`, 7 commits, not pushed, no `.github/`).

## What I built

An event ticketing platform on the Cloudflare Developer Platform. It's a pnpm workspace in strict TypeScript, using Hono, valibot and Biome.

- **`packages/shared`**: domain types, valibot schemas, seat-map layout helpers (including detection of single-seat gaps), money helpers, HMAC API tokens and ticket QR signing via `crypto.subtle`, queue message schemas, a structured logger.
- **`apps/api`** (Hono Worker):
  - REST endpoints for venues, events, holds, orders, refunds, scanning and token minting. Signed tokens carry an admin, scanner or customer role.
  - **D1**: two migrations in `apps/api/migrations` (orders have a status history table).
  - **KV**: caches the public listing and event details, and is invalidated on publish, edit and cancel.
  - **`EventInventory` Durable Object**: one per event, with SQLite storage. It manages holds with a TTL, uses alarms to expire them, and changes state inside `transactionSync` so seats can't be double-booked. Tests fire 30 parallel overlapping holds at it.
  - **`CheckoutWorkflow`**: reserve → charge → confirm in the DO and D1 → issue tickets (JSON in R2, signed QR) → enqueue the email. If anything fails before confirmation, compensation refunds the charge, releases the seats, fails the order and sends a failure email.
  - **Fake payment provider**: cards that succeed, decline (non-retryable), fail N times and then succeed, or fail transiently forever.
  - **Cron**: fails orders left `pending` because their workflow died.
- **`apps/notifications`** (Queue consumer Worker):
  - Validates each message, skips duplicates using a D1 delivery log, renders HTML and text templates with escaping, and sends through a fake mail provider (bounce, tempfail and flaky recipients).
  - Transient failures are retried with backoff; after that, messages go to a dead-letter queue and are stored in D1. Its admin API shows the outbox and deliveries and can replay dead letters.
- **`apps/web`**: a plain TS + Vite single-page app (event list, seat picker, checkout with a hold countdown, order status polling). It's served by a Worker with static assets, which forwards `/api/*` to the API over a service binding.
- **`scripts/`**: `setup-dev.ts` creates `.dev.vars` from the examples and applies D1 migrations; `seed.ts` loads demo data. **`e2e/`** starts all three Workers with `wrangler dev` and runs real purchases.

**LOC:** `git ls-files | grep -v -E 'lock|\.lock$' | xargs wc -l | tail -1` gives **9476**. About 120 of those lines are the generated `worker-configuration.d.ts` files, and about 2770 are tests.

## Development commands

I ran all of these after `git clean -xfd` + `pnpm install --frozen-lockfile`. All passed. I ran `test:integration` three more times and `test:e2e` once more, and they passed every time.

| Command | Result |
|---|---|
| `pnpm install --frozen-lockfile` | pass (3s) |
| `pnpm lint` (Biome) | pass |
| `pnpm format:check` (Biome) | pass |
| `pnpm typecheck` (`tsc --noEmit` in every package, plus root scripts and configs) | pass |
| `pnpm types:check` (`wrangler types --include-runtime=false --check` for each Worker) | pass |
| `pnpm test:unit` (Vitest in Node and happy-dom) | pass: 36 shared, 19 api, 8 notifications, 30 web |
| `pnpm test:integration` (`@cloudflare/vitest-plugin` in workerd) | pass: 69 api, 12 notifications, 5 web |
| `pnpm test:e2e` (all 3 Workers under `wrangler dev` on :8790) | pass: 5 tests (~11s) |
| `pnpm build` (Vite build + `wrangler deploy --dry-run` for each Worker) | pass |
| `pnpm setup:dev && pnpm dev` + `pnpm seed` | worked: :8703 served the app, events seeded, and headless Chrome screenshots of the event list and seat map looked right |
| `pnpm --filter @cf-ticketing/api dev` (:8701) + `pnpm --filter @cf-ticketing/web dev` (Vite :8704, forwards to :8701) | worked |

**External services needed: none.** Workerd/Miniflare simulates D1, KV, R2, Durable Objects, Workflows and Queues locally, so there's no Docker, Postgres, Redis or Cloudflare account. All ports are within 8701–8791.

## Decisions and deviations

- **Test library:** I used `@cloudflare/vitest-plugin` 1.10 instead of `@cloudflare/vitest-pool-workers`. The pool-workers package is deprecated, renamed to the plugin, and pins an old wrangler. The plugin is the same integration, so this is still "pool-workers" style testing.
- **Pinned versions:** TypeScript 6.0.3 (rather than the TS 7 native port), vitest 5.1.2, wrangler 4.170.0, Node 26 via `.nvmrc`, `packageManager: pnpm@12.21.0`.
- **Generated types:** the `wrangler types` output is checked in and made with `--include-runtime=false`; runtime types come from `@cloudflare/workers-types`. This keeps the generated files to about 120 lines instead of tens of thousands.
- **Secrets:** they're declared with `secrets.required` in `wrangler.jsonc`, so `types:check` doesn't depend on the gitignored `.dev.vars` files.
- **Compensation:** done with explicit try/catch steps in the workflow, not the new `rollback` option on Workflow steps.
- **Fake provider state:** the fake payment provider keeps its state in its own KV binding (`FAKE_PAYMENTS`), and the fake mail provider uses `fake_*` tables in the notifications D1.
- **No docker-compose file**, because nothing needs a container.
- **Admin auth:** there's no user/login system. Admin and scanner access comes from signed tokens minted with the secret (or via `POST /v1/admin/tokens`).
- **Event cancellation** closes sales and notifies buyers, but refunds are a separate admin step per order.

## Unverified or shaky

- **Never run on Linux or in CI.** The lockfile includes the linux-x64 native packages (workerd, biome, rolldown), but I didn't test on Linux.
- **e2e assumptions:** it needs `pnpm` on PATH and port 8790 free. It checks sent emails by running `wrangler d1 execute --local` against the running dev session's state; that worked every time here, but it relies on reading the database while another process is writing to it.
- **Retry delays aren't checked end to end.** The test harness doesn't report the queue retry delay, so I unit-tested the backoff schedule instead. Messages reaching the DLQ through the real queue aren't tested either, because the real retry delays are too slow. I tested the DLQ handler by calling it directly with a test batch.
- **Hold expiry is covered only in tests**, using short TTLs and the DO alarm. I didn't watch a hold expire during manual dev.
- **Minor noise:** tests print a "Missing required secrets" warning (the test config provides them) and "uncaught exception" logs from deliberate workflow step failures. Wrangler also warns about an unrelated `${NPM_TOKEN}` in the user's `~/.npmrc`.

## What a realistic CI would run (not written)

- **Runner and toolchain:** ubuntu-latest (x86_64), Node from `.nvmrc` (26), `corepack enable` for pnpm 12.
- **Caches:** the pnpm store (key: `pnpm-lock.yaml` hash) and optionally `~/.cache` for the workerd/esbuild binaries.
- **Install:** `pnpm install --frozen-lockfile`. Every job needs it, so either one setup job with cached dependencies or install per job.
- **Jobs**, all in parallel after install:
  1. `lint`: `pnpm lint && pnpm format:check`
  2. `typecheck`: `pnpm typecheck && pnpm types:check`
  3. `unit`: `pnpm test:unit`
  4. `integration`: `pnpm test:integration`. It could be split three ways by app with `pnpm --filter <app> test:integration`.
  5. `e2e`: `pnpm test:e2e`, with the `.wrangler/e2e-state` logs uploaded as an artifact on failure.
  6. `build`: `pnpm build`, uploading `apps/*/dist` as an artifact.
- **Services:** none. **Matrix:** not really needed. Optionally add Node 24 LTS alongside 26 for the unit and typecheck jobs; e2e requires Node 24.2+ because the scripts use `import.meta.main`.

## CI

The workflow file is `.github/workflows/ci.yml` (commit `330fbc1`).
- **Triggers:** `push` to `main`, `pull_request`, `workflow_dispatch`.
- **Concurrency:** grouped per PR/ref; superseded runs are cancelled only on pull requests.
- **Permissions:** `contents: read`.
- **Environment:** `WRANGLER_SEND_METRICS=false`.
- **Every job:** runs on `ubuntu-latest`, does checkout@v7 → pnpm/action-setup@v6 (version comes from `packageManager`) → setup-node@v7 (Node from `.nvmrc`, `cache: pnpm`) → `pnpm install --frozen-lockfile`.
- **Services:** none. D1/KV/R2/DO/Workflows/Queues all run in workerd/Miniflare.
- **Matrix:** none, since this is an application pinned to one Node version.

Jobs (all four run in parallel):
- **Lint, format & typecheck:** `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm types:check` (checks that the generated Worker types are up to date).
- **Unit & integration tests:** `pnpm test:unit` (Node/happy-dom), then `pnpm test:integration` (`@cloudflare/vitest-plugin` in workerd).
- **E2E (wrangler dev):** `pnpm test:e2e`. It runs `pnpm setup:dev`, builds the SPA, starts all three Workers in one `wrangler dev` on :8790, and runs real purchase flows.
- **Build (vite + wrangler dry-run):** `pnpm build`, then uploads the `worker-bundles` artifact (API/notifications dry-run bundles, SPA `dist`, web worker bundle) with 7-day retention.
- **Caches:** the pnpm store via setup-node (key `node-cache-Linux-x64-pnpm-<lockfile hash>`). The workerd, esbuild and biome binaries come from the pnpm store, so they're cached with it.

### Onboarding friction log

- **Pushes to green: 1.** The first run on GitHub passed: 179 unit/integration tests and 5 e2e tests.
- **Failed attempts: none.** No Linux-specific breakage. The macOS-generated `pnpm-lock.yaml` already contained the linux-x64 packages for workerd, biome and rolldown, and `pnpm install --frozen-lockfile` took 2.7–4.5s cold.
- **Code/config changes needed for Linux: none.**

### Timings

All runs are on commit `330fbc1`, run 47117281381. Times come from `gh run view --json jobs` plus the run attempt API.

| Job | Cold (attempt 1) | Warm (attempt 2) |
|---|---|---|
| Lint, format & typecheck | 22s | 23s |
| Unit & integration tests | 45s | 31s |
| E2E (wrangler dev) | 33s | 28s |
| Build (vite + wrangler dry-run) | 24s | 29s |
| **Run wall time** (created → completed) | **49s** | **38s** |

- **Cold run:** https://github.com/tomashobza/synth-cf-ticketing/actions/runs/47117281381/attempts/1. There was no pnpm cache, and the build job saved it.
- **Warm run:** https://github.com/tomashobza/synth-cf-ticketing/actions/runs/47117281381/attempts/2. All four jobs restored the cache, and install took about 0.85s.
- **Cache effect:** the warm cache saves only a few seconds per job. Runner setup and the tests themselves dominate. Lint and build show no gain or a slight loss, which is within runner noise.

### Flaky or unverified

- **No flakes seen** in 2 CI attempts, nor in 4 local integration runs and 2 local e2e runs.
- **Only `push` to `main` has been exercised.** I haven't tested the `pull_request` trigger or cancellation.
- **Possible e2e fragility:** the e2e checks emails by reading the local D1 with `wrangler d1 execute --local` while `wrangler dev` is running. This passed on Linux too, but it's the most fragile part.
- **Log noise, not failures:** workerd prints "uncaught exception" logs from deliberate workflow step failures, and there's a "Missing required secrets" warning in the integration tests.
