# Runner image for synth-cf-ticketing CI: the project pins Node 26 (.nvmrc) and pnpm 12
# (packageManager), and Node 26 no longer ships corepack, so both are baked in here.
FROM node:26.11.1-bookworm-slim
# The WARP CA is only needed while building on a laptop behind Zero Trust; it is not kept.
RUN --mount=type=secret,id=ca,required=false \
    if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
    apt-get update -qq \
    && apt-get install -y -qq --no-install-recommends ca-certificates > /dev/null \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g --no-fund --no-audit pnpm@12.21.0 \
    && npm cache clean --force \
    && node --version && pnpm --version
