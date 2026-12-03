# turbo-shop — final report

Path: `/Users/tomashobza/code/synthetics/projects/turbo-shop` (own git repo, branch `main`, 9 commits, not pushed, no `.github/`).

## What was built

A Turborepo + pnpm 12 workspace in strict TypeScript (TS 6.0.3, Node 26, Next.js 16.5, React 19.3, Drizzle 0.45, Vitest 5, Playwright 1.65, ESLint 10 flat config, Prettier 3).

- `packages/core`: pure domain logic with no I/O. Money as integer minor units (largest-remainder allocation, basis-point percentages, parse/format). Promotions engine: percentage, fixed, buy-X-get-Y and free shipping, targeted at the whole order, categories or products, with date windows, min subtotal and redemption limits. Stackable promotions compound in priority order; for exclusive ones the engine picks the best offer, and every rejected code comes back with a reason. Also tax (US exclusive, some states tax shipping; DE/GB VAT-inclusive), shipping, inventory reservation planning, an order status machine, and a `PaymentProvider` interface with a `FakePaymentProvider` (Luhn/expiry/CVC checks, test cards, idempotency, refunds). 109 unit tests.
- `packages/db`: Drizzle schema with 13 tables, a generated SQL migration, repositories (catalog with tsvector prefix search, carts, inventory with audit log, users and hashed sessions, promotions, orders), and a checkout service. Checkout reserves stock under `FOR UPDATE` locks, charges outside the transaction, then commits or releases. Also a seed script. 46 integration tests against real Postgres (one proves concurrent checkouts never oversell) plus 11 unit tests. Migrate/seed live in a `./tooling` subpath because Turbopack cannot bundle the migrations-folder lookup.
- `packages/ui`: shared React components (Button, form fields with a11y wiring, Price, MoneySummary, badges, Alert, DataTable, Pagination, QuantityInput) plus CSS. 36 Vitest + Testing Library tests.
- `packages/config`: shared ESLint flat configs (base/react/next) and tsconfig presets.
- `apps/web` (port 3100): storefront with home, catalog, category pages, search/sort/pagination, and product pages. Cart uses server actions, has promo codes and stock warnings. Checkout runs through the fake processor and lands on an order confirmation page. Accounts use register/login with scrypt-hashed passwords and hashed session tokens in httpOnly cookies; the guest cart merges into the account on login, and there's order history. 17 unit tests on validation and URL helpers.
- `apps/admin` (port 3101, Next.js, admin role only): dashboard, product CRUD, categories, inventory adjustments with history, orders (filter, search, ship/deliver/cancel-with-restock/refund) and promotion CRUD/toggle. 11 unit tests on form parsing and the conversion to promotion rules.
- `e2e`: Playwright (chromium), 10 specs against `next build && next start` for both apps, with a freshly migrated and seeded `turbo_shop_e2e` database. Covered: browse → category → search → add to cart → promo → checkout → confirmation (exact totals checked), declined card, validation, registration + account history, guest-cart merge on login, out-of-stock, admin login rejection, admin product creation visible in the storefront plus stock adjustment and duplicate SKU, an admin promo redeemed in the storefront, and admin shipping a storefront order.

LOC (`git ls-files | grep -v -E 'lock|\.lock$' | xargs wc -l | tail -1`): **13,970**. About 1,400 of that is drizzle-kit's generated `drizzle/meta` snapshot JSON; handwritten source + tests + CSS is about 12,570.

## Development commands (from README), verified from clean state

I ran these after `docker compose down -v` (fresh Postgres volume) and `git clean -xfd`:

| Command | Result |
|---|---|
| `pnpm install --frozen-lockfile` | pass |
| `pnpm db:up` (Postgres 17 on 5433, `--wait`) | pass |
| `pnpm e2e:install` (Playwright chromium) | pass |
| `pnpm lint` | pass (7 tasks) |
| `pnpm format:check` | pass |
| `pnpm typecheck` | pass (9 tasks) |
| `pnpm test` | pass: core 109, db 11, ui 36, web 17, admin 11 |
| `pnpm test:integration` | pass: 46 |
| `pnpm build` | pass (packages `tsc`, both apps `next build`) |
| `pnpm e2e` | pass: 10/10 (~8s, ran on Turbo-cached builds, so restoring `.next` from cache works) |
| `pnpm db:seed` | pass |
| `pnpm dev` | smoke-checked: both apps returned HTTP 200 |

