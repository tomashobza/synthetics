# CI image for synth-go-taskq on Cloudflare CI: the Go toolchain pinned in
# go.mod, golangci-lint, make, and a Postgres server the tests start in-container
# (runners have no service containers).
FROM golang:1.27.4-trixie

ARG GOLANGCI_LINT_VERSION=v2.15.0
RUN --mount=type=secret,id=ca,required=false \
    set -eux; \
    if [ -s /run/secrets/ca ]; then export SSL_CERT_FILE=/run/secrets/ca CURL_CA_BUNDLE=/run/secrets/ca; fi; \
    apt-get update -qq; \
    apt-get install -y -qq --no-install-recommends make postgresql-17 > /dev/null; \
    rm -rf /var/lib/apt/lists/*; \
    GOBIN=/usr/local/bin go install github.com/golangci/golangci-lint/v2/cmd/golangci-lint@${GOLANGCI_LINT_VERSION}; \
    rm -rf /root/.cache /go/pkg/mod; \
    golangci-lint version

COPY start-postgres /usr/local/bin/start-postgres
ENV GOTOOLCHAIN=local
