# Drop the starter wrapper: plain step.runner()

Rewrite `cf-ci/<project>/` so the pipeline is plain Workflows + `step.runner()`, no starter wrapper.
Reference (copy its shape): `cf-ci/cf-ticketing/src/index.ts`.

- One file, `src/index.ts`: a `CI` WorkflowEntrypoint and a 404 `fetch`. Delete `src/pipeline.ts`,
  `src/github.ts`, `scripts/setup.mjs`, drop the `setup` script, `deploy` = `wrangler deploy`. Keep
  `src/scm.d.ts` (runner types), `scripts/ci.mjs` / `lib.mjs`, the Worker/Workflow names and `wrangler.jsonc`.
- **One `checkout` runner** fetches the commit (scm `outbound()` as `globalOutbound`, `workflows/node`
  has git) AND copies out whatever your install/deps step keys on (manifests, lockfiles, go.sum,
  Cargo files, Gradle files…) into `deps/`. No separate manifests/recipe/files step unless it really
  needs a tool the checkout image doesn't have; say so if you keep one.
- Same work as now: same checks, commands, images, sizes, caches and dependency steps. Run independent
  steps with `Promise.allSettled`. Cached steps must not use `allowFailure` (a flaky failure would be cached).
- At the end one `step.do("finish cf/summary", …)` writes a `cf/<name>` check per step plus `cf/summary`
  (the benchmark reads that step's end). Return `{ conclusion: "passed" | "failed", steps }`.
- No helpers beyond a small local `run()` like the reference. No comments that restate code.
- `npx tsc --noEmit`, deploy, then run twice on the project's current `main` HEAD
  (`npm run ci -- --sha <sha>`); both must pass. Report: line count of `src/index.ts` before
  (pipeline.ts) and after, and the two runs' totals (queued → end of `finish cf/summary`).

Append `### Plain step.runner()` to `.agent-results/<project>.md`, then create
`.agent-results/<project>.raw-done` as the last step. Don't commit; the orchestrator does.