Services: Postgres only, on 5433. Integration tests use `turbo_shop_test` and e2e uses `turbo_shop_e2e`; both are created and migrated automatically. Dev uses `turbo_shop`. No Redis, no cloud, no secrets.

## Decisions and anything shaky

- **TypeScript 6.0.3, not 7.0.** typescript-eslint and eslint-config-next only support TS <6.1.
- **ESLint 10, without eslint-plugin-react / eslint-config-next.** Neither supports ESLint 10 yet. The shared config uses `@eslint/js`, typescript-eslint, react-hooks and `@next/eslint-plugin-next` directly.
- **Compiled packages.** Packages build to `dist/` and are not just-in-time. So `typecheck`, `test` and `test:integration` depend on `^build`; `lint` has no dependencies.
- **e2e build ordering.** The e2e package does not depend on the apps through the workspace. `turbo.json` makes the `e2e` task depend on `@turbo-shop/web#build` and `@turbo-shop/admin#build`. Before that change, e2e's typecheck started `next build` in parallel with the apps' `next typegen`. Both write `.next/`, and that race failed one clean run.
- **Health routes.** Playwright starts the web servers before `globalSetup`, so readiness checks use `/api/health` routes that don't touch the database.
- **pnpm 12 config.** It needed `allowBuilds: { esbuild: true }` and wrote a list of excluded packages for its minimum-release-age rule into `pnpm-workspace.yaml`; both are committed.
- **Committed AGENTS.md files.** `next dev` writes `apps/*/AGENTS.md`. I committed them so the tree stays clean after running dev.
- **Refunds.** The admin "refund" and "cancel" actions only change order status and stock; they don't call the payment provider. The fake provider keeps charges in the web process's memory, so the admin process couldn't refund them anyway. This is marked as a `shortcut:` in `apps/web/src/lib/payments.ts`.
- **No email.** Nothing sends email, and the confirmation page does not claim it does.
- **Secure cookies.** Cookies are `secure` when `NODE_ENV=production`, so e2e depends on Chromium treating `http://localhost` as a secure context. That works locally; I have not checked it on Linux CI.
- **Not verified on Linux x86_64.** The lockfile includes the `@next/swc-linux-*` binaries.

## What a realistic CI would run (not written)

- **Setup (shared by all jobs):** `actions/setup-node` from `.nvmrc` (26), then `corepack enable`. Cache the pnpm store keyed on `pnpm-lock.yaml` and `.turbo` (or Turbo remote cache) keyed on SHA with a branch fallback. Run `pnpm install --frozen-lockfile`.
- **Job `checks`** (no services, runs in parallel): `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm test`.
- **Job `build`:** `pnpm build`. Cache or upload `apps/*/.next` (excluding `.next/cache`) and `packages/*/dist`. Also cache `apps/*/.next/cache` for incremental Next builds.
- **Job `integration`:** a `postgres:17-alpine` service mapped to 5433 (user/pass `turbo`, db `turbo_shop`), then `pnpm test:integration`.
- **Job `e2e`:** same Postgres service, Playwright browsers cached under `~/.cache/ms-playwright` keyed on the `@playwright/test` version, then `pnpm e2e:install --with-deps`. Run `CI=1 pnpm e2e`, which reuses the build through the Turbo cache. Upload `e2e/playwright-report` and `e2e/test-results` as artifacts on failure.
- **Matrix:** small. Linux on Node 26 is the main target; optionally add Node 24 for packages only. Shard e2e only if the suite grows (it takes ~8s now).
- **Env:** `NEXT_TELEMETRY_DISABLED=1`. `TEST_DATABASE_URL` and `E2E_DATABASE_URL` only if the service host differs from `localhost:5433`.

## CI

