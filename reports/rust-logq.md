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

## Cloudflare CI

**Status: green.** Commit `78e4fa19b4c5d3a1c0640c9e9a876ab74dc28549` (the same `main` HEAD as the green GHA run 47120149810). The pipeline is in `cf-ci/rust-logq/`: Worker and Workflow `synth-rust-logq-ci` on account 8c27781009621cb0d142d841bd33a911. Only `src/pipeline.ts` was edited, plus the project names in `wrangler.jsonc` and `package.json`. `src/index.ts` is unchanged. No project changes were needed, and `.github/` was not touched.

### Pipeline shape
Every step uses image `workflows/node` and size `standard-4`. Every step except `download code` gets `RUSTUP_HOME=/workspace/rustup` and `CARGO_HOME=/workspace/cargo`, and puts `/workspace/cargo/bin` on PATH.
- **download code**: from `ci.source()`, the template's clone step (repo/, not cached).
- **cf/toolchain**:
  - Installs rustup, the Rust version from `rust-toolchain.toml` (1.99.0, minimal profile, rustfmt and clippy), the musl and aarch64 targets, and the prebuilt `cargo-chef` 0.1.78 and `cargo-deny` 0.22.3 binaries.
  - Outputs `rustup/` and `cargo/`.
  - `cache` is keyed by the command, which contains the channel. It has no repo input, so the cache survives across commits.
  - Why: a team would install the pinned toolchain the way GHA does. Caching it as a step output is this platform's equivalent of rust-cache's toolchain caching. I chose this over a custom image: pushing a ~1.5 GB Rust image from the Mac is known to time out on large layers, and it needs an image rebuild for every toolchain bump.
- **cf/recipe**: `cargo chef prepare`, which turns the workspace manifests and Cargo.lock into `recipe.json` (output; cached).
- **cf/deps-<check>**:
  - Runs `cargo chef cook …` for each check, in an empty `repo/` that holds only `recipe.json`.
  - Outputs `repo/target` and `cargo/registry`.
  - `cache` is keyed by the recipe's hash, so it stays cached until a manifest or the lockfile changes. This is the equivalent of the per-job `Swatinem/rust-cache` on GHA.
  - Cook flavours: `--clippy --all-targets` for clippy, `--all-targets` for test, `--check` plus `--profile bench --benches` for docs-benches, and `--release --target T -p logq-cli -p logq-server` for each build.
- The checks below restore repo, toolchain and their cooked target and registry. None of them is cached: they are the real work, and GHA reruns them too.
  - **cf/fmt**: `cargo fmt --all -- --check`.
  - **cf/deny**: `cargo deny check advisories bans licenses sources`.
  - **cf/clippy**: `cargo clippy --workspace --all-targets --locked -- -D warnings`.
  - **cf/test**: `cargo test --no-run`, then the unit, integration (`--test '*'`) and doc tests. The same commands as the GHA Test job.
  - **cf/docs-benches**: `RUSTDOCFLAGS='-D warnings' cargo doc --workspace --no-deps`, then `cargo bench --workspace --no-run`.
  - **cf/build-{x86_64-unknown-linux-gnu, x86_64-unknown-linux-musl, aarch64-unknown-linux-gnu}**: `cargo build --release --target T -p logq-cli -p logq-server`, with the same `CC_*` and linker env vars as GHA. It runs `apt-get install musl-tools` or `gcc-aarch64-linux-gnu libc6-dev-arm64-cross` in both the deps step and the build step. The binaries are copied to `repo/dist` and saved as the step output `binaries`, which stands in for GHA's `upload-artifact` (7-day retention).
- **Parallel shape:** toolchain and download run in parallel, then recipe, then 8 parallel lanes (fmt, deny, and 6 lanes of deps → check). This matches GHA's 8 parallel jobs.
- **Check names:** cooking dependencies adds 8 `cf/deps-*` GitHub checks next to the 8 real ones. A team might prefer them hidden.

Fingerprint check: I temporarily added `CARGO_LOG=…fingerprint` and counted the compiled units. On warm runs, only the workspace crates compile: 5 units for test, build and clippy, 9 for docs-benches. The cooked dependencies are not rebuilt, even though restored files get fresh mtimes.

