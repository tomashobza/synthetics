Build project `cf-ticketing` at /Users/tomashobza/code/synthetics/projects/cf-ticketing (its own git repo).

Spec: an event ticketing platform on the Cloudflare Developer Platform, TypeScript strict, pnpm workspace.
- `apps/api`: Hono Worker. REST API for venues/events/orders, input validation (valibot or zod), auth via signed API tokens (crypto.subtle HMAC).
- Durable Object per event (`EventInventory`) owning seat map and holds: hold seats with TTL, alarms expire holds, SQLite storage in the DO, prevents double-booking under concurrency.
- Cloudflare Workflow `CheckoutWorkflow`: reserve seats -> charge via payment provider interface (fake provider in dev/test, with retryable and non-retryable failures) -> confirm in D1 -> issue tickets (ticket JSON + QR payload in R2) -> enqueue notification; compensation releases holds on failure.
- D1 for venues/events/orders with migrations in `migrations/`; KV cache for public event listings with invalidation.
- `apps/notifications`: separate Worker consuming a Queue, rendering email templates, sending via a fake mail provider interface, with DLQ handling.
- `apps/web`: small static frontend served by Workers static assets (event list, seat picker) talking to the API, plain TS + Vite build.
- `packages/shared`: shared types/schemas.
- Tests: @cloudflare/vitest-pool-workers for Workers/DO/Workflow/Queue tests, plus pure unit tests. Lint (eslint or biome), format check, `tsc --noEmit`, `wrangler types` output checked in, `wrangler deploy --dry-run` as the build check for each worker. `wrangler dev` must work locally on your ports. No real deploys, no CF account needed.
