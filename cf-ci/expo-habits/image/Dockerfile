# CI runner image for expo-habits: the Node version pinned in the project's .nvmrc (26),
# plus git and certificates for the checkout step.
FROM node:26.13.1-trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*
