# rust-logq: final report

**Status: done. Every README Development command passes from a clean checkout (`git clean -xfd`, then setup).**

Location: `projects/rust-logq`. It is its own git repo on `main` with **7 commits**. Nothing is pushed and there is no `.github/`.

## What was built
A Cargo workspace on edition 2024, with the toolchain pinned to 1.99.0 in `rust-toolchain.toml`. It has five crates:
- **logq-core**: the `LogRecord`/`Value` model, and RFC3339/CLF/epoch timestamp and duration parsing (written by hand, no date crate). It has parsers for JSON lines (nested objects are flattened), logfmt (parser and encoder), and Apache/Nginx combined/common logs. It auto-detects the format, normalises level, message and timestamp, and defines the scan predicates (`TimeRange`, `FieldHint`).
- **logq-query**:
  - A lexer with byte spans and a recursive-descent parser. It supports and/or/not, implicit AND, `~`/`!~` regex, `in`, `exists()` and free-text search.
  - A canonical pretty-printer.
  - A planner that resolves `-1h`/`now` times, compiles regexes, checks column names with "did you mean" hints, pushes down leading `where` stages, and extracts the time range and field hints.
  - A streaming executor with `where`, `stats` (count/sum/avg/min/max/distinct/pNN by field or `bin()`), `sort`, `head` (stops the scan early), `tail` and `fields`.
  - Errors are rendered with a caret under the problem.
- **logq-store**:
  - Append-only segments made of LZ4 blocks (lz4_flex, pure Rust). Each block has a CRC32 on its header and on its payload.
  - A footer with min/max time, a block index and a per-field value index with a cardinality cap. Scans use it to skip segments and blocks.
  - fsync on every block, and fsync of the directory on rename/delete.
  - Torn-tail recovery when a store is opened. Unreadable segments are moved aside.
  - Compaction writes a temp file, renames it into place, and records which segments it replaces. An interrupted compaction is finished on the next open.
  - Retention, and an exclusive directory lock (`File::try_lock`).
- **logq-server**:
  - An axum server with NDJSON/logfmt/CLF ingest, `GET`/`POST` query, health, stats, fields and compact endpoints.
  - Optional HTTPS through axum-server with rustls and the ring provider. There is no openssl or aws-lc in the tree, and cargo-deny enforces this.
  - Background compaction and retention.
  - Graceful shutdown on SIGINT/SIGTERM: it drains requests, then seals the store.
  - Also includes the `Engine` code shared with the CLI.
- **logq-cli** (`logq` binary, clap): `ingest` (files or stdin), `query` (table/json/ndjson/csv output, `--explain`, `--start`/`--end`), `tail` (`-n`, `--follow`, handles truncated files and partial lines), `parse`, `stats`, `fields` and `compact`. Each command works on a local data directory, or against a server with `--server`.

**Tests: 156 in total.**
- 99 unit tests.
- 43 integration tests:
  - proptest: parser print/parse round-trip, logfmt round-trip, timestamp and duration round-trips, codec round-trip, store write → reopen → read (with and without compaction), and "never panics" fuzzing.
  - Store crash-safety tests in temp directories.
  - Server end-to-end tests over real sockets: TLS with an rcgen certificate, a second server on a locked directory, and SIGTERM sent to the real binary.
  - CLI tests with assert_cmd, including an in-process server for remote mode and a `tail --follow` test.
- 14 doc tests.

Criterion benchmarks cover the parsers, the query engine, the codec and the store. They build with `--no-run` and also ran briefly without errors.

**LOC:** 11,385 using the BRIEF formula (10,889 lines of `.rs`).

## Development commands (verified from a clean state on macOS arm64)
| step | command | result |
|---|---|---|
| setup | `rustup show active-toolchain && cargo fetch --locked` | PASS |
| fmt | `cargo fmt --all -- --check` | PASS |
| lint | `cargo clippy --workspace --all-targets --locked -- -D warnings` | PASS |
| typecheck | `cargo check --workspace --all-targets --locked` | PASS |
| unit | `cargo test --workspace --lib --bins --locked` | PASS (99) |
| integration | `cargo test --workspace --test '*' --locked` | PASS (43) |
| doc tests | `cargo test --workspace --doc --locked` | PASS (14) |
| all tests | `cargo test --workspace --locked` | PASS (156) |
| benches compile | `cargo bench --workspace --no-run --locked` | PASS |
| docs | `RUSTDOCFLAGS="-D warnings" cargo doc --workspace --no-deps --locked` | PASS |
| build | `cargo build --workspace --release --locked` | PASS |
| deny (optional) | `cargo deny check` | PASS (I installed cargo-deny 0.22.3 for this) |