### Onboarding friction log
**7 deploys and 7 runs in total; the pipeline itself was green on the first run.** In order:
1. **Deploy 1, run 1 (cold 1)**, `cf_52c3d733…`: **green on the first try**, in 1113s.
   - All of the extra time was in `cf/recipe`, which took **771s**. Its command, `cargo chef prepare`, takes 0.1s (measured later), and the step took 18s and 11s in later runs.
   - The cause is not visible. No log lines appeared, and the 12+ minutes sat inside the runner step: container start, input restore, or output save. It did not happen again. Recorded as a one-off platform stall on the first heavy step of a newly deployed workflow.
2. **Run 2 (warm 1)**, `cf_4208a2b6…`: **failed**. `cf/build-aarch64-unknown-linux-gnu` failed before running its command, while restoring inputs:
   `charm restore: /workspace/cargo/registry/cache/index.crates.io-…/anstream-1.0.1.crate: contents don't match the hash in the tree file`.
   - The same cached output restored fine in the run before and in every run after. This is a platform restore-integrity flake, not a pipeline bug.
   - I changed nothing. The check has `retries: 0`, the template's default for checks, so the run failed.
3. **Deploy 2, run 3** (diagnostics): I added unit-count logging. The run silently used the **previous** version (same `versionId`), because a new deploy takes minutes to reach new runs, as the template warns. This is friction: there is no way to know which version a run will get, except to wait or check `versionId` afterwards.
4. **Deploy 3** (cache salt `rust-ci-2`, plus `date` around `chef prepare`). After waiting about 4 minutes:
   - **run 4 (cold 2)**, `cf_a8ba9908…`: green, recipe 18s.
   - **run 5 (warm 2)**, `cf_eff9e4bb…`: green.
5. **Deploys 4–5** (fingerprint diagnostics; the first one failed `tsc` because of a duplicate `env` key and was never deployed), **run 6** `cf_4ab703fa…`: green. It confirmed that no dependencies were rebuilt.
6. **Deploy 6** (the final `pipeline.ts`, with diagnostics and `date` removed), **run 7** `cf_b3b5091a…`: green in 136s.
   - `cf/recipe` reran because its command changed, and produced a byte-identical `recipe.json`. All deps-* steps were therefore reused, which confirms that the cache key is content-addressed.

No step needed changes to `src/index.ts`. There were no toolchain or apt problems: `curl`, `xz`, `apt-get` and build-essential in `workflows/node` were all enough. The aarch64 libc-headers lesson from GHA was applied up front.

### Platform gaps compared with GHA
- **No push or PR trigger.** Runs start with `npm run ci`, so there is no equivalent of the `concurrency` or `workflow_dispatch` setup.
- **No restore-by-prefix cache.** Here a cache is all-or-nothing per step. On GHA, rust-cache restores the closest older cache after a Cargo.lock change. On CF, a lockfile change makes every deps-* step cold again. I worked around it with cargo-chef recipes, which is extra machinery a Rust team must know about.
- **No artifact upload UI.** Binaries are step outputs with 7-day retention. You reach them through the run's outputs, not through a download link on the check.
- **No retry of an infrastructure flake** (the restore hash mismatch) unless the check sets `retries`. Retries rerun the command, and a retried check is then not cached.
- `cargo-deny-action` (a Docker action) has no equivalent. I used the prebuilt binary in the toolchain step instead, which is simpler anyway.

### Timings (seconds)
- CF times come from `wrangler workflows instances describe`: runner step start → end.
- For checks that have a deps step, the cell shows deps + check = lane.
- The total is from instance `queued` to the end of `finish cf/summary`.
- The GHA numbers are from run 47120149810 (attempt 1 cold, attempt 2 warm).

