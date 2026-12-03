# syntax=docker/dockerfile:1
# CI runner image for compose-chat: the toolchains the project pins, plus the
# Postgres/Redis it tests against, plus Docker for the compose-based e2e job.
FROM debian:trixie-slim

ARG NODE_VERSION=26.11.1
ARG PNPM_VERSION=12.21.0
ARG GO_VERSION=1.27.4
ARG MIGRATE_VERSION=v4.19.0

ENV DEBIAN_FRONTEND=noninteractive
RUN --mount=type=secret,id=extra_ca,required=false \
    apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl gnupg git jq xz-utils build-essential procps iproute2 iptables redis-server \
    && if [ -s /run/secrets/extra_ca ]; then cp /run/secrets/extra_ca /usr/local/share/ca-certificates/extra.crt; fi \
    && update-ca-certificates \
    && install -d /etc/apt/keyrings \
    && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc | gpg --dearmor -o /etc/apt/keyrings/pgdg.gpg \
    && echo "deb [signed-by=/etc/apt/keyrings/pgdg.gpg] https://apt.postgresql.org/pub/repos/apt trixie-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
    && curl -fsSL https://download.docker.com/linux/debian/gpg | gpg --dearmor -o /etc/apt/keyrings/docker.gpg \
    && echo "deb [signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/debian trixie stable" > /etc/apt/sources.list.d/docker.list \
    && apt-get update && apt-get install -y --no-install-recommends \
      postgresql-18 docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin \
    && rm -f /usr/local/share/ca-certificates/extra.crt && update-ca-certificates --fresh > /dev/null \
    && rm -rf /var/lib/apt/lists/*

RUN --mount=type=secret,id=extra_ca,required=false \
    export CURL_CA_BUNDLE=/etc/ssl/certs/ca-certificates.crt; \
    if [ -s /run/secrets/extra_ca ]; then cat /etc/ssl/certs/ca-certificates.crt /run/secrets/extra_ca > /tmp/ca.pem; export CURL_CA_BUNDLE=/tmp/ca.pem; fi; \
    curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" | tar -xJ -C /usr/local --strip-components=1 \
    && curl -fsSL "https://go.dev/dl/go${GO_VERSION}.linux-amd64.tar.gz" | tar -xz -C /usr/local \
    && curl -fsSL "https://github.com/golang-migrate/migrate/releases/download/${MIGRATE_VERSION}/migrate.linux-amd64.tar.gz" | tar -xz -C /usr/local/bin migrate \
    && NODE_EXTRA_CA_CERTS=/tmp/ca.pem npm install -g "pnpm@${PNPM_VERSION}" \
    && rm -f /tmp/ca.pem

ENV PATH=/usr/local/go/bin:/root/go/bin:$PATH GOTOOLCHAIN=local

# Postgres and Redis on the same ports the compose stack and the test defaults use.
RUN sed -i "s/^#\?port = .*/port = 5437/" /etc/postgresql/18/main/postgresql.conf \
    && echo "host all all 127.0.0.1/32 scram-sha-256" >> /etc/postgresql/18/main/pg_hba.conf \
    && pg_ctlcluster 18 main start \
    && su postgres -c "psql -p 5437 -c \"CREATE ROLE chat LOGIN PASSWORD 'chat'\" -c 'CREATE DATABASE chat OWNER chat'" \
    && pg_ctlcluster 18 main stop
COPY start-services /usr/local/bin/start-services