Linux check: `cargo test --workspace` and clippy also pass inside the `rust:1.99` Docker image, which is **linux/arm64**. No external services are needed: there is no Docker Compose file, tests use ports assigned by the OS on 127.0.0.1, and the default server port is 8800.

## Decisions and anything unverified or shaky
- **Not verified on x86_64 Linux** or by actually cross-compiling. Only linux/arm64 in Docker was tested. `ring` still needs a C compiler for the target.
- **Tests that depend on timing:**
  - `tail_follow_prints_appended_lines` uses 200 ms polling with sleeps. I designed it to tolerate a slow start, but on a very loaded CI runner it could still be flaky.
  - The SIGTERM test only runs on Unix and calls the `kill` command.
  - It picks a port by binding port 0, releasing it, and reusing the number, so a collision is possible but unlikely.
- **Known limits, marked with `shortcut:` comments:**
  - Percentiles are exact, so every value is kept in memory.
  - Compaction merges each batch in memory. A batch is bounded by the segment size, 64 MiB by default.
  - `tail` reads the whole file on its first pass.
- **Durability:** records buffered in memory but not yet flushed are lost on a crash. The HTTP and CLI ingest paths always flush before they reply.
- **Format choices:** the segment footer uses its own binary encoding. JSON was not used because it would lose value types.
- **Dependencies:** `serde_json` has `float_roundtrip` enabled so floats survive a round trip without loss. cargo-deny warns about duplicate `syn` and `windows-sys` versions; these are only warnings.

## Suggested CI (not written)
- **Jobs:**
  - `fmt` (`cargo fmt --check`).
  - `clippy` (`-D warnings`).
  - `test`: unit, integration and doc tests. They can run as separate steps or as one `cargo test --workspace --locked`.
  - `bench-build` (`cargo bench --no-run`).
  - `docs` (`cargo doc`, with `RUSTDOCFLAGS=-D warnings`).
  - `build-release`.
  - `cargo-deny`: the advisories check needs network access. Install with `taiki-e/install-action` or use `EmbarkStudios/cargo-deny-action`.
- **Matrix:** ubuntu-latest (main), plus macos-latest for tests. Optional extras: a cross-compile build for aarch64-unknown-linux-gnu or musl, and a windows-latest build. The SIGTERM test already skips itself off Unix, but the Windows build has not been verified.
- **Caches:** `~/.cargo/registry`, `~/.cargo/git` and `target/`, keyed on `Cargo.lock`, the `rust-toolchain.toml` hash and the OS. `Swatinem/rust-cache` covers all of these. The toolchain installs automatically from `rust-toolchain.toml`.
- **Services:** none.
- **Other:** set `CARGO_TERM_COLOR=always`, and consider `PROPTEST_CASES` to tune how long the property tests run.

## CI

**Status:** green on `main` (HEAD = last of 3 CI commits). Workflow: `.github/workflows/ci.yml` (triggers: push to `main`, `pull_request`, `workflow_dispatch`; `concurrency` cancels superseded PR runs only; `permissions: contents: read`; `CARGO_INCREMENTAL=0`). The toolchain comes from `rust-toolchain.toml` via `rustup toolchain install`. Caching is `Swatinem/rust-cache@v2`, one cache per job.

