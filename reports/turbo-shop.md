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
