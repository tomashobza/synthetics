Build project `compose-chat` at /Users/tomashobza/code/synthetics/projects/compose-chat (its own git repo).

Spec: a polyglot multi-service team chat backend orchestrated with docker compose. The point is multi-service integration: several languages, each service with its own Dockerfile and tests, plus a full-stack e2e suite against `docker compose up`.
- `services/gateway` (TypeScript, Node, Fastify + ws): WebSocket + REST gateway, JWT auth, channels, fan-out via Redis pub/sub, presence/typing, rate limiting.
- `services/history` (Go): stores and serves message history from Postgres, cursor pagination, edits/deletes, reactions, full-text search; consumes messages from a Redis stream.
- `services/moderation` (Python, FastAPI, uv): rule-based classification (profanity/spam/link checks, configurable rules, no ML downloads) returning verdicts the gateway enforces.
- `services/web` (small Vite + React client) served by nginx, which also reverse-proxies the gateway.
- `docker-compose.yml` (+ dev override) with Postgres (host 5437), Redis (host 6381), healthchecks, a migrations job; all other host ports in 9200-9299. Compose project name `compose-chat`.
- `e2e/` (TypeScript, vitest) against the running stack: register/login, join channel, two WebSocket clients exchange messages, moderation blocks a message, history pagination, reconnect.
- Each service: lint + format + typecheck + unit tests in native tooling (eslint/tsc/vitest; gofmt/go vet/go test; ruff/mypy/pytest). A root Makefile with the targets CI will call (e.g. `make test-gateway`, `make e2e`). `docker compose build` must succeed.