Jobs (8, all parallel, `ubuntu-latest`):
- **Format**: `cargo fmt --all -- --check` (no cache).
- **Clippy**: `cargo clippy --workspace --all-targets --locked -- -D warnings` (rust-cache).
- **Test**: builds the tests, then runs three steps: unit (`--lib --bins`), integration (`--test '*'`, covering proptest, store crash-safety, server end-to-end with TLS and SIGTERM, CLI end-to-end with assert_cmd), and doc tests (rust-cache). There are no `services:` because the project needs none; tests use OS-assigned localhost ports.
- **Docs and benchmarks compile**: `RUSTDOCFLAGS=-D warnings cargo doc`, then `cargo bench --workspace --no-run` (rust-cache).
- **Dependency policy**: `EmbarkStudios/cargo-deny-action@v2`, checking advisories, bans (no openssl or aws-lc), licenses and sources.
- **Release build (matrix)**: three targets, `x86_64-unknown-linux-gnu`, `x86_64-unknown-linux-musl` (musl-tools) and `aarch64-unknown-linux-gnu` (cross gcc and arm64 libc headers). Each builds `logq` and `logq-server` with `--release --locked` and uploads them as an artifact (7-day retention). Rust-cache is keyed per target. The matrix is there because the project ships CLI and server binaries and claims a clean cross-build with no openssl.

### Onboarding friction log (3 pushes to green with stable caching)
1. **Push 1** (`ci: add GitHub Actions workflow`), run 47117350559. **Failed.** Only the `aarch64-unknown-linux-gnu` release build broke: the build script for `ring` failed with `/usr/include/stdint.h:26:10: fatal error: bits/libc-header-start.h: No such file or directory`.
   - Cause: I installed `gcc-aarch64-linux-gnu` with `--no-install-recommends`, which skips `libc6-dev-arm64-cross`, so the cross compiler had no target libc headers.
   - Fix: add `libc6-dev-arm64-cross` to the apt list.
   - The other 7 jobs passed first time. The project code needed no change for Linux x86_64. glibc, musl and aarch64 all build, and every test passes on the runner.
2. **Push 2** (`ci: install arm64 libc headers ...`), run 47118139066. **Green.** While measuring I found that the rust-cache keys were not stable.
   - I deleted all caches and reran (attempt 2, fully cold, green). Then I reran again (attempt 3). In attempt 3, Test, x86_64-gnu and aarch64 all got "No cache found" again.
   - Cause: rust-cache hashes every installed toolchain. The runner image's preinstalled `stable` was 1.100.1 on some runners and 1.100.0 on others (an image rollout was in progress), so the key alternated between two hashes.
   - Not a failure, but it made the warm cache miss about half the time.
3. **Push 3** (`ci: drop the runner's preinstalled stable toolchain so rust-cache keys are stable`), run 47120149810.
   - The fix runs `rustup toolchain uninstall stable` after installing the pinned toolchain, in every job that uses rust-cache. Now only 1.99.0 is part of the key.
   - **Green.** Attempt 1 was cold: new keys, and the log shows "No cache found" for all 6 cached jobs. Attempt 2 was warm: "full match: true" for all 6.

Totals: 3 pushes and 1 red run. One CI config bug (apt recommends), one cache-key stability issue, and no project code changes.

### Timings (run 47120149810, commit = current `main` HEAD)
https://github.com/tomashobza/synth-rust-logq/actions/runs/47120149810 (attempt 1 = cold, attempt 2 = warm rerun)

| job | cold (attempt 1) | warm (attempt 2) |
|---|---|---|
| Format | 12s | 13s |
| Clippy | 42s | 19s |
| Test | 72s | 33s |
| Docs and benchmarks compile | 183s | 142s |
| Dependency policy | 39s | 50s |
| Release build x86_64-unknown-linux-gnu | 110s | 68s |
| Release build x86_64-unknown-linux-musl | 115s | 78s |
| Release build aarch64-unknown-linux-gnu | 134s | 90s |
| **Run wall time** | **186s** | **148s** |

Earlier green run 47118139066, attempt 2, after manually deleting the caches (cold): wall time ≈ 4m05s, Docs and benchmarks 4m04s, Test 67s.

The critical path is **Docs and benchmarks compile** in both runs. The bench profile does a release build of the whole workspace, and rust-cache does not cache the workspace crates themselves. The release builds also stay at 70–90s warm, because the workspace crates are rebuilt and linked with thin LTO.

### Flaky or unverified
- No flaky failures in 6 job-runs of Test (3 runs × attempts). `tail_follow_prints_appended_lines` relies on timing (200 ms polling) and is the one to watch.
- The aarch64 and musl binaries are built but never executed. There is no qemu smoke test.
- I did not open a PR to exercise the `pull_request` trigger, so the concurrency cancellation for PRs is untested.
- Uninstalling the image's `stable` is a workaround for how rust-cache computes its key. If a future job needs `stable`, it must install it itself.
