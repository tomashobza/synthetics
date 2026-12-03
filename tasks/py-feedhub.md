Build project `py-feedhub` at /Users/tomashobza/code/synthetics/projects/py-feedhub (its own git repo).

Spec: an RSS/Atom feed aggregator and reader backend in Python 3.12+, managed with uv (pyproject.toml, uv.lock, .python-version).
- FastAPI app: users with JWT auth (argon2 or bcrypt hashing), subscriptions, folders/tags, entry listing with pagination and filters, read/starred state, OPML import/export, full-text search with Postgres tsvector.
- SQLAlchemy 2.x async + asyncpg, Alembic migrations.
- Background fetcher on Redis (arq or a small custom Redis queue): scheduled polling with per-feed backoff, conditional GET (ETag/Last-Modified), parse RSS 2.0 / Atom / JSON Feed, HTML sanitization, dedup by guid/link hash.
- typer CLI for admin tasks (create user, refresh feed, import OPML).
- Tests with pytest + pytest-asyncio: unit (parsers with fixture feeds, sanitizer, backoff), API tests, integration against real Postgres (host 5435) and Redis (host 6380) via docker compose; HTTP fetching mocked (respx or a local test server). Coverage via pytest-cov with a threshold.
- `ruff check`, `ruff format --check`, `mypy --strict` (or pyright) passing. Dockerfile for the app. docker compose for dev services.