Workflow: `.github/workflows/ci.yml`, commit `527fefe` on `main`. It triggers on `push` to `main`, `pull_request` and `workflow_dispatch`. `concurrency` cancels superseded PR runs (main runs are not cancelled), and `permissions` is `contents: read`. Every job sets up pnpm with `pnpm/action-setup@v6` (version taken from `packageManager`) and Node with `actions/setup-node@v7` (`node-version-file: .nvmrc`, `cache: pnpm`). Each job also has its own Turbo local cache (`.turbo/cache` via `actions/cache@v6`, key `turbo-<job>-<sha>`, restore-key `turbo-<job>-`).

- **checks**: `format:check`, `lint`, `typecheck`, `test` (unit). No services. Caches: pnpm store and Turbo.
- **integration**: `test:integration` against a `postgres:17-alpine` service on 5433 with a health check. Caches: pnpm store and Turbo.
- **e2e**: same Postgres service. Playwright browsers are cached in `~/.cache/ms-playwright`, keyed on the installed Playwright version. On a cache miss it runs `playwright install --with-deps chromium`; on a hit only `install-deps`. Then `pnpm build` (packages plus both `next build`) and `pnpm e2e`, where Turbo reuses the build. On failure it uploads `playwright-report` and `test-results`. Caches: pnpm store, Turbo, `apps/*/.next/cache`, Playwright browsers.
- **Not added:** no Docker image, because the project doesn't ship one. No matrix, because these are apps on one pinned Node version. No separate build job, because the e2e job has to build anyway.

### Onboarding friction log

- **Pushes to green: 1.** I made no failed attempts and no project code or config changes for Linux.
- **First run green:** pnpm 12 via action-setup, Node 26, Next/SWC linux-x64 binaries from the macOS-generated lockfile, Postgres as a service, and Playwright Chromium all worked on `ubuntu-latest`.
- **Earlier fix that carried over:** Phase 1 already fixed the `typecheck`/`next build` race on `.next/` in `turbo.json`, and secure cookies over `http://localhost` worked in headless Chromium on Linux.

### Timings (from `gh run view --json jobs` / the attempts API)

Run: https://github.com/tomashobza/synth-turbo-shop/actions/runs/47117396811

| Job | Attempt 1 (cold) | Attempt 2 (warm rerun, same commit) |
|---|---|---|
| Lint, format, typecheck, unit tests | 41s | 22s |
| Integration tests (Postgres) | 34s | 26s |
| Build and e2e (Playwright) | 77s | 57s |
| **Run wall time** (run start → last job done) | **81s** | **63s** |

On the cold run, every cache missed: pnpm store, Turbo, and Playwright, which downloaded Chromium plus apt deps. It still ran everything: unit tests 109+11+36+17+11, integration 46, e2e 10/10.

### Flaky or unverified

- **The warm rerun doesn't re-execute tests.** Every task was a full Turbo cache hit (`Cached: N cached, N total`), so test results were replayed from the cache. That's normal Turbo behaviour on an unchanged commit, but the warm number measures cache restore plus setup, not test execution. On a new commit only the affected packages would run again.
- **apt step even on a warm hit.** When the Playwright cache hits, `install-deps` still runs `apt-get`, about 10–15s of the warm e2e job. Baking deps into a container image would remove it; I didn't, since that's not what a typical team does.
- **One clean pass only.** No flakes seen, but I didn't run the whole thing repeatedly. The e2e specs share one seeded database and run serially by design (`workers: 1`).
- **PR trigger untested.** I haven't exercised the `pull_request` path or cancel-in-progress, because no PR exists.

## Cloudflare CI

The pipeline is in `cf-ci/turbo-shop/`: `src/pipeline.ts`, plus `image/Dockerfile` and `image/start-postgres`. It runs as Worker and Workflow `synth-turbo-shop-ci` on account `8c277810…`, and `/health` returned `"github":200`. It was measured on project commit `527fefe` (the same SHA as the green GHA run). I didn't change `src/index.ts`, the project repo or `.github/`.

### Pipeline shape

