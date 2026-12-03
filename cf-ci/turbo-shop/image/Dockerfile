# CI image for tomashobza/synth-turbo-shop: the project's pinned Node 26 + pnpm 12,
# Postgres 17 (same major as the GHA service) and Playwright's headless Chromium shell with its system deps.
FROM node:26-trixie-slim

ENV DEBIAN_FRONTEND=noninteractive \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    NEXT_TELEMETRY_DISABLED=1 \
    TURBO_TELEMETRY_DISABLED=1

RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates curl jq postgresql-17 \
 && rm -rf /var/lib/apt/lists/*

# note: the ca secret is only for building behind WARP's TLS interception; it is not copied into the image
RUN --mount=type=secret,id=ca,required=false \
    export NODE_EXTRA_CA_CERTS=/run/secrets/ca; \
    npm install -g pnpm@12.21.0 \
 && npx -y playwright@1.65.2 install --with-deps --only-shell chromium \
 && rm -rf /var/lib/apt/lists/* /root/.npm

COPY start-postgres /usr/local/bin/start-postgres
RUN chmod +x /usr/local/bin/start-postgres
