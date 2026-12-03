# synthetics

A corpus of real, working, medium-to-large software projects used to benchmark CI systems
(GitHub Actions vs. Cloudflare CI): run time, caching behaviour, and onboarding friction.

Each project is its own GitHub repo, included here as a git submodule. Every project has real
tests, lint, typecheck and build, documented in its README "Development" section.

| project | stack | services | repo |
|---|---|---|---|
| [cf-ticketing](projects/cf-ticketing) | Workers, Durable Objects, Workflows, D1, KV, R2, Queues, Hono, pnpm | none (workerd/miniflare) | [synth-cf-ticketing](https://github.com/tomashobza/synth-cf-ticketing) |
| [rust-logq](projects/rust-logq) | Rust workspace, axum, clap, proptest, criterion | none | [synth-rust-logq](https://github.com/tomashobza/synth-rust-logq) |
| [turbo-shop](projects/turbo-shop) | Turborepo, 2x Next.js, Drizzle, Playwright | Postgres | [synth-turbo-shop](https://github.com/tomashobza/synth-turbo-shop) |
| [go-taskq](projects/go-taskq) | Go, pgx, Prometheus, golangci-lint, Docker | Postgres | [synth-go-taskq](https://github.com/tomashobza/synth-go-taskq) |
| [py-feedhub](projects/py-feedhub) | Python, uv, FastAPI, SQLAlchemy async, Alembic, mypy strict | Postgres, Redis | [synth-py-feedhub](https://github.com/tomashobza/synth-py-feedhub) |
| [kt-ledger](projects/kt-ledger) | Kotlin, Spring Boot, Gradle multi-module, Flyway, Testcontainers | Docker (Testcontainers Postgres) | [synth-kt-ledger](https://github.com/tomashobza/synth-kt-ledger) |
| [expo-habits](projects/expo-habits) | Expo / React Native, expo-router, expo-sqlite, jest-expo | none | [synth-expo-habits](https://github.com/tomashobza/synth-expo-habits) |
| [compose-chat](projects/compose-chat) | TS gateway + Go history + Python moderation + React/nginx, docker compose e2e | Postgres, Redis, compose stack | [synth-compose-chat](https://github.com/tomashobza/synth-compose-chat) |

```sh
git clone --recurse-submodules git@github.com:tomashobza/synthetics.git
```

`BRIEF.md` and `tasks/` are the specs the projects were built from.
