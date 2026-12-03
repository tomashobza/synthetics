Build project `turbo-shop` at /Users/tomashobza/code/synthetics/projects/turbo-shop (its own git repo).

Spec: an e-commerce monorepo with Turborepo + pnpm workspaces, TypeScript strict.
- `apps/web`: Next.js (latest stable, App Router) storefront: catalog with categories and search, product pages, cart (server actions), checkout with a fake payment provider, order confirmation, account pages with email/password auth (hashed passwords, session cookies).
- `apps/admin`: second Next.js (or Vite React) app: product CRUD, inventory, order list, promotions.
- `packages/core`: pure domain logic: pricing, promotions engine (percentage, fixed, buy-X-get-Y, stacking rules), tax, inventory reservation, money as integer minor units. Heavily unit-tested (vitest).
- `packages/db`: Drizzle ORM schema + migrations for Postgres, seed script, repositories. Integration tests against real Postgres on host port 5433 (docker compose).
- `packages/ui`: shared React component library with vitest + Testing Library tests.
- `packages/config`: shared eslint + tsconfig presets.
- Playwright e2e (chromium) covering browse -> add to cart -> checkout, and admin product creation, run against production builds (`next build && next start`) with a seeded DB.
- turbo.json tasks: build, lint, typecheck, test, test:integration, e2e with correct dependsOn/outputs/env so caching works. Root scripts for each. Prettier format check.