| check | CF cold (run 4) | CF warm (run 5) | GHA cold | GHA warm |
|---|---|---|---|---|
| download code | 5.8 | 6.2 | (checkout, in each job) | |
| toolchain | 30.1 | 0.3 (cached) | (in each job) | |
| recipe | 17.8 | 0.4 (cached) | – | – |
| fmt | 11.5 | 10.8 | 12 | 13 |
| deny | 25.8 | 12.3 | 39 | 50 |
| clippy | 49.1 + 12.8 = 61.9 | 0.4 + 16.6 = 17.0 | 42 | 19 |
| test | 57.6 + 42.3 = 99.9 | 0.4 + 23.2 = 23.6 | 72 | 33 |
| docs-benches | 99.7 + 93.9 = 193.6 | 0.4 + 176.5 = 176.9 | 183 | 142 |
| build x86_64-gnu | 57.8 + 57.1 = 114.9 | 0.4 + 50.2 = 50.6 | 110 | 68 |
| build x86_64-musl | 54.4 + 63.9 = 118.3 | 0.4 + 55.6 = 56.0 | 115 | 78 |
| build aarch64-gnu | 65.8 + 58.8 = 124.6 | 0.4 + 59.2 = 59.6 | 134 | 90 |
| **Total** | **246.0** | **189.8** | **186** | **148** |

Other runs on the same commit:

| run | total | notes |
|---|---|---|
| cold 1 | 1113.1 | Includes the 770.8s recipe stall. Lanes: clippy 81, test 93, docs-benches 300, builds 113 / 156 / 152. |
| warm 1 | 208.7 | Failed: aarch64 restore flake. docs-benches 193.9. |
| run 6 (diagnostics, warm) | 127 | `npm run ci` figure. |
| run 7 (final code, warm, recipe rerun) | 136.1 | |

- **Warm reuse caveat:** on warm runs, `toolchain`, `recipe` and all 8 `deps-*` steps are reused from the step cache, with no container started (0.3–0.4s each). The 8 real checks always run their commands: fmt, deny, clippy, test, docs-benches and the 3 builds. So warm runs do real work, like GHA warm runs with rust-cache.
- **The critical path is docs-benches** on both systems. On CF its check step varied a lot between runs on the same inputs, from 94s to 194s, with only the 9 workspace units compiling each time (verified). That is runner CPU variance. The warm CF total (190s) is mostly this one step. Other warm samples: 127s and 136s.
- CF adds about 36s of serial work cold (toolchain, then recipe) before the lanes fan out, and about 1–2s per check for GitHub check writes.

Run ids:

| run | id |
|---|---|
| cold 1 | `cf_52c3d733621db8cdb03a4aeb482007d5999690445d417178f8551b6448e43e1f` |
| warm 1 (failed) | `cf_4208a2b6977fbaa795dfc5e17b26ff82bb81e2178cd8d9327ccfb659c4bb9552` |
| cold 2 | `cf_a8ba9908ad0c0af8b80fd42cb5acdfed2e18b0fa0f76e674bd1fe933edf8f18c` |
| warm 2 | `cf_eff9e4bbea518a844eea89c359b8345dcfa3458f970e8e48d04a7dd96c807b79` |
| diagnostics | `cf_4ab703facf63bbe3a0da3f22e007f9fe188f6744805128a3598136544f7f771c` |
| final | `cf_b3b5091a1831884a0be251b629b1e3bde59595ec2abfc8492a6d210d6b81dccd` |

Dashboard links: `https://dash.cloudflare.com/8c27781009621cb0d142d841bd33a911/workers/workflows/synth-rust-logq-ci/instance/<id>`, for example cold 2: https://dash.cloudflare.com/8c27781009621cb0d142d841bd33a911/workers/workflows/synth-rust-logq-ci/instance/cf_a8ba9908ad0c0af8b80fd42cb5acdfed2e18b0fa0f76e674bd1fe933edf8f18c and warm 2: https://dash.cloudflare.com/8c27781009621cb0d142d841bd33a911/workers/workflows/synth-rust-logq-ci/instance/cf_eff9e4bbea518a844eea89c359b8345dcfa3458f970e8e48d04a7dd96c807b79

### Flaky or unverified
- **Two platform anomalies in 7 runs:** the 771s recipe stall in run 1, and the restore hash mismatch in run 2. Neither reproduced.
- I measured cold 2 with a bumped cache key rather than on a freshly deployed workflow. It is still a true cold run: every cached step reported a miss and ran its command.
- The `cf-ci/rust-logq/` folder is not committed to the meta repo. I left that to the orchestrator, as the other `cf-ci/` folders are also untracked.
