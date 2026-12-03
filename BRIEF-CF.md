# Synthetics phase 3: Cloudflare CI

Port your project's CI to **Cloudflare CI** (Workflows + `step.runner()`), run it on the same commit
as the green GitHub Actions run, and record onboarding friction and timings. This is benchmark data:
be precise and honest, a gap or a failure is a valid result.

## Setup (already proven on cf-ticketing)

- Pipelines live in the meta repo: `/Users/tomashobza/code/synthetics/cf-ci/<project>/`. Start with
  `rsync -a /Users/tomashobza/code/synthetics/cf-ci/_template/ cf-ci/<project>/` (don't edit `_template`).
  It is Dina's starter (`dinasaur404/ci-starter`) with the check prefix changed to `cf/`, so its GitHub
  checks (`cf/<name>`, `cf/summary`) are told apart from the GitHub Actions jobs.
- Fill `wrangler.jsonc` and `package.json` exactly like `cf-ci/cf-ticketing/` does: Worker and
  Workflow name `synth-<project>-ci`, `account_id` and `ACCOUNT_ID` `8c27781009621cb0d142d841bd33a911`
  (thobza-individual-account, has managed CI + SCM gates), repo `tomashobza/synth-<project>`.
  `npx wrangler deploy` (wrangler is logged in). Do not use `npm run setup` (interactive).
- Access check: `cloudflared access curl https://synth-<project>-ci.thobza-individual-account.workers.dev/health`
  should say `"github":200` (the Cloudflare GitHub app is installed for the account; workers.dev is
  behind Access). If it says not_installed, stop and report it.
- Run: `npm run ci -- --sha <FULL_SHA>` (waits and prints checks), `npm run logs -- <runId>` for steps
  and log tails. `npx wrangler workflows instances describe synth-<project>-ci <id> --json` (or the
  REST API) for exact step start/end times.
- Read `src/index.ts` (the `Ci` API: `ci.node()`, `ci.install()`, `ci.source()`, `ci.check()`,
  `ci.skip()`, `inputs`/`outputs`, `cache`, `image`, `instanceSize`) and `src/scm.d.ts` (runner types)
  and the comments in `src/pipeline.ts`. Only `src/pipeline.ts` should need edits; if you must change
  `src/index.ts`, say why in the report (that is friction).

## What to build

- `src/pipeline.ts` doing the **same work as your GitHub Actions workflow** (same commands, same
  checks, roughly the same parallel shape), written the way a team would on this platform, with its
  idiomatic caching (cached install; pass files with `outputs`/`inputs`; `cache` on checks only where a
  team would trust it). Use `instanceSize: "standard-4"` (4 vCPU) to match GHA's `ubuntu-latest`.
- Platform facts to work with (verify, don't trust blindly):
  - Images: `workflows/node` (Node 24, pnpm/yarn/bun, git, build-essential), `workflows/python`
    (+ Python 3.13, uv), `cloudflare/debian-trixie`. Custom images: `{ repository, digest }` pulled
    from the account's own registry `registry.cloudflare.com/<account>/cf-workflows/<repository>`
    (push with wrangler's containers/images commands; public registries like Docker Hub are not
    supported). x86_64 only; needs `/bin/sh`, `sleep`, coreutils. Docker builds on this Mac are
    arm64 by default: build with `--platform linux/amd64`. WARP intercepts TLS locally; docker
    builds may need the CA (`$SSL_CERT_FILE`).
  - Installing a toolchain in the command each run (rustup, Go tarball, JDK, apt-get) also works;
    pick what a team would do and say why.
  - No service containers (Postgres/Redis). The realistic workaround is running the service inside
    the same runner container (apt-get or baked into a custom image). Probably no Docker daemon in
    runners, so `docker build`, Testcontainers and `docker compose` may be impossible: try once, and if
    it can't work, `ci.skip()` that check with the reason and record it as a platform gap. Don't
    rewrite the project to dodge a gap unless a real team plausibly would, and say so.
  - No push/PR triggers yet: runs are started with `npm run ci`.
- Don't touch `.github/`. If the project itself needs a fix, commit and push it to the project repo
  and re-run GitHub Actions on the new SHA too, so both systems are compared on one commit.

## Measure

On the project's current `main` HEAD (same SHA as its latest green GHA run):
1. **Cold**: first run (empty step cache for this workflow).
2. **Warm**: a second run on the same SHA right after.
3. If warm reused cached checks (no work done), also note it, like the Turbo/Gradle caveat.
Total = instance queued → end of the `finish cf/summary` step. Per check = its runner step(s).
Do NOT use GitHub check-run timestamps (they can be stale for a re-run SHA).

## Report

Append a `## Cloudflare CI` section to `/Users/tomashobza/code/synthetics/.agent-results/<project>.md`:
- pipeline shape (one line per check: command, image, size, cache)
- **onboarding friction log**: every failed attempt, what broke, the fix, number of deploys/runs to green
- **platform gaps**: what GHA did that Cloudflare CI could not, and what you did instead
- **timings table**: per check and total, cold and warm, side by side with your GHA numbers, plus
  run ids and dashboard links
Then, as the very LAST step, create `/Users/tomashobza/code/synthetics/.agent-results/<project>.cf-done`.
