Build project `rust-logq` at /Users/tomashobza/code/synthetics/projects/rust-logq (its own git repo).

Spec: a structured log ingestion and query engine. Cargo workspace, pinned stable toolchain via rust-toolchain.toml, edition 2024.
- `logq-core`: log record model, parsers for JSON lines, logfmt, Apache/Nginx combined; timestamps; field types.
- `logq-query`: a small query language (e.g. `level=error and status>=500 | stats count() by service | sort -count | head 10`): lexer, parser with good error messages and spans, planner, evaluator; filters, regex match, time ranges, aggregations (count/sum/avg/p50/p99), group-by.
- `logq-store`: on-disk append-only segment format with compressed blocks (pure-Rust compression preferred), per-segment min/max time + field index for pruning, compaction, crash-safe writes (fsync, checksums), tested with tempdirs.
- `logq-server`: axum HTTP server: NDJSON ingest, query endpoint, health, graceful shutdown; rustls only (no openssl) so it cross-compiles cleanly.
- `logq-cli` (`logq` binary, clap): ingest files, run queries, tail, output as table/json.
- Tests: unit tests, proptest property tests (parser round-trip, store write/read), integration tests for server and CLI (assert_cmd), doc tests. Criterion benches that compile (`cargo bench --no-run`). `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test --workspace`, `cargo build --release`. Optionally a `cargo deny` config. Keep the dep tree reasonable.