Every check runs on the custom image `cf-workflows/turbo-shop-ci@sha256:0d598529…` with `standard-4`, except the two setup steps that use `workflows/node`. The image has Node 26.14 + pnpm 12.21 (the project's pins; `workflows/node` is Node 24), Postgres 17, git and Playwright 1.65.2's headless Chromium shell with its system deps.

- `download code` (`ci.source()`, `workflows/node`): shallow clone of the SHA. Not cached.
- `collect manifests` (plain `step.runner`, `workflows/node`): copies every `package.json`, plus `pnpm-lock.yaml` and `pnpm-workspace.yaml`, into `deps/` and outputs it. Not cached; it takes about 3s.
- `cf/install` (`pnpm install --frozen-lockfile` in `deps/`, then every `node_modules` is moved into one `modules` output): `cache: { key }`. The key covers the hash of the manifests output, so editing code keeps the install cache. It has 2 retries.
- `cf/format` (`pnpm format:check`): `cache: { key }`.
- `cf/lint` (`pnpm lint`): `cache: { key }`.
- `cf/typecheck` (`pnpm typecheck`): `cache: { key }`.
- `cf/test` (`pnpm test`): not cached.
- `cf/integration` (`start-postgres && pnpm test:integration`): not cached. Postgres 17 starts inside the step on :5433 with user `turbo`, the same as the GHA service.
- `cf/e2e` (`start-postgres && pnpm build && pnpm e2e`): not cached, `timeoutMinutes: 20`.

Each check first moves the restored `node_modules` folders next to their `package.json` (`mv`, which is instant). The six checks then run in parallel, like GHA's three jobs but split one level further. On GHA, format, lint, typecheck and unit tests run sequentially in a single `checks` job.

### Onboarding friction log

It took 7 workflow runs (5 to the first green, then a cold and a warm measurement run), 6 `wrangler deploy`s (2 of them just to change a cache key), 1 image build plus a size rebuild, and 1 image push (it needed 2 attempts).

1. **The starter's install can't cache a pnpm workspace.** It only sees the root `package.json`, and `cache: false` would restore the whole repo with `node_modules` into every check. Fix (no failed run): I wrote my own `collect manifests` → `install` pair with `outputs`/`inputs`, about 25 lines in `pipeline.ts`.
2. **Node 26, Postgres and Playwright deps aren't in any stock image.** Fix: I built a custom image with `docker build --platform linux/amd64 --secret id=ca,src=$SSL_CERT_FILE`, so the WARP CA is not kept in the image. I validated it locally by running install, integration and build+e2e inside the amd64 container (all green, about 10 min under emulation). I then switched Playwright to `--only-shell`, which shrank the image from 2.3 GB to 458 MB.
3. **Push.** `wrangler containers push registry.cloudflare.com/<acct>/cf-workflows/turbo-shop-ci:1` worked, but the first attempt failed on a big layer with `net/http: timeout awaiting response headers`; a plain retry succeeded. Both the `cf-workflows/` path prefix and the fact that `repository` means only the part after it came from other projects' notes, not from the template.
4. **Run 1 (`cf_3a311f0f…`) errored.** `cf/install` failed with `Image not found … make sure you have pushed the image, you have set a digest on it, and have created an application with it`. The digest wrangler prints is the OCI index (856 bytes, buildx attestation). Fix: I used the linux/amd64 manifest digest from `docker buildx imagetools inspect` and redeployed.
5. **Run 2 (`cf_83b9c1eb…`) failed the same way, but it still used the old digest.** A deploy takes a minute or two to reach new runs. The only fix was to wait.
6. **Run 3 (`cf_6cebb23f…`) still said "Image not found", now with the right digest.** The image also has to be prepared through `POST /accounts/<acct>/containers/image-preparations {"image": "<registry>@<digest>"}`, which has no wrangler command. I knew this from the cf-ticketing and expo-habits reports. I called it with `wrangler auth token` and polled until it went from `pending` to `ready` (about 40s).
7. **Run 4 (`cf_15844ac3…`): install passed, all 6 checks failed.** The errors were `ERR_PNPM_NO_IMPORTER_MANIFEST_FOUND` and `Command "lint" not found`. Restoring the `modules` output with `path: "repo"` on top of the source output does not merge; it clobbers `repo/`. Fix: I restore `modules` to its own folder and `mv` each `node_modules` into `repo/` at the start of every check. That failed `cf/format` result was cached under its key, so I bumped the key.
8. **Run 5 (deploy 5): green on the first working try.** All 6 checks passed with 184 unit, 46 integration and 10/10 e2e tests. Nothing in the project had to change for Linux or the runner: Next.js 16 builds, `next start` on 3100/3101, Postgres in-container and headless Chromium all worked.
9. **Measurement.** I bumped the cache key (deploy 6), then ran cold (run 6) and warm (run 7).

### Platform gaps

- **No service containers.** Postgres is baked into the custom image and started per check by `start-postgres` (about 2s). This is equivalent for this project.
- **No turbo/pnpm-store/Next build cache across runs.** Only whole-step results and outputs can be cached. Unlike GHA's `.turbo` cache, the `test`, `integration` and `e2e` checks re-run all their work on the warm run, and every check re-runs `tsc` on the packages it depends on.
- **No downloadable artifacts on failure.** GHA uploads `playwright-report` and `test-results`; here only the last 16 KiB of the log reaches the GitHub check. I did not replicate it.
- **Custom images need two undocumented steps:** use the platform manifest digest, not the one `docker push` prints, and call the image-preparations API, which has no CLI.
- **No push/PR triggers and no `concurrency`.** Runs start with `npm run ci`.
- **Docker daemon:** not needed (the project ships no image), so I didn't try it.

### Timings

- **Total** is instance `queued` → end of the `finish cf/summary` step.
- **Per check** is its `step.runner` step, from `wrangler workflows instances describe --json`.
- **GHA** values are per job from `gh run view --json jobs` (job runtime). GHA's `checks` job covers format, lint, typecheck and test together.

| Step / check | CF cold | CF warm | GHA job | GHA cold | GHA warm |
|---|---|---|---|---|---|
| download code | 7.2s | 7.9s | (checkout, per job) | | |
| collect manifests | 3.5s | 3.3s | | | |
| cf/install | 19.6s | 0.4s (cached) | (pnpm install, per job) | | |
| cf/format | 58.2s | 0.3s (cached) | checks | 41s | 22s |
| cf/lint | 64.4s | 0.3s (cached) | checks | (same job) | |
| cf/typecheck | 67.1s | 0.3s (cached) | checks | (same job) | |
| cf/test | 67.2s | 16.2s | checks | (same job) | |
| cf/integration | 73.3s | 18.2s | integration | 34s | 26s |
| cf/e2e | 94.5s | 75.8s | e2e | 77s | 57s |
| **Total** | **130.7s** | **91.9s** | run wall | **81s** | **63s** |

- **Cold run:** `cf_bf9e2ca13dc18056a771cc19d5eb6d46f5cd04a526f66b891d407c762ddc6c9a`, https://dash.cloudflare.com/8c27781009621cb0d142d841bd33a911/workers/workflows/synth-turbo-shop-ci/instance/cf_bf9e2ca13dc18056a771cc19d5eb6d46f5cd04a526f66b891d407c762ddc6c9a
- **Warm run:** `cf_920ec89581a882ff6cf116ce960f85a05861b412a6ec2f90d524991cfbe14043`, https://dash.cloudflare.com/8c27781009621cb0d142d841bd33a911/workers/workflows/synth-turbo-shop-ci/instance/cf_920ec89581a882ff6cf116ce960f85a05861b412a6ec2f90d524991cfbe14043
- **GHA:** https://github.com/tomashobza/synth-turbo-shop/actions/runs/47117396811 (attempt 1 cold, attempt 2 warm)

Caveats:

- **Cold checks are dominated by first-use image start.** On the cold run, cheap checks like `cf/format` took 58s, against 11s in the uncached green run 5 a few minutes earlier. Most of the cold check time looks like pulling and booting the 458 MB custom image on six fresh machines in parallel; runs 5 and 7 had warm hosts. The cold critical path was download 7s → manifests 3.5s → install 20s → e2e 95s.
- **The warm numbers mix cached and real work.** `install`, `format`, `lint` and `typecheck` were reused from the step cache (no container ran). `test`, `integration` and `e2e` did all their work again. On GHA's warm rerun, every task was a Turbo cache replay and no test ran. So the comparison is unfavourable to CF on tests, and favourable on the cached checks.
- **Not measured:** image push time and preparation (one-time). No repeated runs, so I have no variance or flake data.
