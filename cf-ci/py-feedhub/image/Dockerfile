# CI image for synth-py-feedhub on Cloudflare CI: Python 3.13 + uv (the versions the project pins)
# plus Postgres 17 and Redis, which the tests start in-container because runners have no
# service containers.
FROM python:3.13-slim-trixie
COPY --from=ghcr.io/astral-sh/uv:0.13.12 /uv /usr/local/bin/uv
RUN set -eux; \
    apt-get update -qq; \
    apt-get install -y -qq --no-install-recommends postgresql-17 redis-server > /dev/null; \
    rm -rf /var/lib/apt/lists/*
COPY start-services /usr/local/bin/start-services
